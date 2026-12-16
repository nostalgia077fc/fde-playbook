// 最终验收证据生成（验收书第 3、4、5 节）
//
//   npm run acceptance:evidence
//
// 1. 运行全部自动测试，结果保存为 JSON
// 2. 在独立的数据库（prisma/acceptance.db）里，按验收书第 3 节逐步执行全天剧本，
//    每一步记录「预期值 / 实际值」
// 3. 写出 demo-data/logs/acceptance/最终验收_执行记录.md
//
// 剧本调用的函数，与画面上按钮调用的是同一批服务端函数（src/server/orders.ts 等）。

import { execSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = process.cwd();
const OUT_DIR = path.resolve(ROOT, "demo-data/logs/acceptance");
const DB_URL = "file:./acceptance.db?connection_limit=1";

function sh(cmd: string, env: Record<string, string> = {}) {
  return execSync(cmd, { cwd: ROOT, env: { ...process.env, ...env }, stdio: "pipe" }).toString();
}

type TestJson = {
  numTotalTests: number; numPassedTests: number; numFailedTests: number;
  testResults: { name: string; assertionResults: { fullName: string; status: string; duration?: number }[] }[];
};

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const startedAt = new Date();

  // ── 1. 自动测试 ──
  const jsonPath = path.join(OUT_DIR, "自动测试结果.json");
  try {
    sh(`npx vitest run --reporter=json --outputFile="${jsonPath}"`);
  } catch {
    /* 失败也继续，结果写进报告 */
  }
  const tests = JSON.parse(readFileSync(jsonPath, "utf8")) as TestJson;

  // ── 2. 全天剧本 ──
  process.env.DATABASE_URL = DB_URL;
  sh("rm -f prisma/acceptance.db prisma/acceptance.db-journal");
  sh("npx prisma db push --skip-generate", { DATABASE_URL: DB_URL });
  const { db } = await import("../src/server/db");
  const { seedBase } = await import("../src/server/seed-data");
  const orders = await import("../src/server/orders");
  const inv = await import("../src/server/inventory");
  const { checkInvariants } = await import("../src/server/invariants");
  const { dashboard } = await import("../src/server/queries");
  const { todayJst } = await import("../src/lib/format");

  const s = await seedBase();
  const P = s.products;
  const { tanaka, yamamoto, sato, suzuki } = s.users;
  const today = todayJst();

  type Row = { time: string; who: string; event: string; expect: [number, number, number]; actual: [number, number, number]; note: string };
  const rows: Row[] = [];
  const p2 = async (): Promise<[number, number, number]> => {
    const p = await db.product.findUniqueOrThrow({ where: { id: P.P002 } });
    return [p.onHand, p.committed, p.onHand - p.committed];
  };
  const step = async (time: string, who: string, event: string, expect: [number, number, number], run: () => Promise<string>) => {
    let note: string;
    try {
      note = await run();
    } catch (e) {
      note = `❌ 例外：${(e as Error).message}`;
    }
    const v = await checkInvariants();
    if (v.length) note += ` ／ ❌ 不変式違反 ${v.length} 件`;
    rows.push({ time, who, event, expect, actual: await p2(), note });
  };

  await step("09:00", "—", "初始化", [18, 0, 18], async () => "初期データ（全商品 引当 0）");
  let aoyama = 0, aV = 0, yamada = 0, yV = 0, oldPickList = 0;
  await step("09:05", "田中", "青山酒店确认：复印纸20、清洁剂10、垃圾袋15", [18, 10, 8], async () => {
    const o = await orders.createOrder(tanaka, {
      customerId: s.customers.aoyama, desiredDate: today,
      lines: [{ productId: P.P001, quantity: 20 }, { productId: P.P002, quantity: 10 }, { productId: P.P003, quantity: 15 }],
    });
    const r = await orders.confirmOrder(tanaka, o.id, 1);
    aoyama = o.id; aV = r.version;
    return `状態 ${r.status}`;
  });
  await step("09:10", "山本", "山田餐饮：清洁剂12、洗手液5；整单等待补货", [18, 10, 8], async () => {
    const o = await orders.createOrder(yamamoto, {
      customerId: s.customers.yamada, desiredDate: today,
      lines: [{ productId: P.P002, quantity: 12 }, { productId: P.P005, quantity: 5 }],
    });
    const r = await orders.confirmOrder(yamamoto, o.id, 1);
    yamada = o.id; yV = r.version;
    const p5 = await db.product.findUniqueOrThrow({ where: { id: P.P005 } });
    return `状態 ${r.status}（不足：必要 ${r.status === "BACKORDER" ? r.shortages[0].requested : "-"} / 引当可能 ${r.status === "BACKORDER" ? r.shortages[0].available : "-"}）。洗手液引当 ${p5.committed}（部分占用なし）`;
  });
  await step("09:30", "佐藤", "青山酒店开始备货", [18, 10, 8], async () => {
    const r = await orders.startPicking(sato, aoyama, aV);
    aV = r.version; oldPickList = r.version;
    return `状態 PICKING、ピッキングリスト 第${r.version}版`;
  });
  await step("10:15", "田中", "清洁剂改为6；变更待核对", [18, 6, 12], async () => {
    const r = await orders.modifyOrder(tanaka, aoyama, aV, {
      lines: [{ productId: P.P001, quantity: 20 }, { productId: P.P002, quantity: 6 }, { productId: P.P003, quantity: 15 }],
      reason: "顧客から数量変更の連絡",
    });
    aV = r.version;
    const o = await db.order.findUniqueOrThrow({ where: { id: aoyama } });
    return `第${r.version}版、倉庫確認待ち=${o.needsWarehouseAck}`;
  });
  await step("10:40", "佐藤", "确认变更，按新版发货", [12, 0, 12], async () => {
    const notes: string[] = [];
    try {
      await orders.shipOrder(sato, aoyama, aV);
      notes.push("❌ 未確認なのに出荷できた");
    } catch (e) {
      notes.push(`確認前の出荷 → 拒否（${(e as { code?: string }).code}）`);
    }
    const k = await orders.acknowledgeChange(sato, aoyama, aV);
    try {
      await orders.shipOrder(sato, aoyama, oldPickList);
      notes.push("❌ 旧版で出荷できた");
    } catch (e) {
      notes.push(`旧版（第${oldPickList}版）で出荷 → 拒否（${(e as { code?: string }).code}）`);
    }
    await orders.shipOrder(sato, aoyama, k.version);
    notes.push(`新版（第${k.version}版）で出荷 → 成功`);
    try {
      await orders.shipOrder(sato, aoyama, k.version);
      notes.push("❌ 二重出荷できた");
    } catch (e) {
      notes.push(`同じリストで再出荷 → 拒否（${(e as { code?: string }).code}）`);
    }
    return notes.join("；");
  });
  await step("11:00", "铃木", "到货20箱", [32, 0, 32], async () => {
    await inv.receiveStock(suzuki, P.P002, 20, "第1便");
    return "入荷登録";
  });
  await step("11:15", "山本", "山田餐饮重新确认", [32, 12, 20], async () => {
    const r = await orders.confirmOrder(yamamoto, yamada, yV);
    yV = r.version;
    return `状態 ${r.status}`;
  });
  await step("13:30", "铃木", "登记损坏21箱，提示履约缺口1箱", [11, 12, -1], async () => {
    const r = await inv.recordDamage(suzuki, P.P002, 21, "漏液");
    const o = await db.order.findUniqueOrThrow({ where: { id: yamada } });
    return `欠損 ${r.gap}箱、影響注文：${r.affectedOrders.map((x) => `J-${String(x.id).padStart(5, "0")}（担当 ${x.assigneeName}）`).join("、")}；注文は ${o.status} のまま（自動キャンセルなし）；画面表示は 引当可能 0・欠損 ${r.gap}`;
  });
  await step("14:00", "山本", "客户同意延期，转回等待补货", [11, 0, 11], async () => {
    const r = await orders.moveToBackorder(yamamoto, yamada, yV, "顧客と相談、納期延期で合意");
    yV = r.version;
    return "状態 BACKORDER、引当解除";
  });
  await step("15:00", "铃木＋山本", "到货10箱，重新确认", [21, 12, 9], async () => {
    await inv.receiveStock(suzuki, P.P002, 10, "第2便");
    const r = await orders.confirmOrder(yamamoto, yamada, yV);
    return `状態 ${r.status}`;
  });

  // ── 3. 最终核对 ──
  const finalExpect: Record<string, [number, number, number]> = {
    P001: [100, 0, 100], P002: [21, 12, 9], P003: [70, 0, 70], P004: [200, 0, 200], P005: [42, 5, 37],
  };
  const products = await db.product.findMany({ orderBy: { code: "asc" } });
  const finalRows = products.map((p) => {
    const a: [number, number, number] = [p.onHand, p.committed, p.onHand - p.committed];
    return { p, expect: finalExpect[p.code], actual: a, ok: JSON.stringify(a) === JSON.stringify(finalExpect[p.code]) };
  });
  const orderRows = await db.order.findMany({ include: { customer: true, events: { include: { actor: true }, orderBy: { id: "asc" } } }, orderBy: { id: "asc" } });
  const dash = await dashboard();
  const violations = await checkInvariants();
  const eq = (a: number[], b: number[]) => a.every((x, i) => x === b[i]);
  const stepsOk = rows.filter((r) => eq(r.expect, r.actual) && !r.note.includes("❌")).length;
  const finalOk = finalRows.filter((r) => r.ok).length;

  const EV: Record<string, string> = {
    CREATED: "登録", CONFIRMED: "確定", BACKORDERED: "入荷待ち", MODIFIED: "修正", CANCELLED: "キャンセル",
    PICKING_STARTED: "出荷準備開始", CHANGE_ACKED: "変更確認", SHIPPED: "出荷",
  };
  const fmt = (t: number[]) => t.join(" / ");
  const md: string[] = [];
  md.push(
    "# 最终验收 · 执行记录（自动生成）",
    "",
    `- 生成时间：${startedAt.toISOString()}（UTC）`,
    `- 运行环境：Node ${process.version} / ${os.platform()} ${os.arch()} / SQLite（本地，独立的验收数据库）`,
    "- 生成命令：`npm run acceptance:evidence`（任何人都可以重新运行，得到同样的结果）",
    "- 说明：剧本调用的是画面按钮背后的同一批服务端函数。这里证明的是**业务逻辑与数据**；画面操作的证据见《画面实操记录》。",
    "",
    "## 1. 自动测试",
    "",
    `**${tests.numPassedTests} / ${tests.numTotalTests} 通过**，失败 ${tests.numFailedTests}。`,
    "",
    "| 文件 | 测试 | 结果 |",
    "|---|---|---|",
    ...tests.testResults.flatMap((f) =>
      f.assertionResults.map((t) => `| ${path.basename(f.name)} | ${t.fullName} | ${t.status === "passed" ? "✅" : "❌ " + t.status} |`),
    ),
    "",
    "## 2. 全天业务验收剧本（验收书第 3 节，21 箱损坏版）",
    "",
    `清洁剂（P002）实物 / 占用 / 差额。**${stepsOk} / ${rows.length} 步与预期一致。**`,
    "",
    "| 时间 | 人员 | 业务事件 | 预期 | 实际 | 判定 | 系统反应 |",
    "|---|---|---|---|---|---|---|",
    ...rows.map((r) => `| ${r.time} | ${r.who} | ${r.event} | ${fmt(r.expect)} | ${fmt(r.actual)} | ${eq(r.expect, r.actual) && !r.note.includes("❌") ? "✅" : "❌"} | ${r.note} |`),
    "",
    "## 3. 最终库存核对（验收书第 4 节）",
    "",
    `**${finalOk} / ${finalRows.length} 个商品与预期一致。**`,
    "",
    "| 商品 | 预期 实物/占用/可售 | 实际 | 判定 |",
    "|---|---|---|---|",
    ...finalRows.map((r) => `| ${r.p.code} ${r.p.name} | ${fmt(r.expect)} | ${fmt(r.actual)} | ${r.ok ? "✅" : "❌"} |`),
    "",
    "**订单与履历：**",
    "",
    ...orderRows.flatMap((o) => [
      `- J-${String(o.id).padStart(5, "0")} ${o.customer.name}：**${o.status}**（第 ${o.version} 版）`,
      `  - ${o.events.map((e) => `${EV[e.type] ?? e.type}(${e.actor.name}${e.reason ? "・" + e.reason : ""})`).join(" → ")}`,
    ]),
    "",
    "**法人早报（同一时点）：**",
    "",
    "| 指标 | 实际 | 预期 |",
    "|---|---|---|",
    `| 本日出荷予定（未出荷） | ${dash.dueToday.length} 件（另 本日出荷済み ${dash.shippedToday} 件） | 1 件（山田飲食）＋出荷済み 1 件 |`,
    `| 入荷待ち | ${dash.backorder.length} 件 | 0 件 |`,
    `| 納期超過・未出荷 | ${dash.overdue.length} 件 | 0 件 |`,
    `| 出荷準備中に変更あり | ${dash.changed.length} 件 | 0 件 |`,
    `| 安全在庫を下回る商品 | ${dash.belowSafety.length} 品目（${dash.belowSafety.map((p) => `${p.name} 可售 ${p.onHand - p.committed} < 安全 ${p.safetyStock}`).join("、")}） | 1 品目（清洁剂 9 < 10） |`,
    "",
    `**库存不变式：** ${violations.length === 0 ? "✅ 无违反（已占用 = 订单合计；实物 = 流水合计；流水前后数量连续；无负数）" : "❌ " + violations.map((v) => v.message).join("；")}`,
    "",
  );
  writeFileSync(path.join(OUT_DIR, "最终验收_执行记录.md"), md.join("\n"));
  await db.$disconnect();
  console.log(`自動テスト ${tests.numPassedTests}/${tests.numTotalTests}、剧本 ${stepsOk}/${rows.length}、最终库存 ${finalOk}/${finalRows.length}`);
  console.log(`→ ${path.join(OUT_DIR, "最终验收_执行记录.md")}`);
  if (tests.numFailedTests || stepsOk !== rows.length || finalOk !== finalRows.length || violations.length) process.exitCode = 1;
}

main();
