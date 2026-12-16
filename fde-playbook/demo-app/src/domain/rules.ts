// 订单状态机：纯函数，不碰数据库，方便单独测试和阅读。
// 每条规则后面的注释对应 ../chapters/02-定规则.md 中的决定。

import { DomainError } from "./errors";
import { ORDER_STATUS_LABEL, type Actor, type OrderStatus, type Role } from "./types";

export type OrderAction =
  | "create"
  | "confirm" // 待确认/等待补货 → 已确认（库存不足则 待确认 → 等待补货）
  | "toBackorder" // 已确认/备货中 → 等待补货（手动，释放占用）
  | "modify" // 修改明细
  | "cancel"
  | "startPicking" // 已确认 → 备货中
  | "ackChange" // 仓库负责人确认备货中的变更
  | "ship"; // 备货中 → 已发货

export const ACTION_LABEL: Record<OrderAction, string> = {
  create: "受注登録",
  confirm: "受注確定",
  toBackorder: "入荷待ちへ戻す",
  modify: "受注修正",
  cancel: "キャンセル",
  startPicking: "出荷準備開始",
  ackChange: "変更確認",
  ship: "出荷",
};

/** 哪些角色可以执行哪个操作（12/10 会议纪要第 3 节：管理者只看经营情况与操作履历） */
const ACTION_ROLES: Record<OrderAction, readonly Role[]> = {
  create: ["SALES"],
  confirm: ["SALES"],
  toBackorder: ["SALES"], // 12/9 决定：仅销售可操作
  modify: ["SALES"],
  cancel: ["SALES"],
  startPicking: ["WAREHOUSE", "WAREHOUSE_LEAD"],
  ackChange: ["WAREHOUSE_LEAD"],
  ship: ["WAREHOUSE", "WAREHOUSE_LEAD"],
};

/** 每个操作允许的起始状态（来自访谈纪要第 4 节的状态 × 操作表） */
const ACTION_FROM: Record<Exclude<OrderAction, "create">, readonly OrderStatus[]> = {
  confirm: ["PENDING", "BACKORDER"],
  toBackorder: ["CONFIRMED", "PICKING"], // 12/11：备货中因客户延期转回，需仓库把已拣货物放回货架
  modify: ["PENDING", "BACKORDER", "CONFIRMED", "PICKING"], // 已发货、已取消不可改
  cancel: ["PENDING", "BACKORDER", "CONFIRMED", "PICKING"],
  startPicking: ["CONFIRMED"],
  // 备货中被改 / 备货中被取消或转回入荷待ち（需确认已回架）。转回后可能已被重新确认，所以也含 CONFIRMED
  ackChange: ["PICKING", "CANCELLED", "BACKORDER", "CONFIRMED"],
  ship: ["PICKING"],
};

export function canDo(role: Role, action: OrderAction): boolean {
  return ACTION_ROLES[action].includes(role);
}

export function canTransition(action: Exclude<OrderAction, "create">, status: OrderStatus): boolean {
  return ACTION_FROM[action].includes(status);
}

export function assertCan(actor: Actor, action: OrderAction): void {
  if (!ACTION_ROLES[action].includes(actor.role)) {
    throw new DomainError("FORBIDDEN", `「${ACTION_LABEL[action]}」を行う権限がありません。`);
  }
}

export function assertTransition(action: Exclude<OrderAction, "create">, status: OrderStatus): void {
  if (!ACTION_FROM[action].includes(status)) {
    throw new DomainError(
      "INVALID_TRANSITION",
      `現在のステータス（${ORDER_STATUS_LABEL[status]}）では「${ACTION_LABEL[action]}」はできません。`,
    );
  }
}

/** 该状态下订单是否占用库存 */
export function reserves(status: OrderStatus): boolean {
  return status === "CONFIRMED" || status === "PICKING";
}

/** 备货中的修改/取消/转回入荷待ち需要仓库负责人确认（访谈纪要第 4 节、12/11 决定） */
export function requiresWarehouseAck(status: OrderStatus): boolean {
  return status === "PICKING";
}

/**
 * 计算明细修改前后，每个商品占用数量的差额。
 * 正数 = 需要追加占用，负数 = 需要释放。
 */
export function lineDelta(
  before: { productId: number; quantity: number }[],
  after: { productId: number; quantity: number }[],
): Map<number, number> {
  const delta = new Map<number, number>();
  for (const l of before) delta.set(l.productId, (delta.get(l.productId) ?? 0) - l.quantity);
  for (const l of after) delta.set(l.productId, (delta.get(l.productId) ?? 0) + l.quantity);
  for (const [k, v] of delta) if (v === 0) delta.delete(k);
  return delta;
}

export function validateLines(lines: { productId: number; quantity: number; unitPrice?: number }[]): void {
  if (lines.length === 0) throw new DomainError("VALIDATION", "明細を1行以上入力してください。");
  const seen = new Set<number>();
  for (const l of lines) {
    if (!Number.isInteger(l.quantity) || l.quantity <= 0) {
      throw new DomainError("VALIDATION", "数量は1以上の整数で入力してください。");
    }
    if (l.unitPrice !== undefined && (!Number.isInteger(l.unitPrice) || l.unitPrice < 0)) {
      throw new DomainError("VALIDATION", "単価は0以上の整数（円・税抜）で入力してください。");
    }
    if (seen.has(l.productId)) {
      throw new DomainError("VALIDATION", "同じ商品が複数行にあります。1行にまとめてください。");
    }
    seen.add(l.productId);
  }
}
