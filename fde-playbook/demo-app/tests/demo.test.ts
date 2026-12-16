import { describe, expect, it } from "vitest";
import { planSnapshot, SNAPSHOTS } from "@/lib/demo";

const at = (s: string) => planSnapshot(new Date(`${s}T09:00:00+09:00`));

describe("演示数据的日期对齐", () => {
  it("生成当周：不平移", () => {
    expect(at("2026-12-14")).toEqual({ file: "1-mon.db", shiftDays: 0 });
    expect(at("2026-12-18")).toEqual({ file: "5-fri.db", shiftDays: 0 });
  });
  it("周末用周一快照，对齐到下周一", () => {
    expect(at("2026-12-12")).toEqual({ file: "1-mon.db", shiftDays: 0 });
    expect(at("2026-12-20")).toEqual({ file: "1-mon.db", shiftDays: 7 });
  });
  it("任何一天：平移量都是整周，且快照星期与当天一致", () => {
    for (let d = 0; d < 400; d++) {
      const now = new Date(Date.parse("2026-12-14T00:30:00+09:00") + d * 86_400_000);
      const p = planSnapshot(now);
      expect(p.shiftDays % 7).toBe(0);
      const wd = new Date(now.getTime() + 9 * 3600_000).getUTCDay();
      expect(p.file).toBe(SNAPSHOTS[wd === 0 || wd === 6 ? 0 : wd - 1].file);
    }
  });
});
