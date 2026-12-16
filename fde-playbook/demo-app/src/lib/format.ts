// 日期与金额的显示。业务日期一律按日本时间（JST, UTC+9）处理，与服务器所在时区无关。

const JST = 9 * 60 * 60 * 1000;
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];

/** "2026-12-11" → 当天 JST 00:00 的 Date */
export function parseDateJst(s: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error("bad date");
  return new Date(`${s}T00:00:00+09:00`);
}

/** Date → "2026-12-11"（JST） */
export function toDateInput(d: Date): string {
  return new Date(d.getTime() + JST).toISOString().slice(0, 10);
}

/** 今天 JST 00:00 */
export function todayJst(now = new Date()): Date {
  return parseDateJst(toDateInput(now));
}

export function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 86_400_000);
}

/** "12/11(木)" */
export function fmtDate(d: Date): string {
  const j = new Date(d.getTime() + JST);
  return `${j.getUTCMonth() + 1}/${j.getUTCDate()}(${WEEK[j.getUTCDay()]})`;
}

/** "12/11 09:05" */
export function fmtDateTime(d: Date): string {
  const j = new Date(d.getTime() + JST);
  const hh = String(j.getUTCHours()).padStart(2, "0");
  const mm = String(j.getUTCMinutes()).padStart(2, "0");
  return `${j.getUTCMonth() + 1}/${j.getUTCDate()} ${hh}:${mm}`;
}

export const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;

export const orderNo = (id: number) => `J-${String(id).padStart(5, "0")}`;

/** 交货日已过且未发货/取消 */
export function isOverdue(o: { desiredDate: Date; status: string }, today = todayJst()): boolean {
  return o.desiredDate < today && o.status !== "SHIPPED" && o.status !== "CANCELLED";
}
