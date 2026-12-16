// 领域常量与日语显示名。数据库里存英文代码，界面显示日语。

export const ORDER_STATUSES = [
  "PENDING",
  "BACKORDER",
  "CONFIRMED",
  "PICKING",
  "SHIPPED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  PENDING: "確認待ち",
  BACKORDER: "入荷待ち",
  CONFIRMED: "確定済み",
  PICKING: "出荷準備中",
  SHIPPED: "出荷済み",
  CANCELLED: "キャンセル",
};

/** 占用库存的状态：已承诺 = 这些状态下的明细数量之和 */
export const RESERVING_STATUSES: readonly OrderStatus[] = ["CONFIRMED", "PICKING"];

export const ROLES = ["SALES", "WAREHOUSE", "WAREHOUSE_LEAD", "INVENTORY", "MANAGER"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  SALES: "営業",
  WAREHOUSE: "倉庫",
  WAREHOUSE_LEAD: "倉庫責任者",
  INVENTORY: "仕入・在庫管理",
  MANAGER: "管理者",
};

export const MOVEMENT_TYPES = ["RECEIVE", "SHIP", "DAMAGE", "ADJUST"] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

export const MOVEMENT_LABEL: Record<MovementType, string> = {
  RECEIVE: "入荷",
  SHIP: "出荷",
  DAMAGE: "破損",
  ADJUST: "棚卸調整",
};

export type Actor = { id: number; role: Role };

export type LineInput = { productId: number; quantity: number; unitPrice?: number };
