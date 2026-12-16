// 运行历史模拟：生成一个「已经实际运行了几个月」的数据库，用于演示、培训、性能和画面确认。
//
//   DATABASE_URL="file:/path/to/new.db?connection_limit=1" npx prisma db push --skip-generate
//   DATABASE_URL="file:/path/to/new.db?connection_limit=1" npm run db:simulate -- \
//       [--from 2026-09-01] [--to 2026-12-13] [--seed 20261213] [--accounts-from /path/to/current.db]
//
// 原则：
// - 每一步都调用真实的业务函数（createOrder / confirmOrder / shipOrder / receiveStock …），
//   所以状态迁移、库存占用、流水、权限检查全部由系统本身产生，不手写业务数据。
//   操作完成后，只把这一步新写入的记录的时间戳改成模拟时刻（业务函数用的是当前时间）。
// - 只模拟一期系统实际能做的事：商品・顾客・账号只能在第一天通过初始导入建立；
//   员工离职的停用按运维说明由开发者执行（这里在模拟中直接更新）。
// - 固定随机种子，同样的参数生成同样的数据库。
// - 只能写入空数据库；生产环境（NODE_ENV=production）拒绝执行。
// - --accounts-from：从现有数据库按登录 ID 复制密码哈希（不经手明文密码），
//   这样现有员工用原来的密码就能登录。没有对应的账号不能登录（哈希为空）。
//
// 数据均为虚构（FDE 实习模拟项目）。

import { DomainError } from "../src/domain/errors";
import type { Actor, Role } from "../src/domain/types";
import { addDays, parseDateJst, toDateInput } from "../src/lib/format";
import { db } from "../src/server/db";
import { adjustToCount, receiveStock, recordDamage } from "../src/server/inventory";
import { checkInvariants } from "../src/server/invariants";
import {
  acknowledgeChange,
  cancelOrder,
  confirmOrder,
  createOrder,
  modifyOrder,
  moveToBackorder,
  shipOrder,
  startPicking,
} from "../src/server/orders";

// ───────────────────────── 参数 ─────────────────────────

const argv = process.argv.slice(2);
const arg = (name: string, def?: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : def;
};
const FROM = arg("from", "2026-09-01")!;
const TO = arg("to", toDateInput(new Date()))!; // 模拟到这一天的前一个营业日为止（当天视为尚未开始营业）
const SEED = Number(arg("seed", "20261213"));
const ACCOUNTS_FROM = arg("accounts-from");

// ───────────────────────── 随机数（可复现） ─────────────────────────

let rngState = SEED >>> 0;
function rand(): number {
  // mulberry32
  rngState = (rngState + 0x6d2b79f5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const chance = (p: number) => rand() < p;
const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];

// ───────────────────────── 日历 ─────────────────────────

// 2026 年 9〜12 月的日本节假日（9/19〜23 为连休）
const HOLIDAYS = new Set(["2026-09-21", "2026-09-22", "2026-09-23", "2026-10-12", "2026-11-03", "2026-11-23"]);
const ymd = (d: Date) => toDateInput(d);
const dow = (d: Date) => new Date(d.getTime() + 9 * 3600_000).getUTCDay();
const isBizDay = (d: Date) => dow(d) !== 0 && dow(d) !== 6 && !HOLIDAYS.has(ymd(d));
function addBizDays(d: Date, n: number): Date {
  let x = d;
  let left = Math.abs(n);
  const step = n >= 0 ? 1 : -1;
  while (left > 0) {
    x = addDays(x, step);
    if (isBizDay(x)) left--;
  }
  return x;
}
const month = (d: Date) => Number(ymd(d).slice(5, 7));
function isLastBizDayOfMonth(d: Date): boolean {
  const next = addBizDays(d, 1);
  return month(next) !== month(d);
}

// ───────────────────────── 模拟时钟与时间戳 ─────────────────────────

let day = parseDateJst(FROM);
let minutes = 0; // 当天 0:00 起的分钟数
const now = () => new Date(day.getTime() + minutes * 60_000);
/** 把时钟拨到 hh:mm（不会倒退），再随机往后走 0〜jitter 分钟 */
function at(hhmm: string, jitter = 0) {
  const [h, m] = hhmm.split(":").map(Number);
  minutes = Math.max(minutes + 1, h * 60 + m) + (jitter ? int(0, jitter) : 0);
}
const later = (min: number, max: number) => (minutes += int(min, max));

let lastEventId = 0;
let lastMoveId = 0;
/** 把上一次以来新写入的履历和流水的时间改成当前模拟时刻 */
async function stamp(order?: { id: number; created?: boolean; shipped?: boolean }) {
  const t = now();
  await db.orderEvent.updateMany({ where: { id: { gt: lastEventId } }, data: { createdAt: t } });
  await db.stockMovement.updateMany({ where: { id: { gt: lastMoveId } }, data: { createdAt: t } });
  if (order) {
    await db.order.update({
      where: { id: order.id },
      data: { updatedAt: t, ...(order.created ? { createdAt: t } : {}), ...(order.shipped ? { shippedAt: t } : {}) },
    });
  }
  lastEventId = (await db.orderEvent.aggregate({ _max: { id: true } }))._max.id ?? 0;
  lastMoveId = (await db.stockMovement.aggregate({ _max: { id: true } }))._max.id ?? 0;
}

// ───────────────────────── 主数据 ─────────────────────────

const USERS = [
  { key: "tanaka", loginId: "tanaka", name: "田中", role: "SALES" },
  { key: "yamamoto", loginId: "yamamoto", name: "山本", role: "SALES" },
  { key: "ito", loginId: "ito", name: "伊藤", role: "SALES" }, // 10/30 退職
  { key: "sato", loginId: "sato", name: "佐藤", role: "WAREHOUSE_LEAD" },
  { key: "souko", loginId: "souko", name: "倉庫スタッフ", role: "WAREHOUSE" },
  { key: "suzuki", loginId: "suzuki", name: "鈴木", role: "INVENTORY" },
  { key: "nakamura", loginId: "nakamura", name: "中村", role: "MANAGER" },
] as const;
type UserKey = (typeof USERS)[number]["key"];
const ITO_LAST_DAY = "2026-10-30";

// [コード, 商品名, 単位, 入数, 単価, 安全在庫, 初期在庫, 発注ロット, 仕入先, 冬季係数]
const PRODUCTS = [
  ["P001", "A4コピー用紙", "箱", "500枚×5冊", 2400, 20, 120, 60, "大和紙業", 1.0],
  ["P002", "業務用洗剤", "箱", "4L×4本", 1800, 10, 40, 30, "クリーンケミカル", 1.15],
  ["P003", "45Lゴミ袋", "袋", "50枚入", 950, 20, 85, 60, "関東衛生資材", 1.1],
  ["P004", "紙コップ", "包", "100個入", 680, 30, 200, 100, "関東衛生資材", 1.0],
  ["P005", "ハンドソープ", "本", "500ml", 420, 10, 60, 48, "クリーンケミカル", 1.4],
  ["P006", "トイレットペーパー", "ケース", "12ロール×8", 3200, 15, 60, 40, "大和紙業", 1.1],
  ["P007", "ペーパータオル", "ケース", "200枚×30", 2900, 12, 50, 30, "大和紙業", 1.2],
  ["P008", "アルコール消毒液", "本", "1L", 1100, 15, 70, 48, "クリーンケミカル", 1.8],
  ["P009", "ニトリル手袋", "箱", "100枚入", 780, 20, 90, 60, "関東衛生資材", 1.2],
  ["P010", "ボールペン（黒）", "箱", "10本入", 650, 10, 40, 30, "オフィスサプライ東京", 1.0],
  ["P011", "クリアファイル", "包", "A4・10枚", 300, 10, 50, 40, "オフィスサプライ東京", 1.0],
  ["P012", "食器用洗剤", "本", "4L", 1350, 8, 30, 24, "クリーンケミカル", 1.1],
  ["P013", "マスク", "箱", "50枚入", 600, 20, 100, 80, "関東衛生資材", 2.0],
] as const;
type PCode = (typeof PRODUCTS)[number][0];

type Cust = {
  code: string;
  name: string;
  address: string;
  rep: UserKey;
  perWeek: number; // 平均每周下单次数
  items: [PCode, number, number][]; // 常买商品与数量范围
  lead: [number, number]; // 希望交货：几个营业日后
  from?: string; // 开始交易
  until?: string; // 最后一次下单
  altAddress?: string; // 偶尔送到别的地点
  price?: Partial<Record<PCode, number>>; // 特价
  notes?: string[];
};

const CUSTOMERS: Cust[] = [
  {
    code: "C001", name: "青山ホテル", address: "東京都港区南青山99-1-1", rep: "tanaka", perWeek: 2.2, lead: [1, 2],
    items: [["P001", 3, 10], ["P002", 4, 12], ["P003", 10, 30], ["P005", 6, 20], ["P006", 4, 10], ["P007", 3, 8]],
    altAddress: "東京都港区南青山99-2-8 青山ホテル別館 搬入口", price: { P001: 2300, P006: 3100 },
    notes: ["午前中必着", "搬入は裏口（警備室に声かけ）"],
  },
  {
    code: "C002", name: "山田飲食", address: "東京都台東区上野99-2-2", rep: "yamamoto", perWeek: 2.0, lead: [1, 2],
    items: [["P002", 3, 12], ["P003", 6, 20], ["P004", 10, 40], ["P012", 2, 6]],
    altAddress: "東京都台東区浅草99-5-6 山田飲食 浅草店", notes: ["開店前（10時まで）に納品"],
  },
  {
    code: "C003", name: "さくら介護センター", address: "東京都世田谷区桜99-3-3", rep: "tanaka", perWeek: 1.2, lead: [2, 3],
    items: [["P005", 6, 15], ["P008", 4, 12], ["P009", 5, 15], ["P003", 5, 15], ["P013", 4, 12]],
  },
  {
    code: "C004", name: "みどり歯科クリニック", address: "東京都品川区大井99-4-4", rep: "yamamoto", perWeek: 0.6, lead: [2, 4],
    items: [["P008", 2, 6], ["P009", 4, 10], ["P013", 3, 8], ["P007", 1, 3]],
  },
  {
    code: "C005", name: "東京第一法律事務所", address: "東京都千代田区丸の内99-5-5 8F", rep: "tanaka", perWeek: 1.0, lead: [2, 3],
    items: [["P001", 4, 12], ["P010", 1, 4], ["P011", 2, 8], ["P004", 2, 6]],
    notes: ["受付で受領印"],
  },
  {
    code: "C006", name: "みなと台小学校", address: "東京都港区港南99-6-6", rep: "yamamoto", perWeek: 0.5, lead: [3, 6],
    items: [["P001", 10, 30], ["P004", 10, 30], ["P006", 4, 10], ["P005", 6, 12]],
    notes: ["事務室へ納品。請求書は学校宛"],
  },
  {
    code: "C007", name: "ベイサイドフィットネス", address: "東京都江東区豊洲99-7-7", rep: "tanaka", perWeek: 0.8, lead: [1, 3],
    items: [["P005", 6, 18], ["P007", 3, 8], ["P008", 3, 8], ["P003", 6, 15]],
  },
  {
    code: "C008", name: "喫茶こもれび", address: "東京都杉並区阿佐谷99-8-8", rep: "ito", perWeek: 0.6, lead: [1, 3],
    items: [["P004", 3, 10], ["P012", 1, 3], ["P002", 1, 3]],
  },
  {
    code: "C009", name: "ホテル浅草橋", address: "東京都台東区浅草橋99-9-9", rep: "tanaka", perWeek: 1.5, lead: [1, 2],
    items: [["P002", 3, 8], ["P003", 8, 20], ["P005", 4, 12], ["P006", 3, 8], ["P007", 2, 6]],
    price: { P006: 3100 },
  },
  {
    code: "C010", name: "ひまわり保育園", address: "東京都練馬区光が丘99-10-10", rep: "ito", perWeek: 0.7, lead: [2, 4],
    items: [["P005", 4, 10], ["P006", 2, 6], ["P009", 3, 8], ["P013", 3, 10]],
  },
  {
    code: "C011", name: "丸の内シェアオフィス", address: "東京都千代田区丸の内99-1-1 3F", rep: "tanaka", perWeek: 1.0, lead: [2, 3],
    items: [["P001", 4, 10], ["P004", 5, 15], ["P010", 1, 3], ["P011", 2, 6]],
    from: "2026-11-16", // 新規取引先（11月から）
  },
  {
    code: "C012", name: "たちばな商店", address: "東京都北区赤羽99-12-12", rep: "ito", perWeek: 0.4, lead: [2, 4],
    items: [["P003", 3, 8], ["P004", 3, 8]],
    until: "2026-10-09", // 10 月で取引終了（閉店）
  },
];

// 规模较小的客户（同样从第一天起登记）
const care = (codes: PCode[]): [PCode, number, number][] => codes.map((c) => [c, 3, 10]);
CUSTOMERS.push(
  { code: "C013", name: "リバーサイド病院 外来棟", address: "東京都江東区新砂99-1-1", rep: "tanaka", perWeek: 1.5, lead: [1, 3], items: care(["P005", "P007", "P008", "P009", "P013"]) },
  { code: "C014", name: "中華料理 龍門", address: "東京都新宿区大久保99-2-2", rep: "yamamoto", perWeek: 1.0, lead: [1, 2], items: [["P002", 2, 6], ["P003", 4, 12], ["P004", 5, 20], ["P012", 1, 4]], notes: ["仕込み前（9時まで）"] },
  { code: "C015", name: "ステーションホテル品川", address: "東京都港区高輪99-3-3", rep: "tanaka", perWeek: 1.8, lead: [1, 2], items: [["P001", 2, 6], ["P002", 3, 10], ["P003", 8, 25], ["P005", 5, 15], ["P006", 3, 9], ["P007", 2, 6]] },
  { code: "C016", name: "グリーン税理士法人", address: "東京都中央区日本橋99-4-4 5F", rep: "yamamoto", perWeek: 0.6, lead: [2, 3], items: [["P001", 3, 8], ["P010", 1, 2], ["P011", 2, 5]] },
  { code: "C017", name: "すみれ訪問看護ステーション", address: "東京都中野区中野99-5-5", rep: "yamamoto", perWeek: 0.7, lead: [2, 3], items: care(["P008", "P009", "P013"]) },
  { code: "C018", name: "カフェ・ラルゴ", address: "東京都目黒区自由が丘99-6-6", rep: "yamamoto", perWeek: 0.8, lead: [1, 3], items: [["P004", 3, 12], ["P012", 1, 3]] },
  { code: "C019", name: "東都大学 学生会館", address: "東京都文京区本郷99-7-7", rep: "tanaka", perWeek: 0.8, lead: [2, 4], items: [["P001", 5, 15], ["P003", 6, 18], ["P005", 4, 10], ["P006", 3, 8]] },
  { code: "C020", name: "ビストロ ソレイユ", address: "東京都渋谷区恵比寿99-8-8", rep: "tanaka", perWeek: 0.9, lead: [1, 2], items: [["P002", 2, 5], ["P003", 4, 10], ["P004", 3, 10], ["P012", 1, 3]] },
  { code: "C021", name: "まなび塾 本校", address: "東京都板橋区成増99-9-9", rep: "yamamoto", perWeek: 0.5, lead: [2, 4], items: [["P001", 4, 12], ["P010", 1, 3], ["P011", 3, 8]] },
  { code: "C022", name: "ひかりデイサービス", address: "東京都足立区北千住99-10-10", rep: "tanaka", perWeek: 0.9, lead: [2, 3], items: care(["P003", "P005", "P008", "P009", "P013"]) },
);

/** 下单频率的整体倍率（调到每个营业日约 12〜16 张，对应运维说明的「每天几十张」规模） */
const ORDER_SCALE = 2.6;

/** 按客户设定估算每个商品的周需求（用来定初始库存和订货批量，避免一开局就全面缺货） */
function weeklyDemand(code: PCode): number {
  let w = 0;
  for (const c of CUSTOMERS) {
    for (const [k, min, max] of c.items) if (k === code) w += c.perWeek * ORDER_SCALE * 0.6 * ((min + max) / 2);
  }
  return w;
}

const SUPPLIER_ETA: [number, number] = [2, 5];
const DAMAGE_REASONS = [
  "フォークリフト接触で外箱破損",
  "雨漏りによる水濡れ",
  "棚から落下",
  "入荷時の検品で破損を発見",
  "液漏れ（キャップ不良）",
  "配送戻りの商品が汚損",
];

// ───────────────────────── 运行时状态 ─────────────────────────

const users = {} as Record<UserKey, Actor>;
const products = {} as Record<PCode, { id: number; safety: number; lot: number; supplier: string; winter: number }>;
const customers: (Cust & { id: number })[] = [];
type Inbound = { productId: number; qty: number; eta: string; po: string; part?: string };
let inbound: Inbound[] = [];
let poSeq = 1;
/** 不让模拟里的「营业」自动处理的订单（用来留下期末的特定状态） */
const handsOff = new Set<number>();
const stats = { rejectedModify: 0, stillShort: 0 };

const repOf = (c: Cust): UserKey => (c.rep === "ito" && ymd(day) > ITO_LAST_DAY ? "yamamoto" : c.rep);
async function salesActor(order: { assigneeId: number }): Promise<Actor> {
  const u = await db.user.findUnique({ where: { id: order.assigneeId } });
  return u?.active ? { id: u.id, role: u.role as Role } : users.yamamoto; // 退职者的单由山本接手
}
const version = async (id: number) => (await db.order.findUniqueOrThrow({ where: { id } })).version;

/** 业务错误（库存不足、版本冲突等）在现实中就是「这次没做成」，不中断模拟 */
async function tryOp<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof DomainError) return undefined;
    throw e;
  }
}

// ───────────────────────── 初始化（8/31 导入） ─────────────────────────

async function setup() {
  day = addDays(parseDateJst(FROM), -1);
  at("17:00");
  for (const u of USERS) {
    const row = await db.user.create({ data: { loginId: u.loginId, name: u.name, role: u.role } });
    users[u.key] = { id: row.id, role: u.role };
  }
  for (const c of CUSTOMERS) {
    const row = await db.customer.create({ data: { code: c.code, name: c.name, address: c.address } });
    customers.push({ ...c, id: row.id });
  }
  for (const [code, name, unit, packSpec, unitPrice, safety, stock, lot, supplier, winter] of PRODUCTS) {
    const weekly = weeklyDemand(code);
    const safetyStock = Math.max(safety, Math.ceil((weekly * 0.5) / 5) * 5); // 约半周的量
    const orderLot = Math.max(lot, Math.ceil((weekly * 0.8) / 10) * 10);
    const p = await db.product.create({ data: { code, name, unit, packSpec, unitPrice, safetyStock } });
    products[code] = { id: p.id, safety: safetyStock, lot: orderLot, supplier, winter };
    await receiveStock(users.suzuki, p.id, Math.max(stock, Math.ceil(weekly * 2.5)), "初期在庫（Excel一括登録・実地棚卸で確認済み）");
    later(0, 1);
    await stamp();
  }
}

// ───────────────────────── 一天的业务 ─────────────────────────

function seasonFactor(d: Date): number {
  return { 9: 1.0, 10: 1.0, 11: 1.1, 12: 1.35 }[month(d)] ?? 1;
}
function winterFactor(d: Date, w: number): number {
  const m = month(d);
  return m === 11 ? 1 + (w - 1) * 0.6 : m === 12 ? w : 1;
}

/** 08:00〜 仓库：确认昨天留下的变更 → 按拣货单发货 */
async function morningWarehouse() {
  at("08:05", 10);
  for (const o of await db.order.findMany({ where: { needsWarehouseAck: true }, orderBy: { updatedAt: "asc" } })) {
    if (handsOff.has(o.id)) continue;
    if (await tryOp(() => acknowledgeChange(users.sato, o.id, o.version))) await stamp({ id: o.id });
    later(1, 4);
  }
  at("08:30", 10);
  const due = await db.order.findMany({
    where: { status: "PICKING", needsWarehouseAck: false, desiredDate: { lte: day } },
    orderBy: { desiredDate: "asc" },
  });
  for (const o of due) {
    if (handsOff.has(o.id)) continue;
    const who = chance(0.8) ? users.souko : users.sato;
    if (await tryOp(() => shipOrder(who, o.id, o.version))) await stamp({ id: o.id, shipped: true });
    later(3, 12);
  }
}

/** 09:00〜12:00 营业：接单 */
async function takeOrders() {
  const today = ymd(day);
  const todays: { c: (typeof customers)[number]; t: number }[] = [];
  for (const c of customers) {
    if (c.from && today < c.from) continue;
    if (c.until && today > c.until) continue;
    if (c.rep === "ito" && today > "2026-10-23" && today <= ITO_LAST_DAY) continue; // 交接期间不接新单
    const expected = (c.perWeek * ORDER_SCALE * seasonFactor(day)) / 5;
    const n = Math.min(2, Math.floor(expected) + (chance(expected % 1) ? 1 : 0)); // 大客户偶尔一天两单（不同部门）
    for (let k = 0; k < n; k++) todays.push({ c, t: int(9 * 60, 11 * 60 + 45) });
  }
  todays.sort((a, b) => a.t - b.t);
  for (const { c, t } of todays) {
    minutes = Math.max(minutes + 1, t);
    const rep = users[repOf(c)];
    const chosen = c.items.filter(() => chance(0.55));
    const items = chosen.length ? chosen : [pick(c.items)];
    const lines = items.map(([code, min, max]) => {
      const p = products[code];
      const qty = Math.max(1, Math.round(int(min, max) * winterFactor(day, p.winter)));
      return { productId: p.id, quantity: qty, ...(c.price?.[code] ? { unitPrice: c.price[code] } : {}) };
    });
    const lead = chance(0.1) ? int(5, 8) : int(c.lead[0], c.lead[1]);
    const order = await tryOp(() =>
      createOrder(rep, {
        customerId: c.id,
        desiredDate: addBizDays(day, lead),
        deliveryAddress: c.altAddress && chance(0.15) ? c.altAddress : undefined,
        note: c.notes && chance(0.3) ? pick(c.notes) : "",
        lines,
      }),
    );
    if (!order) continue;
    await stamp({ id: order.id, created: true });

    const r = rand();
    if (r < 0.85) {
      later(1, 6);
      await confirmAndHandle(order.id, rep);
    } else if (r < 0.95) {
      pendingAfternoon.push(order.id); // 等客户最终确认，下午再确定
    } else {
      pendingNextDay.push(order.id); // 报价阶段，第二天再说
    }
  }
}
let pendingAfternoon: number[] = [];
let pendingNextDay: number[] = [];

/** 确定；库存不足时营业和客户沟通后的处理 */
async function confirmAndHandle(orderId: number, rep: Actor) {
  const r = await tryOp(async () => confirmOrder(rep, orderId, await version(orderId)));
  if (!r) return;
  await stamp({ id: orderId });
  if (r.status === "CONFIRMED") return;

  later(5, 40); // 打电话和客户商量
  const order = await db.order.findUniqueOrThrow({ where: { id: orderId }, include: { lines: true } });
  const shortIds = new Set(r.shortages.map((s) => s.productId));
  const d = rand();
  if (d < 0.55) {
    // 等到货：把交货日改到预计到货之后
    const etas = inbound.filter((i) => shortIds.has(i.productId)).map((i) => i.eta).sort();
    const base = etas.length ? parseDateJst(etas[0]) : addBizDays(day, 5);
    const ok = await tryOp(async () =>
      modifyOrder(rep, orderId, await version(orderId), {
        lines: order.lines.map(({ productId, quantity, unitPrice }) => ({ productId, quantity, unitPrice })),
        desiredDate: addBizDays(base, 1),
        reason: "入荷待ちのため納期を変更（顧客了承済み）",
      }),
    );
    if (ok) await stamp({ id: orderId });
  } else if (d < 0.8) {
    // 只发有货的部分
    const lines = order.lines
      .map(({ productId, quantity, unitPrice }) => {
        const s = r.shortages.find((x) => x.productId === productId);
        return { productId, quantity: s ? Math.min(quantity, Math.max(0, s.available)) : quantity, unitPrice };
      })
      .filter((l) => l.quantity > 0);
    if (!lines.length) return;
    const ok = await tryOp(async () =>
      modifyOrder(rep, orderId, await version(orderId), { lines, reason: "在庫分のみ出荷、不足分は次回注文（顧客了承済み）" }),
    );
    if (!ok) return;
    await stamp({ id: orderId });
    later(1, 3);
    if (await tryOp(async () => confirmOrder(rep, orderId, await version(orderId)))) await stamp({ id: orderId });
  } else if (d < 0.9) {
    if (await tryOp(async () => cancelOrder(rep, orderId, await version(orderId), "在庫不足のため他社で手配するとの連絡")))
      await stamp({ id: orderId });
  }
  // 其余：营业暂时没处理，留在入荷待ち（早报上会显示）
}

/** 10:30 营业：入荷待ち的单里，现在有货的重新确定 */
async function retryBackorders(time: string) {
  at(time, 15);
  const backorders = await db.order.findMany({ where: { status: "BACKORDER", needsWarehouseAck: false }, orderBy: { createdAt: "asc" } });
  for (const o of backorders) {
    if (handsOff.has(o.id)) continue;
    const rep = await salesActor(o);
    const r = await tryOp(() => confirmOrder(rep, o.id, o.version));
    if (r?.status === "CONFIRMED") {
      await stamp({ id: o.id });
      later(1, 4);
    } else {
      stats.stillShort++;
    }
  }
}

/** 11:00〜 营业：客户来电修改、取消（尚未开始备货的订单） */
async function midDayChanges() {
  at("11:00", 30);
  const open = await db.order.findMany({ where: { status: { in: ["CONFIRMED", "PENDING"] } }, include: { lines: true } });
  for (const o of open) {
    if (handsOff.has(o.id)) continue;
    const rep = await salesActor(o);
    const lines = o.lines.map(({ productId, quantity, unitPrice }) => ({ productId, quantity, unitPrice }));
    const r = rand();
    if (r < 0.03) {
      const l = pick(lines);
      l.quantity = Math.max(1, l.quantity + (chance(0.6) ? int(1, 5) : -int(1, 3)));
      const ok = await tryOp(() => modifyOrder(rep, o.id, o.version, { lines, reason: "顧客から数量変更の連絡" }));
      if (ok) await stamp({ id: o.id });
      else stats.rejectedModify++; // 加量后库存不够 → 修改被拒绝，订单保持原样
    } else if (r < 0.045) {
      const ok = await tryOp(() =>
        modifyOrder(rep, o.id, o.version, { lines, desiredDate: addBizDays(o.desiredDate, int(1, 3)), reason: "顧客都合で納品日を変更" }),
      );
      if (ok) await stamp({ id: o.id });
    } else if (r < 0.055) {
      const ok = await tryOp(() => cancelOrder(rep, o.id, o.version, pick(["イベント中止のため", "先方の発注ミス", "予算の都合で見送り"])));
      if (ok) await stamp({ id: o.id });
    } else {
      continue;
    }
    later(2, 10);
  }
}

/** 13:00〜 到货登记（铃木），之后营业重新确定入荷待ち */
async function receipts() {
  const today = ymd(day);
  const arriving = inbound.filter((i) => i.eta <= today);
  if (!arriving.length) return false;
  at("13:00", 20);
  inbound = inbound.filter((i) => i.eta > today);
  for (const i of arriving) {
    let qty = i.qty;
    if (!i.part && chance(0.05) && qty > 10) {
      // 仕入先の欠品：一部だけ入荷、残りは後日
      const rest = Math.round(qty * 0.3);
      qty -= rest;
      inbound.push({ ...i, qty: rest, eta: ymd(addBizDays(day, 3)), part: "残り" });
    }
    const label = `${products[codeOf(i.productId)].supplier}より入荷（発注 ${i.po}${i.part ? `・${i.part}` : ""}）`;
    await receiveStock(users.suzuki, i.productId, qty, label);
    await stamp();
    later(3, 10);
  }
  return true;
}
const codeOf = (productId: number) => (Object.keys(products) as PCode[]).find((k) => products[k].id === productId)!;

/** 14:00〜 仓库：明天（及更早）要送的单开始备货 */
async function afternoonPicking() {
  at("14:00", 20);
  const next = addBizDays(day, 1);
  const toPick = await db.order.findMany({
    where: { status: "CONFIRMED", needsWarehouseAck: false, desiredDate: { lte: next } },
    orderBy: { desiredDate: "asc" },
  });
  for (const o of toPick) {
    if (handsOff.has(o.id)) continue;
    const who = chance(0.7) ? users.souko : users.sato;
    if (await tryOp(() => startPicking(who, o.id, o.version))) await stamp({ id: o.id });
    later(4, 15);
  }
}

/** 16:00〜 备货中的订单被修改 / 取消 / 延期（需要仓库负责人确认） */
async function pickingChanges() {
  at("16:00", 20);
  const picking = await db.order.findMany({ where: { status: "PICKING" }, include: { lines: true } });
  for (const o of picking) {
    if (handsOff.has(o.id) || o.needsWarehouseAck) continue;
    const rep = await salesActor(o);
    const r = rand();
    let ok: unknown;
    if (r < 0.03) {
      const lines = o.lines.map(({ productId, quantity, unitPrice }) => ({ productId, quantity, unitPrice }));
      const l = pick(lines);
      l.quantity = Math.max(1, l.quantity - int(1, 3));
      ok = await tryOp(() => modifyOrder(rep, o.id, o.version, { lines, reason: "出荷直前に顧客から減数の連絡" }));
    } else if (r < 0.04) {
      ok = await tryOp(() => cancelOrder(rep, o.id, o.version, "出荷直前に顧客からキャンセルの連絡"));
    } else if (r < 0.047) {
      ok = await tryOp(() => moveToBackorder(rep, o.id, o.version, "顧客都合で納品延期（改めて日程連絡あり）"));
      if (ok) {
        await stamp({ id: o.id });
        later(1, 5);
        const v = await version(o.id);
        ok = await tryOp(() =>
          modifyOrder(rep, o.id, v, {
            lines: o.lines.map(({ productId, quantity, unitPrice }) => ({ productId, quantity, unitPrice })),
            desiredDate: addBizDays(day, int(4, 8)),
            reason: "延期後の納品日",
          }),
        );
      }
    } else {
      continue;
    }
    if (!ok) continue;
    await stamp({ id: o.id });
    // 佐藤通常 30〜90 分内确认；也有拖到第二天早上的
    if (chance(0.8)) {
      later(30, 90);
      const v = await version(o.id);
      if (await tryOp(() => acknowledgeChange(users.sato, o.id, v))) await stamp({ id: o.id });
    }
  }
}

/** 偶发：破损（仓库报告，铃木登记） */
async function maybeDamage() {
  if (!chance(0.1)) return;
  at(`${int(10, 16)}:${String(int(0, 59)).padStart(2, "0")}`);
  const code = pick(Object.keys(products) as PCode[]);
  const p = await db.product.findUniqueOrThrow({ where: { id: products[code].id } });
  const qty = Math.min(p.onHand, int(1, 4));
  if (qty <= 0) return;
  await recordDamage(users.suzuki, p.id, qty, pick(DAMAGE_REASONS));
  await stamp();
}

/** 11/18 大规模破损 → 履约缺口 → 第二天营业把部分订单转回入荷待ち（12/10 决定的处理方式） */
async function bigDamage(code: PCode, extra: number, reason: string) {
  const p = await db.product.findUniqueOrThrow({ where: { id: products[code].id } });
  const qty = Math.min(p.onHand, Math.max(1, p.onHand - p.committed + extra));
  await recordDamage(users.suzuki, p.id, qty, reason);
  await stamp();
}
async function resolveGaps() {
  const gaps = (await db.product.findMany()).filter((p) => p.committed > p.onHand);
  for (const p of gaps) {
    let gap = p.committed - p.onHand;
    const affected = await db.order.findMany({
      where: { status: "CONFIRMED", lines: { some: { productId: p.id } } },
      include: { lines: true },
      orderBy: { desiredDate: "desc" },
    });
    for (const o of affected) {
      if (gap <= 0) break;
      const rep = await salesActor(o);
      const ok = await tryOp(() => moveToBackorder(rep, o.id, o.version, "破損による在庫不足のため入荷待ちへ（顧客了承済み）"));
      if (!ok) continue;
      await stamp({ id: o.id });
      gap -= o.lines.find((l) => l.productId === p.id)?.quantity ?? 0;
      later(5, 20);
    }
  }
}

/**
 * 16:30 铃木：向供应商下单。
 * 订货点 = 最近 10 个营业日的日均需求 × (最长交期 + 1 天) + 安全库存；
 * 「可用数 + 在途 − 入荷待ち需求」低于订货点就下单，补到订货点 + 一周用量（按批量取整）。
 */
async function purchasing() {
  at("16:30", 20);
  const since = addDays(day, -14); // 约 10 个营业日
  const recent = new Map<number, number>();
  for (const l of await db.orderLine.findMany({ where: { order: { createdAt: { gte: since }, status: { not: "CANCELLED" } } } })) {
    recent.set(l.productId, (recent.get(l.productId) ?? 0) + l.quantity);
  }
  const backorderNeed = new Map<number, number>();
  for (const l of await db.orderLine.findMany({ where: { order: { status: "BACKORDER" } } })) {
    if (handsOff.has(l.orderId)) continue; // 期末特意留下的大单：铃木还没收到营业的联络
    backorderNeed.set(l.productId, (backorderNeed.get(l.productId) ?? 0) + l.quantity);
  }
  for (const p of await db.product.findMany()) {
    const meta = products[p.code as PCode];
    const daily = Math.max((recent.get(p.id) ?? 0) / 10, (weeklyDemand(p.code as PCode) / 5) * 0.5) * winterFactor(day, meta.winter);
    const coming = inbound.filter((i) => i.productId === p.id).reduce((s, i) => s + i.qty, 0);
    const projected = p.onHand - p.committed + coming - (backorderNeed.get(p.id) ?? 0);
    const reorderPoint = Math.ceil(daily * (SUPPLIER_ETA[1] + 1) + meta.safety);
    if (projected >= reorderPoint) continue;
    const need = reorderPoint + daily * 5 - projected;
    const qty = Math.ceil(need / meta.lot) * meta.lot;
    const po = `PO-${String(poSeq++).padStart(4, "0")}`;
    const eta = addBizDays(day, int(...SUPPLIER_ETA));
    if (chance(0.15) && qty >= 20) {
      const first = Math.round(qty * 0.6);
      inbound.push({ productId: p.id, qty: first, eta: ymd(eta), po, part: "分納1/2" });
      inbound.push({ productId: p.id, qty: qty - first, eta: ymd(addBizDays(eta, 2)), po, part: "分納2/2" });
    } else {
      inbound.push({ productId: p.id, qty, eta: ymd(eta), po });
    }
  }
}

/** 月末最后一个营业日 17:30：盘点 */
async function stocktake() {
  at("17:30", 10);
  for (const p of await db.product.findMany()) {
    if (chance(0.75)) continue;
    const diff = chance(0.7) ? -int(1, 3) : int(1, 2);
    const counted = Math.max(0, p.onHand + diff);
    if (counted === p.onHand) continue;
    await adjustToCount(users.suzuki, p.id, counted, `月次棚卸：実棚との差異（${diff > 0 ? "前回入荷の計上漏れ" : "破損・紛失の未報告分"}）`);
    await stamp();
    later(2, 6);
  }
}

// ───────────────────────── 期末（最后一个营业日）特意留下的状态 ─────────────────────────

/** 上午：2 个营业日前的大单（在 10:30 的再确定之后执行） */
async function endOfPeriodMorning(lastDay: Date) {
  const cust = (code: string) => customers.find((c) => c.code === code)!;
  // ① 2 天前：大量订单 → 入荷待ち，交货日已过，营业还没处理（早报「納期超過」「入荷待ち」）
  if (ymd(day) === ymd(addBizDays(lastDay, -2))) {
    at("10:40", 5);
    // 从几组「客户 × 常买商品」里挑当时可用数最少的一组，下比可用数多 10〜25 的单 → 一定缺货，数量又在该客户的常识范围内
    const candidates: [string, PCode, string][] = [
      ["C006", "P004", "学芸会・保護者会用（追加分）"],
      ["C002", "P002", "大掃除用（まとめ買い）"],
      ["C019", "P003", "大掃除用（寮全館分）"],
      ["C003", "P013", "感染対策強化のため増量"],
    ];
    let best = candidates[0];
    let bestAvail = Infinity;
    for (const cand of candidates) {
      const p = await db.product.findUniqueOrThrow({ where: { id: products[cand[1]].id } });
      if (p.onHand - p.committed < bestAvail) [best, bestAvail] = [cand, p.onHand - p.committed];
    }
    const [code, pcode, note] = best;
    const c = cust(code);
    const rep = users[repOf(c)];
    const o = await createOrder(rep, {
      customerId: c.id,
      desiredDate: addBizDays(day, 1),
      lines: [{ productId: products[pcode].id, quantity: Math.max(0, bestAvail) + int(10, 25) }],
      note,
    });
    await stamp({ id: o.id, created: true });
    handsOff.add(o.id);
    later(2, 5);
    await confirmOrder(rep, o.id, 1);
    await stamp({ id: o.id });
  }
}

/** 傍晚：最后一个营业日下班前（在当天其他业务之后执行） */
async function endOfPeriodEvening(lastDay: Date) {
  const cust = (code: string) => customers.find((c) => c.code === code)!;
  if (ymd(day) !== ymd(lastDay)) return;

  // ② 16:45 マスク大量破損 → 履约缺口，周末前未处理（早报「要注意」）
  at("16:45", 5);
  await bigDamage("P013", 3, "保管棚の転倒により箱が潰れ使用不可（倉庫 佐藤 報告）");

  // ③ 17:05 备货中的订单被减数，佐藤已下班 → 周一早上需要确认（早报「変更あり」）
  at("17:05", 5);
  const picking = await db.order.findFirst({ where: { status: "PICKING", needsWarehouseAck: false }, include: { lines: true }, orderBy: { desiredDate: "asc" } });
  if (picking) {
    const lines = picking.lines.map(({ productId, quantity, unitPrice }) => ({ productId, quantity, unitPrice }));
    lines[0].quantity = Math.max(1, lines[0].quantity - 2);
    await modifyOrder(await salesActor(picking), picking.id, picking.version, { lines, reason: "週明け納品分、顧客から減数の連絡" });
    await stamp({ id: picking.id });
    handsOff.add(picking.id);
  }

  // ④ 17:25 新规订单登记后尚未确定（客户说周一回复）
  at("17:25", 5);
  const c = cust("C011");
  const o = await createOrder(users.tanaka, {
    customerId: c.id,
    desiredDate: addBizDays(day, 3),
    lines: [{ productId: products.P001.id, quantity: 20 }, { productId: products.P011.id, quantity: 10 }],
    note: "追加の準備分。数量は週明けに最終確認",
  });
  await stamp({ id: o.id, created: true });
  handsOff.add(o.id);
}

// ───────────────────────── 主流程 ─────────────────────────

async function copyAccounts(file: string) {
  const sqlite = (await import("node:sqlite" as string)) as {
    DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => {
      prepare(sql: string): { all(): { loginId: string; passwordHash: string }[] };
      close(): void;
    };
  };
  const src = new sqlite.DatabaseSync(file, { readOnly: true });
  const rows = src.prepare(`SELECT "loginId", "passwordHash" FROM "User"`).all();
  src.close();
  let n = 0;
  for (const r of rows) {
    const res = await db.user.updateMany({ where: { loginId: r.loginId }, data: { passwordHash: r.passwordHash } });
    n += res.count;
  }
  return n;
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("本番環境では実行できません（空のデータベースに対してのみ使用）");
  if ((await db.user.count()) + (await db.order.count()) + (await db.product.count()) > 0) {
    throw new Error("データベースが空ではありません。新しいデータベースファイルに対して実行してください。");
  }

  await setup();

  const end = parseDateJst(TO);
  let lastDay = addDays(end, -1);
  while (!isBizDay(lastDay)) lastDay = addDays(lastDay, -1);

  for (day = parseDateJst(FROM); day <= lastDay; day = addDays(day, 1)) {
    if (!isBizDay(day)) continue;
    minutes = 0;
    await morningWarehouse();
    // 昨天的报价单：今天确定或放弃
    at("09:00");
    for (const id of pendingNextDay) {
      const o = await db.order.findUnique({ where: { id } });
      if (!o || o.status !== "PENDING") continue;
      const rep = await salesActor(o);
      if (chance(0.7)) await confirmAndHandle(id, rep);
      else if (await tryOp(() => cancelOrder(rep, id, o.version, "見積のみ、今回は発注見送り"))) await stamp({ id });
      later(2, 8);
    }
    pendingNextDay = [];
    await takeOrders();
    await retryBackorders("10:30");
    await endOfPeriodMorning(lastDay);
    await midDayChanges();
    if (ymd(day) === "2026-11-18") {
      at("11:40", 10);
      await bigDamage("P002", 4, "パレットごとフォークリフトで転倒、外箱・中身とも破損");
    }
    if (ymd(day) === "2026-11-19") {
      at("09:40", 10);
      await resolveGaps();
    }
    if (await receipts()) await retryBackorders("13:40");
    at("14:00");
    for (const id of pendingAfternoon) {
      const o = await db.order.findUnique({ where: { id } });
      if (!o || o.status !== "PENDING") continue;
      await confirmAndHandle(id, await salesActor(o));
      later(2, 6);
    }
    pendingAfternoon = [];
    await afternoonPicking();
    await maybeDamage();
    await pickingChanges();
    await purchasing();
    if (isLastBizDayOfMonth(day)) await stocktake();
    await endOfPeriodEvening(lastDay);
    if (ymd(day) === ITO_LAST_DAY) {
      // 退职：按运维说明由开发者执行的一次性处理（一期没有账号管理画面）
      await db.user.update({ where: { id: users.ito.id }, data: { active: false, passwordHash: "" } });
    }
  }

  const copied = ACCOUNTS_FROM ? await copyAccounts(ACCOUNTS_FROM) : 0;

  // ───── 结果 ─────
  const problems = await checkInvariants();
  const byStatus = await db.order.groupBy({ by: ["status"], _count: true });
  const byEvent = await db.orderEvent.groupBy({ by: ["type"], _count: true });
  const byMove = await db.stockMovement.groupBy({ by: ["type"], _count: true });
  const gaps = (await db.product.findMany()).filter((p) => p.committed > p.onHand).map((p) => `${p.code} 欠損${p.committed - p.onHand}`);
  console.log(`期間 ${FROM} 〜 ${ymd(lastDay)}（seed ${SEED}）`);
  console.log("注文:", Object.fromEntries(byStatus.map((r) => [r.status, r._count])));
  console.log("履歴:", Object.fromEntries(byEvent.map((r) => [r.type, r._count])));
  console.log("在庫履歴:", Object.fromEntries(byMove.map((r) => [r.type, r._count])));
  console.log("増量修正の拒否（在庫不足）:", stats.rejectedModify, "／ 再確定で在庫不足のまま:", stats.stillShort);
  console.log("期末の欠損:", gaps.join(", ") || "なし", "／ 未着の発注:", inbound.length, "件");
  console.log("パスワードを引き継いだアカウント:", copied);
  if (problems.length) {
    console.error("不変条件の違反:", problems);
    process.exitCode = 1;
  } else {
    console.log("不変条件：異常なし");
  }
}

main().finally(() => db.$disconnect());
