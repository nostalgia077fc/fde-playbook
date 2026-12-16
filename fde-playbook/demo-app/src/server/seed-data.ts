// 初始数据：12/10 会议纪要第 3、5 节（验收剧本 12/11 09:00 的状态）。
// 测试和演示环境共用同一份，保证"测试通过的场景"就是"演示的场景"。
// 数据均为虚构（FDE 实习模拟项目）。

import type { Role } from "@/domain/types";
import { db } from "./db";
import { hashPassword } from "./password";
import { receiveStock } from "./inventory";

export const SEED_USERS = [
  { key: "tanaka", loginId: "tanaka", name: "田中", role: "SALES" },
  { key: "yamamoto", loginId: "yamamoto", name: "山本", role: "SALES" },
  { key: "sato", loginId: "sato", name: "佐藤", role: "WAREHOUSE_LEAD" },
  { key: "picker", loginId: "souko", name: "倉庫スタッフ", role: "WAREHOUSE" },
  { key: "suzuki", loginId: "suzuki", name: "鈴木", role: "INVENTORY" },
  { key: "nakamura", loginId: "nakamura", name: "中村", role: "MANAGER" },
] as const satisfies readonly { key: string; loginId: string; name: string; role: Role }[];

export const SEED_CUSTOMERS = [
  { key: "aoyama", code: "C001", name: "青山ホテル", address: "東京都港区南青山99-1-1" },
  { key: "yamada", code: "C002", name: "山田飲食", address: "東京都台東区上野99-2-2" },
  { key: "sakura", code: "C003", name: "さくら介護センター", address: "東京都世田谷区桜99-3-3" },
] as const;

// [コード, 商品名, 単位, 入数, 単価(税抜), 安全在庫, 初期在庫]
export const SEED_PRODUCTS = [
  ["P001", "A4コピー用紙", "箱", "500枚×5冊", 2400, 20, 120],
  ["P002", "業務用洗剤", "箱", "4L×4本", 1800, 10, 18],
  ["P003", "45Lゴミ袋", "袋", "50枚入", 950, 20, 85], // 12/10 决定 06：单位统一为「袋」
  ["P004", "紙コップ", "包", "100個入", 680, 30, 200],
  ["P005", "ハンドソープ", "本", "500ml", 420, 10, 42],
] as const;

type SeedResult = {
  users: Record<(typeof SEED_USERS)[number]["key"], { id: number; role: Role }>;
  customers: Record<(typeof SEED_CUSTOMERS)[number]["key"], number>;
  products: Record<(typeof SEED_PRODUCTS)[number][0], number>;
};

/**
 * 写入初始数据。password 为空时账号不能登录（测试用，省掉 scrypt 的耗时）。
 * 初始库存通过「入库」流水登记，所以流水从第一天起就完整。
 */
export async function seedBase(opts: { password?: string } = {}): Promise<SeedResult> {
  const passwordHash = opts.password ? await hashPassword(opts.password) : "";
  const users = {} as SeedResult["users"];
  for (const u of SEED_USERS) {
    const row = await db.user.create({ data: { loginId: u.loginId, name: u.name, role: u.role, passwordHash } });
    users[u.key] = { id: row.id, role: u.role };
  }
  const customers = {} as SeedResult["customers"];
  for (const c of SEED_CUSTOMERS) {
    const row = await db.customer.create({ data: { code: c.code, name: c.name, address: c.address } });
    customers[c.key] = row.id;
  }
  const products = {} as SeedResult["products"];
  for (const [code, name, unit, packSpec, unitPrice, safetyStock, stock] of SEED_PRODUCTS) {
    const p = await db.product.create({ data: { code, name, unit, packSpec, unitPrice, safetyStock } });
    products[code] = p.id;
    await receiveStock(users.suzuki, p.id, stock, "初期在庫（実地棚卸で確認済み）");
  }
  return { users, customers, products };
}

export async function resetDb() {
  await db.orderEvent.deleteMany();
  await db.stockMovement.deleteMany();
  await db.orderLine.deleteMany();
  await db.order.deleteMany();
  await db.product.deleteMany();
  await db.customer.deleteMany();
  await db.user.deleteMany();
}
