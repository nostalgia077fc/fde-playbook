// 库存不变式检查。测试里每一步之后都跑；上线后也可以作为"每日自检"，
// 取代月底花两个下午人工核对 Excel。
//
//   1. 已承诺 = 所有「已确认」「备货中」订单明细数量之和
//   2. 实物 ≥ 0，已承诺 ≥ 0
//   3. 实物库存 = 库存流水之和
//   4. 流水连续：每条 before = 上一条 after，after = before + 数量
//
// 注意：实物 < 已承诺（损坏造成的履约缺口）不是数据错误，而是需要销售处理的业务状态（12/10 决定）。

import { db } from "./db";

export type Violation = { productId: number; code: string; message: string };

export async function checkInvariants(): Promise<Violation[]> {
  const [products, reserved, movements] = await Promise.all([
    db.product.findMany(),
    db.orderLine.groupBy({
      by: ["productId"],
      where: { order: { status: { in: ["CONFIRMED", "PICKING"] } } },
      _sum: { quantity: true },
    }),
    db.stockMovement.findMany({ orderBy: { id: "asc" } }),
  ]);
  const reservedBy = new Map(reserved.map((r) => [r.productId, r._sum.quantity ?? 0]));

  const v: Violation[] = [];
  const last = new Map<number, number>(); // productId → 上一条流水的 after
  for (const m of movements) {
    const prev = last.get(m.productId) ?? 0;
    if (m.onHandBefore !== prev || m.onHandAfter !== m.onHandBefore + m.quantity) {
      v.push({
        productId: m.productId,
        code: "LEDGER_BROKEN",
        message: `movement ${m.id}: before=${m.onHandBefore}, after=${m.onHandAfter}, qty=${m.quantity}, prev=${prev}`,
      });
    }
    last.set(m.productId, m.onHandAfter);
  }

  for (const p of products) {
    const expectCommitted = reservedBy.get(p.id) ?? 0;
    if (p.committed !== expectCommitted) {
      v.push({ productId: p.id, code: "COMMITTED_MISMATCH", message: `${p.code}: committed=${p.committed}, orders=${expectCommitted}` });
    }
    if (p.committed < 0 || p.onHand < 0) {
      v.push({ productId: p.id, code: "NEGATIVE", message: `${p.code}: committed=${p.committed}, onHand=${p.onHand}` });
    }
    const expectOnHand = last.get(p.id) ?? 0;
    if (p.onHand !== expectOnHand) {
      v.push({ productId: p.id, code: "ONHAND_MISMATCH", message: `${p.code}: onHand=${p.onHand}, ledger=${expectOnHand}` });
    }
  }
  return v;
}
