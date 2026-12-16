// 12/13 客户审查发现的安全项：R03（正式环境误清库）、R04（登录次数限制）。

import { describe, expect, it } from "vitest";
import { ACCOUNT_LIMIT, IP_LIMIT, LOCK_MS, LoginThrottle, WINDOW_MS } from "@/server/login-throttle";
import { decideSeed } from "@/server/maintenance";

describe("R03 初始化（seed）的安全判断", () => {
  it("空数据库：任何环境都允许初始化", () => {
    expect(decideSeed({ orders: 0, reset: false, env: "production" })).toEqual({ action: "seed" });
    expect(decideSeed({ orders: 0, reset: true, env: "development" })).toEqual({ action: "seed" });
  });

  it("已有订单、未加 --reset：拒绝", () => {
    expect(decideSeed({ orders: 3, reset: false, env: "development" }).action).toBe("refuse");
  });

  it("已有订单、生产环境：即使加 --reset 也拒绝", () => {
    const d = decideSeed({ orders: 3, reset: true, env: "production" });
    expect(d.action).toBe("refuse");
    if (d.action === "refuse") expect(d.reason).toContain("本番環境");
  });

  it("已有订单、演示环境、加 --reset：允许（调用方先备份）", () => {
    expect(decideSeed({ orders: 3, reset: true, env: "development" })).toEqual({ action: "reset" });
    expect(decideSeed({ orders: 3, reset: true, env: undefined })).toEqual({ action: "reset" });
  });
});

describe("R04 登录失败次数限制", () => {
  const clock = () => {
    let t = 1_000_000;
    return { now: () => t, advance: (ms: number) => (t += ms) };
  };

  it(`同一 ID 连续失败 ${ACCOUNT_LIMIT} 次后锁定，${LOCK_MS / 60_000} 分钟后解除`, () => {
    const c = clock();
    const th = new LoginThrottle(c.now);
    for (let i = 0; i < ACCOUNT_LIMIT - 1; i++) th.recordFailure("souko", "1.1.1.1");
    expect(th.lockedFor("souko", "1.1.1.1")).toBe(0);
    th.recordFailure("souko", "1.1.1.1");
    expect(th.lockedFor("souko", "1.1.1.1")).toBe(LOCK_MS);
    // 换 IP 也不行：锁的是账号
    expect(th.lockedFor("souko", "2.2.2.2")).toBeGreaterThan(0);
    // 其他账号不受影响
    expect(th.lockedFor("sato", "2.2.2.2")).toBe(0);
    c.advance(LOCK_MS);
    expect(th.lockedFor("souko", "1.1.1.1")).toBe(0);
  });

  it("登录成功清除该 ID 的失败计数", () => {
    const th = new LoginThrottle(clock().now);
    for (let i = 0; i < ACCOUNT_LIMIT - 1; i++) th.recordFailure("sato", "1.1.1.1");
    th.recordSuccess("sato");
    th.recordFailure("sato", "1.1.1.1");
    expect(th.lockedFor("sato", "1.1.1.1")).toBe(0);
  });

  it("失败分散在窗口之外时不累计", () => {
    const c = clock();
    const th = new LoginThrottle(c.now);
    for (let i = 0; i < ACCOUNT_LIMIT - 1; i++) th.recordFailure("sato", "1.1.1.1");
    c.advance(WINDOW_MS + 1);
    th.recordFailure("sato", "1.1.1.1");
    expect(th.lockedFor("sato", "1.1.1.1")).toBe(0);
  });

  it(`同一 IP 换着 ID 试，累计 ${IP_LIMIT} 次后该 IP 被锁`, () => {
    const th = new LoginThrottle(clock().now);
    for (let i = 0; i < IP_LIMIT; i++) th.recordFailure(`guess${i}`, "9.9.9.9");
    expect(th.lockedFor("sato", "9.9.9.9")).toBeGreaterThan(0); // 该 IP 连正确账号也暂时不能试
    expect(th.lockedFor("sato", "1.1.1.1")).toBe(0); // 其他来源不受影响
  });

  it("不存在的 ID 也同样锁定（不能借此判断账号是否存在）", () => {
    const th = new LoginThrottle(clock().now);
    for (let i = 0; i < ACCOUNT_LIMIT; i++) th.recordFailure("nobody", "1.1.1.1");
    expect(th.lockedFor("nobody", "3.3.3.3")).toBe(LOCK_MS);
  });
});
