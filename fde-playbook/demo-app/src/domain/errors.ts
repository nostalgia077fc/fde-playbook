export type ErrorCode =
  | "FORBIDDEN"
  | "INVALID_TRANSITION"
  | "VALIDATION"
  | "NOT_FOUND"
  | "INSUFFICIENT_STOCK" // 库存不足（附带缺货明细）
  | "STALE_VERSION" // 订单已被别人修改（版本号不一致）
  | "NEEDS_WAREHOUSE_ACK"; // 备货中的变更尚未被仓库负责人确认

export type Shortage = { productId: number; requested: number; available: number };

/** 业务规则错误：message 为日语，可直接显示给用户 */
export class DomainError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly shortages?: Shortage[],
  ) {
    super(message);
    this.name = "DomainError";
  }
}
