// 订单业务操作。每个函数 = 一个用户操作 = 一个数据库事务。
// 规则来源：../chapters/02-定规则.md（库存占用生命周期表）

import { DomainError, type Shortage } from "@/domain/errors";
import {
  assertCan,
  assertTransition,
  lineDelta,
  requiresWarehouseAck,
  reserves,
  validateLines,
} from "@/domain/rules";
import type { Actor, LineInput, OrderStatus } from "@/domain/types";
import { inTx, type Tx } from "./db";
import { releaseAll, reserveAll, shipOut } from "./stock";

type Line = { productId: number; quantity: number };

async function loadOrder(tx: Tx, orderId: number, expectedVersion: number) {
  const order = await tx.order.findUnique({ where: { id: orderId }, include: { lines: true } });
  if (!order) throw new DomainError("NOT_FOUND", "注文が見つかりません。");
  if (order.version !== expectedVersion) {
    throw new DomainError(
      "STALE_VERSION",
      "この注文は他の人によって更新されています。画面を再読み込みしてください。",
    );
  }
  return { ...order, status: order.status as OrderStatus };
}

/** 版本号 +1 并更新订单。where 里带上旧版本号，防止两人同时修改同一订单。 */
async function bump(
  tx: Tx,
  order: { id: number; version: number },
  data: Record<string, unknown>,
): Promise<number> {
  const r = await tx.order.updateMany({
    where: { id: order.id, version: order.version },
    data: { ...data, version: { increment: 1 } },
  });
  if (r.count === 0) {
    throw new DomainError("STALE_VERSION", "この注文は他の人によって更新されています。");
  }
  return order.version + 1;
}

async function logEvent(
  tx: Tx,
  e: {
    orderId: number;
    version: number;
    type: string;
    fromStatus: OrderStatus | null;
    toStatus: OrderStatus;
    actor: Actor;
    reason?: string;
    detail?: unknown;
  },
) {
  await tx.orderEvent.create({
    data: {
      orderId: e.orderId,
      version: e.version,
      type: e.type,
      fromStatus: e.fromStatus,
      toStatus: e.toStatus,
      reason: e.reason ?? "",
      detail: JSON.stringify(e.detail ?? {}),
      actorId: e.actor.id,
    },
  });
}

const sumByProduct = (lines: Line[]) => lineDelta([], lines);

function requireReason(reason: string | undefined): string {
  const r = (reason ?? "").trim();
  if (!r) throw new DomainError("VALIDATION", "理由を入力してください。");
  return r;
}

/**
 * 确定每行单价。销售可以改单价（12/10 决定 04）；未指定时：
 *   - 修改订单：沿用这张订单原来的单价 —— 标准价后来调整，不影响已登记的订单
 *   - 新商品行 / 新订单：用商品当前标准价
 */
async function priceLines(tx: Tx, lines: LineInput[], existing: { productId: number; unitPrice: number }[] = []) {
  const products = await tx.product.findMany({ where: { id: { in: lines.map((l) => l.productId) } } });
  const byId = new Map(products.map((p) => [p.id, p]));
  const oldPrice = new Map(existing.map((l) => [l.productId, l.unitPrice]));
  return lines.map((l) => {
    const p = byId.get(l.productId);
    if (!p) throw new DomainError("NOT_FOUND", `商品（ID ${l.productId}）が見つかりません。`);
    return {
      productId: l.productId,
      quantity: l.quantity,
      unitPrice: l.unitPrice ?? oldPrice.get(l.productId) ?? p.unitPrice,
    };
  });
}

// ───────────────────────── 登记 ─────────────────────────

export async function createOrder(
  actor: Actor,
  input: {
    customerId: number;
    desiredDate: Date;
    deliveryAddress?: string;
    lines: LineInput[];
    note?: string;
  },
) {
  assertCan(actor, "create");
  validateLines(input.lines);
  return inTx(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id: input.customerId } });
    if (!customer) throw new DomainError("NOT_FOUND", "顧客が見つかりません。");
    const lines = await priceLines(tx, input.lines);
    const order = await tx.order.create({
      data: {
        customerId: customer.id,
        deliveryAddress: input.deliveryAddress ?? customer.address,
        desiredDate: input.desiredDate,
        status: "PENDING",
        assigneeId: actor.id,
        note: input.note ?? "",
        lines: { create: lines },
      },
    });
    await logEvent(tx, {
      orderId: order.id,
      version: 1,
      type: "CREATED",
      fromStatus: null,
      toStatus: "PENDING",
      actor,
      detail: { lines },
    });
    return order;
  });
}

// ───────────────────────── 确认（占用库存） ─────────────────────────

export type ConfirmResult =
  | { status: "CONFIRMED"; version: number }
  | { status: "BACKORDER"; version: number; shortages: Shortage[] };

/**
 * 待确认/等待补货 → 已确认：全部明细都够才占用（全有或全无）。
 * 不够时：待确认 → 等待补货（记录缺货明细）；等待补货 → 保持不变。
 */
export async function confirmOrder(
  actor: Actor,
  orderId: number,
  expectedVersion: number,
): Promise<ConfirmResult> {
  assertCan(actor, "confirm");
  try {
    return await inTx(async (tx) => {
      const order = await loadOrder(tx, orderId, expectedVersion);
      assertTransition("confirm", order.status);
      await reserveAll(tx, sumByProduct(order.lines));
      const version = await bump(tx, order, { status: "CONFIRMED" });
      await logEvent(tx, {
        orderId, version, type: "CONFIRMED", fromStatus: order.status, toStatus: "CONFIRMED", actor,
      });
      return { status: "CONFIRMED" as const, version };
    });
  } catch (e) {
    if (!(e instanceof DomainError) || e.code !== "INSUFFICIENT_STOCK") throw e;
    // 占用事务已回滚；另开事务把订单标记为等待补货
    const shortages = e.shortages ?? [];
    return inTx(async (tx) => {
      const order = await loadOrder(tx, orderId, expectedVersion);
      if (order.status === "BACKORDER") {
        return { status: "BACKORDER" as const, version: order.version, shortages };
      }
      const version = await bump(tx, order, { status: "BACKORDER" });
      await logEvent(tx, {
        orderId, version, type: "BACKORDERED", fromStatus: order.status, toStatus: "BACKORDER",
        actor, reason: "在庫不足", detail: { shortages },
      });
      return { status: "BACKORDER" as const, version, shortages };
    });
  }
}

/**
 * 已确认/备货中 → 等待补货（手动）：与客户沟通后决定等货一起发。释放全部占用，必须填写原因。
 * 12/11：备货中转回时，仓库可能已经拣了货 → 标记需仓库负责人确认「棚戻し完了」。
 */
export async function moveToBackorder(
  actor: Actor,
  orderId: number,
  expectedVersion: number,
  reason: string,
) {
  assertCan(actor, "toBackorder");
  const r = requireReason(reason);
  return inTx(async (tx) => {
    const order = await loadOrder(tx, orderId, expectedVersion);
    assertTransition("toBackorder", order.status);
    await releaseAll(tx, sumByProduct(order.lines));
    const ack = requiresWarehouseAck(order.status);
    const version = await bump(tx, order, { status: "BACKORDER", ...(ack ? { needsWarehouseAck: true } : {}) });
    await logEvent(tx, {
      orderId, version, type: "BACKORDERED", fromStatus: order.status, toStatus: "BACKORDER", actor, reason: r,
      detail: { needsWarehouseAck: ack },
    });
    return { version };
  });
}

// ───────────────────────── 修改 ─────────────────────────

/**
 * 修改明细 / 交货日 / 地址。
 * - 已确认、备货中：按差额调整占用；加量不够 → 拒绝修改（12/9 决定），订单保持原样。
 * - 备货中：修改后需仓库负责人确认才能发货。
 */
export async function modifyOrder(
  actor: Actor,
  orderId: number,
  expectedVersion: number,
  input: { lines: LineInput[]; desiredDate?: Date; deliveryAddress?: string; note?: string; reason?: string },
) {
  assertCan(actor, "modify");
  validateLines(input.lines);
  return inTx(async (tx) => {
    const order = await loadOrder(tx, orderId, expectedVersion);
    assertTransition("modify", order.status);
    const newLines = await priceLines(tx, input.lines, order.lines);

    if (reserves(order.status)) {
      const delta = lineDelta(order.lines, newLines);
      const releases = new Map([...delta].filter(([, d]) => d < 0).map(([k, d]) => [k, -d]));
      const needs = new Map([...delta].filter(([, d]) => d > 0));
      await releaseAll(tx, releases); // 先释放再占用：同一事务内，失败会整体回滚
      await reserveAll(tx, needs); // 不够 → 抛 INSUFFICIENT_STOCK → 修改被拒绝
    }

    await tx.orderLine.deleteMany({ where: { orderId } });
    await tx.orderLine.createMany({ data: newLines.map((l) => ({ ...l, orderId })) });
    const ack = requiresWarehouseAck(order.status);
    const version = await bump(tx, order, {
      desiredDate: input.desiredDate ?? order.desiredDate,
      deliveryAddress: input.deliveryAddress ?? order.deliveryAddress,
      note: input.note ?? order.note,
      ...(ack ? { needsWarehouseAck: true } : {}),
    });
    await logEvent(tx, {
      orderId, version, type: "MODIFIED", fromStatus: order.status, toStatus: order.status, actor,
      reason: input.reason,
      detail: {
        before: order.lines.map(({ productId, quantity, unitPrice }) => ({ productId, quantity, unitPrice })),
        after: newLines,
        needsWarehouseAck: ack,
      },
    });
    return { version };
  });
}

// ───────────────────────── 取消 ─────────────────────────

/** 取消：已确认/备货中释放占用（12/9 决定）。备货中取消需仓库负责人确认货已回架。 */
export async function cancelOrder(actor: Actor, orderId: number, expectedVersion: number, reason?: string) {
  assertCan(actor, "cancel");
  return inTx(async (tx) => {
    const order = await loadOrder(tx, orderId, expectedVersion);
    assertTransition("cancel", order.status);
    if (reserves(order.status)) await releaseAll(tx, sumByProduct(order.lines));
    const ack = requiresWarehouseAck(order.status);
    const version = await bump(tx, order, { status: "CANCELLED", ...(ack ? { needsWarehouseAck: true } : {}) });
    await logEvent(tx, {
      orderId, version, type: "CANCELLED", fromStatus: order.status, toStatus: "CANCELLED", actor,
      reason, detail: { needsWarehouseAck: ack },
    });
    return { version };
  });
}

// ───────────────────────── 仓库 ─────────────────────────

/** 已确认 → 备货中。返回的版本号印在拣货单上。 */
export async function startPicking(actor: Actor, orderId: number, expectedVersion: number) {
  assertCan(actor, "startPicking");
  return inTx(async (tx) => {
    const order = await loadOrder(tx, orderId, expectedVersion);
    assertTransition("startPicking", order.status);
    if (order.needsWarehouseAck) {
      // 上次备货拣出的货还没确认放回，先处理掉，避免一批货被算两次
      throw new DomainError("NEEDS_WAREHOUSE_ACK", "前回ピッキングした商品の棚戻しが倉庫責任者に未確認のため、出荷準備を開始できません。");
    }
    const version = await bump(tx, order, { status: "PICKING" });
    await logEvent(tx, {
      orderId, version, type: "PICKING_STARTED", fromStatus: order.status, toStatus: "PICKING", actor,
    });
    return { version };
  });
}

/** 仓库负责人确认备货中的变更（或确认取消订单的货已回架） */
export async function acknowledgeChange(actor: Actor, orderId: number, expectedVersion: number) {
  assertCan(actor, "ackChange");
  return inTx(async (tx) => {
    const order = await loadOrder(tx, orderId, expectedVersion);
    assertTransition("ackChange", order.status);
    if (!order.needsWarehouseAck) {
      throw new DomainError("INVALID_TRANSITION", "確認が必要な変更はありません。");
    }
    const version = await bump(tx, order, { needsWarehouseAck: false });
    await logEvent(tx, {
      orderId, version, type: "CHANGE_ACKED", fromStatus: order.status, toStatus: order.status, actor,
    });
    return { version };
  });
}

/**
 * 备货中 → 已发货。expectedVersion = 拣货单上印的版本号：
 * 订单在打印后被修改过，版本号就对不上，系统拒绝发货（防止按旧单发货）。
 */
export async function shipOrder(actor: Actor, orderId: number, pickListVersion: number) {
  assertCan(actor, "ship");
  return inTx(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { lines: true } });
    if (!order) throw new DomainError("NOT_FOUND", "注文が見つかりません。");
    if (order.version !== pickListVersion) {
      throw new DomainError(
        "STALE_VERSION",
        // 画面に最新の版番号を出さない：出すと紙を見ずに入力できてしまう
        `ピッキングリストが古い版（第${pickListVersion}版）です。注文が修正されています。リストを印刷し直し、新しいリストで商品を確認してください。`,
      );
    }
    assertTransition("ship", order.status as OrderStatus);
    if (order.needsWarehouseAck) {
      throw new DomainError("NEEDS_WAREHOUSE_ACK", "変更内容が倉庫責任者に未確認のため、出荷できません。");
    }
    await shipOut(tx, order.lines, orderId, actor);
    const version = await bump(tx, order, { status: "SHIPPED", shippedAt: new Date() });
    await logEvent(tx, {
      orderId, version, type: "SHIPPED", fromStatus: "PICKING", toStatus: "SHIPPED", actor,
    });
    return { version };
  });
}
