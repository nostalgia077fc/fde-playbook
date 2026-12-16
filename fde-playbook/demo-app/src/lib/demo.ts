// 演示包专用：公开演示账号，以及「把历史数据对齐到今天」的日期计算。
// 这里的密码是公开的，只用于虚构数据；compose.yaml 因此只监听 127.0.0.1。不要用于真实业务。

import { parseDateJst, toDateInput, todayJst } from "./format";

export const DEMO_PASSWORD = "towa-demo";

export const DEMO_ACCOUNTS = [
  { loginId: "tanaka", name: "田中", role: "営業" },
  { loginId: "yamamoto", name: "山本", role: "営業" },
  { loginId: "souko", name: "倉庫スタッフ", role: "倉庫" },
  { loginId: "sato", name: "佐藤", role: "倉庫責任者" },
  { loginId: "suzuki", name: "鈴木", role: "仕入・在庫管理" },
  { loginId: "nakamura", name: "中村", role: "管理者" },
] as const;

export const isDemoMode = () => process.env.DEMO_MODE === "1";

/** 快照对应的「今天」：2026-12-14（月）〜 12-18（金），每个都模拟到前一个营业日下班为止 */
export const SNAPSHOTS = [
  { file: "1-mon.db", today: "2026-12-14" },
  { file: "2-tue.db", today: "2026-12-15" },
  { file: "3-wed.db", today: "2026-12-16" },
  { file: "4-thu.db", today: "2026-12-17" },
  { file: "5-fri.db", today: "2026-12-18" },
] as const;

/**
 * 按今天是星期几选快照，再整周平移：星期不变，所以不会出现周末的订单。
 * 周六、周日用周一的快照，对齐到下一个周一（最后一个营业日正好是刚过去的周五）。
 */
export function planSnapshot(now = new Date()): { file: string; shiftDays: number } {
  const today = todayJst(now);
  const weekday = new Date(`${toDateInput(today)}T00:00:00Z`).getUTCDay(); // 0 = 日
  const toMonday = weekday === 6 ? 2 : weekday === 0 ? 1 : 0;
  const snap = SNAPSHOTS[toMonday ? 0 : weekday - 1];
  const diff = (today.getTime() - parseDateJst(snap.today).getTime()) / 86_400_000;
  return { file: snap.file, shiftDays: Math.round(diff) + toMonday };
}
