// 库存的底层操作。核心思想：
//   可销售库存 = 实物库存(onHand) − 已承诺(committed)
// 占用用"条件 UPDATE"一条 SQL 完成"检查 + 修改"：
//   UPDATE Product SET committed = committed + n WHERE id = ? AND committed + n <= onHand
// 数据库保证这条语句是原子的，所以两名销售同时确认时只有一个能成功 —— 不需要应用层加锁。
//
// 12/10 决定：损坏要如实登记，即使实物因此少于已承诺（= 履约缺口）。
// 缺口存在时可销售库存为负，上面的条件 UPDATE 会自动拒绝新的确认。

import { DomainError, type Shortage } from "@/domain/errors";
import type { Actor, MovementType } from "@/domain/types";
import type { Tx } from "./db";

/** 一次性占用多个商品；任一不足则抛 INSUFFICIENT_STOCK（调用方的事务会整体回滚） */
export async function reserveAll(tx: Tx, needs: Map<number, number>): Promise<void> {
  const shortages: Shortage[] = [];
  for (const [productId, qty] of needs) {
    if (qty <= 0) continue;
    const n = await tx.$executeRaw`
      UPDATE "Product" SET "committed" = "committed" + ${qty}
      WHERE "id" = ${productId} AND "committed" + ${qty} <= "onHand"`;
    if (n === 0) {
      const p = await tx.product.findUniqueOrThrow({ where: { id: productId } });
      shortages.push({ productId, requested: qty, available: p.onHand - p.committed });
    }
  }
  if (shortages.length > 0) {
    throw new DomainError("INSUFFICIENT_STOCK", "在庫が不足している商品があります。", shortages);
  }
}

/** 释放占用。释放量超过已承诺说明数据已经不一致，直接报错而不是悄悄改成 0 */
export async function releaseAll(tx: Tx, releases: Map<number, number>): Promise<void> {
  for (const [productId, qty] of releases) {
    if (qty <= 0) continue;
    const n = await tx.$executeRaw`
      UPDATE "Product" SET "committed" = "committed" - ${qty}
      WHERE "id" = ${productId} AND "committed" >= ${qty}`;
    if (n === 0) throw new Error(`invariant violated: release ${qty} of product ${productId}`);
  }
}

/** 写一条流水，并记录变动前后的实物数量（12/10：流水要能看出调整前后）。调用前 onHand 已更新。 */
async function writeMovement(
  tx: Tx,
  m: { productId: number; type: MovementType; quantity: number; reason?: string; orderId?: number },
  actor: Actor,
) {
  const p = await tx.product.findUniqueOrThrow({ where: { id: m.productId } });
  await tx.stockMovement.create({
    data: {
      productId: m.productId,
      type: m.type,
      quantity: m.quantity,
      onHandBefore: p.onHand - m.quantity,
      onHandAfter: p.onHand,
      reason: m.reason ?? "",
      orderId: m.orderId,
      actorId: actor.id,
    },
  });
}

/**
 * 发货：占用"兑现"为出库 —— 实物与已承诺同时减少，可销售库存不变。
 * 12/10 决定：发货时检查实物（损坏造成缺口时，实物可能不够这一单）。
 */
export async function shipOut(
  tx: Tx,
  lines: { productId: number; quantity: number }[],
  orderId: number,
  actor: Actor,
): Promise<void> {
  for (const l of lines) {
    const n = await tx.$executeRaw`
      UPDATE "Product"
      SET "onHand" = "onHand" - ${l.quantity}, "committed" = "committed" - ${l.quantity}
      WHERE "id" = ${l.productId} AND "committed" >= ${l.quantity} AND "onHand" >= ${l.quantity}`;
    if (n === 0) {
      const p = await tx.product.findUniqueOrThrow({ where: { id: l.productId } });
      if (p.onHand < l.quantity) {
        throw new DomainError(
          "INSUFFICIENT_STOCK",
          `${p.name}の実在庫（${p.onHand}${p.unit}）が出荷数（${l.quantity}${p.unit}）に足りないため出荷できません。担当営業に連絡してください。`,
        );
      }
      throw new Error(`invariant violated: ship ${l.quantity} of product ${l.productId}`);
    }
    await writeMovement(tx, { productId: l.productId, type: "SHIP", quantity: -l.quantity, orderId }, actor);
  }
}

/**
 * 改变实物库存（入库 / 损坏 / 盘点调整），并写一条流水。
 * 实物不能为负；但可以低于已承诺（履约缺口），由调用方提示受影响订单。
 */
export async function moveStock(
  tx: Tx,
  input: { productId: number; type: Exclude<MovementType, "SHIP">; quantity: number; reason: string },
  actor: Actor,
): Promise<void> {
  const { productId, type, quantity, reason } = input;
  if (quantity === 0) return;
  const n = await tx.$executeRaw`
    UPDATE "Product" SET "onHand" = "onHand" + ${quantity}
    WHERE "id" = ${productId} AND "onHand" + ${quantity} >= 0`;
  if (n === 0) {
    const p = await tx.product.findUnique({ where: { id: productId } });
    if (!p) throw new DomainError("NOT_FOUND", "商品が見つかりません。");
    throw new DomainError("VALIDATION", `実在庫（${p.onHand}${p.unit}）を超える数量は登録できません。`);
  }
  await writeMovement(tx, { productId, type, quantity, reason }, actor);
}

/** 履约缺口：实物少于已承诺的数量（0 = 没有缺口） */
export function gapOf(p: { onHand: number; committed: number }): number {
  return Math.max(0, p.committed - p.onHand);
}
