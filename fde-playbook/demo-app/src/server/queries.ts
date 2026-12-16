// 页面用的只读查询。写操作都在 orders.ts / inventory.ts，这里只读不写。

import type { OrderStatus } from "@/domain/types";
import { addDays, todayJst } from "@/lib/format";
import { db } from "./db";
import { gapOf } from "./stock";

export async function productsWithStock() {
  const ps = await db.product.findMany({ orderBy: { code: "asc" } });
  return ps.map((p) => ({ ...p, available: p.onHand - p.committed, gap: gapOf(p) }));
}

/** 订单一览。入荷待ち按「希望交货日 → 登记时间」排序（12/10 决定 05），其余按交货日 */
export async function listOrders(status?: OrderStatus | "OPEN") {
  const where =
    status === "OPEN" ? { status: { notIn: ["SHIPPED", "CANCELLED"] } } : status ? { status } : {};
  return db.order.findMany({
    where,
    include: { customer: true, assignee: true, lines: { include: { product: true } } },
    orderBy: [{ desiredDate: "asc" }, { createdAt: "asc" }],
  });
}

/** 有履约缺口的商品 ID（实物 < 已承诺） */
export async function gapProductIds(): Promise<Set<number>> {
  const ps = await db.product.findMany();
  return new Set(ps.filter((p) => gapOf(p) > 0).map((p) => p.id));
}

export type LineSnapshot = { productId: number; quantity: number; unitPrice: number };

/**
 * 备货中订单待确认的变更：上次「开始备货」或「确认变更」之后的修改，
 * 取最早一次修改前的明细 vs 现在的明细（12/10 决定 01：展示修改前后内容）。
 */
function pendingChange(
  events: { type: string; detail: string }[],
  current: LineSnapshot[],
): { before: LineSnapshot[]; after: LineSnapshot[] } | null {
  let firstBefore: LineSnapshot[] | null = null;
  for (const e of events) {
    if (e.type === "PICKING_STARTED" || e.type === "CHANGE_ACKED") firstBefore = null;
    else if (e.type === "MODIFIED" && firstBefore === null) {
      firstBefore = (JSON.parse(e.detail) as { before: LineSnapshot[] }).before;
    }
  }
  return firstBefore ? { before: firstBefore, after: current } : null;
}

export async function orderDetail(id: number) {
  const o = await db.order.findUnique({
    where: { id },
    include: {
      customer: true,
      assignee: true,
      lines: { include: { product: true }, orderBy: { productId: "asc" } },
      events: { include: { actor: true }, orderBy: { id: "asc" } },
    },
  });
  if (!o) return null;
  const change = o.needsWarehouseAck && o.status === "PICKING" ? pendingChange(o.events, o.lines) : null;
  return { ...o, change };
}

export async function warehouseBoard() {
  const orders = await db.order.findMany({
    where: {
      OR: [{ status: { in: ["CONFIRMED", "PICKING"] } }, { needsWarehouseAck: true }],
    },
    include: {
      customer: true,
      lines: { include: { product: true }, orderBy: { productId: "asc" } },
      events: { orderBy: { id: "asc" } },
    },
    orderBy: [{ desiredDate: "asc" }, { createdAt: "asc" }],
  });
  return orders.map((o) => ({
    ...o,
    change: o.needsWarehouseAck && o.status === "PICKING" ? pendingChange(o.events, o.lines) : null,
  }));
}

export async function ledger(productId: number) {
  const product = await db.product.findUnique({ where: { id: productId } });
  if (!product) return null;
  const movements = await db.stockMovement.findMany({
    where: { productId },
    include: { actor: true, order: { include: { customer: true } } },
    orderBy: { id: "desc" },
  });
  const reservations = await db.orderLine.findMany({
    where: { productId, order: { status: { in: ["CONFIRMED", "PICKING"] } } },
    include: { order: { include: { customer: true } } },
    orderBy: [{ order: { desiredDate: "asc" } }],
  });
  return { product: { ...product, available: product.onHand - product.committed, gap: gapOf(product) }, movements, reservations };
}

/** 法人早报的五项指标（12/10 会议纪要第 3 节）+ 要注意（损坏造成的缺口） */
export async function dashboard() {
  const today = todayJst();
  const tomorrow = addDays(today, 1);
  const open = { status: { notIn: ["SHIPPED", "CANCELLED"] } };
  const include = { customer: true } as const;
  const [dueToday, backorder, overdue, changed, products] = await Promise.all([
    db.order.findMany({ where: { ...open, desiredDate: { gte: today, lt: tomorrow } }, include, orderBy: { createdAt: "asc" } }),
    db.order.findMany({ where: { status: "BACKORDER" }, include, orderBy: [{ desiredDate: "asc" }, { createdAt: "asc" }] }),
    db.order.findMany({ where: { ...open, desiredDate: { lt: today } }, include, orderBy: { desiredDate: "asc" } }),
    db.order.findMany({ where: { needsWarehouseAck: true }, include, orderBy: { updatedAt: "desc" } }),
    productsWithStock(),
  ]);
  const shippedToday = await db.order.count({ where: { status: "SHIPPED", shippedAt: { gte: today, lt: tomorrow } } });
  const belowSafety = products.filter((p) => p.available < p.safetyStock);
  const gaps = products.filter((p) => p.gap > 0);
  const gapOrders = gaps.length
    ? await db.order.findMany({
        where: { status: { in: ["CONFIRMED", "PICKING"] }, lines: { some: { productId: { in: gaps.map((g) => g.id) } } } },
        include,
        orderBy: { desiredDate: "desc" },
      })
    : [];
  return { today, dueToday, shippedToday, backorder, overdue, changed, belowSafety, gaps, gapOrders };
}
