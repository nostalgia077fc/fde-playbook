// 库存操作：入库、损坏、盘点调整。实物库存只能通过这里（和发货）改变，每次都留流水。
// 12/10 决定：这些操作只由「仕入・在庫管理」执行。

import { DomainError } from "@/domain/errors";
import type { Actor, Role } from "@/domain/types";
import { inTx, type Tx } from "./db";
import { gapOf, moveStock } from "./stock";

const STOCK_ROLES: readonly Role[] = ["INVENTORY"];

function assertRole(actor: Actor, roles: readonly Role[]) {
  if (!roles.includes(actor.role)) throw new DomainError("FORBIDDEN", "この操作を行う権限がありません。");
}

function assertPositiveInt(n: number) {
  if (!Number.isInteger(n) || n <= 0) throw new DomainError("VALIDATION", "数量は1以上の整数で入力してください。");
}

function requireReason(reason: string) {
  if (!reason.trim()) throw new DomainError("VALIDATION", "理由を入力してください。");
}

/** 实物变少后，如果出现履约缺口，列出占用了该商品的订单（交货日晚的在前，供销售判断） */
export type StockImpact = {
  gap: number; // 实物比已承诺少多少
  affectedOrders: { id: number; status: string; customerName: string; assigneeName: string; desiredDate: Date; quantity: number }[];
};

async function impactOf(tx: Tx, productId: number): Promise<StockImpact> {
  const p = await tx.product.findUniqueOrThrow({ where: { id: productId } });
  const gap = gapOf(p);
  if (gap === 0) return { gap, affectedOrders: [] };
  const lines = await tx.orderLine.findMany({
    where: { productId, order: { status: { in: ["CONFIRMED", "PICKING"] } } },
    include: { order: { include: { customer: true, assignee: true } } },
    orderBy: [{ order: { desiredDate: "desc" } }, { order: { createdAt: "desc" } }],
  });
  return {
    gap,
    affectedOrders: lines.map((l) => ({
      id: l.orderId,
      status: l.order.status,
      customerName: l.order.customer.name,
      assigneeName: l.order.assignee.name,
      desiredDate: l.order.desiredDate,
      quantity: l.quantity,
    })),
  };
}

/** 入库。分批到货就分多次登记（如 100 箱分 60 + 40）。 */
export async function receiveStock(actor: Actor, productId: number, quantity: number, reason = "") {
  assertRole(actor, STOCK_ROLES);
  assertPositiveInt(quantity);
  await inTx((tx) => moveStock(tx, { productId, type: "RECEIVE", quantity, reason }, actor));
}

/** 损坏：如实扣减实物（12/10 决定），返回履约缺口与受影响订单。不自动取消、不自动转回。 */
export async function recordDamage(
  actor: Actor,
  productId: number,
  quantity: number,
  reason: string,
): Promise<StockImpact> {
  assertRole(actor, STOCK_ROLES);
  assertPositiveInt(quantity);
  requireReason(reason);
  return inTx(async (tx) => {
    await moveStock(tx, { productId, type: "DAMAGE", quantity: -quantity, reason }, actor);
    return impactOf(tx, productId);
  });
}

/** 盘点调整：录入实盘数，系统生成差异流水；必须填写原因。 */
export async function adjustToCount(actor: Actor, productId: number, countedQuantity: number, reason: string) {
  assertRole(actor, STOCK_ROLES);
  if (!Number.isInteger(countedQuantity) || countedQuantity < 0) {
    throw new DomainError("VALIDATION", "実棚数は0以上の整数で入力してください。");
  }
  requireReason(reason);
  return inTx(async (tx) => {
    const p = await tx.product.findUnique({ where: { id: productId } });
    if (!p) throw new DomainError("NOT_FOUND", "商品が見つかりません。");
    const diff = countedQuantity - p.onHand;
    await moveStock(tx, { productId, type: "ADJUST", quantity: diff, reason }, actor);
    return { diff, ...(await impactOf(tx, productId)) };
  });
}
