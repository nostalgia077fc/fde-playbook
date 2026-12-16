import type { Role } from "@/domain/types";

/** 登录后按角色进入各自的首页 */
export const HOME: Record<Role, string> = {
  SALES: "/orders",
  WAREHOUSE: "/warehouse",
  WAREHOUSE_LEAD: "/warehouse",
  INVENTORY: "/inventory",
  MANAGER: "/dashboard",
};
