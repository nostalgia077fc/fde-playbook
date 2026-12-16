// 登录失败次数限制（R04，12/13 客户审查：公开登录缺少次数限制）。
//
// 一期按客户决议为单实例运行，所以计数放在进程内存里即可，不引入外部存储。
// 代价：服务重启后计数清零（已写入已知限制）。将来多实例时需要换成共享存储。
//
// 规则：
//   - 同一登录 ID：窗口内连续失败 ACCOUNT_LIMIT 次 → 锁定 LOCK_MS
//   - 同一来源 IP：窗口内失败 IP_LIMIT 次 → 锁定 LOCK_MS（防止换着 ID 逐个试）
//   - 锁定期间不校验密码，直接拒绝；登录成功时清除该 ID 的计数
//   - 不存在的 ID 同样计数和锁定，避免通过"是否被锁"判断账号是否存在

export const ACCOUNT_LIMIT = 5;
export const IP_LIMIT = 20;
export const WINDOW_MS = 15 * 60_000;
export const LOCK_MS = 15 * 60_000;
const MAX_KEYS = 10_000; // 防止大量随机 ID 撑爆内存

type Entry = { failures: number; first: number; lockedUntil: number };

export class LoginThrottle {
  private entries = new Map<string, Entry>();
  constructor(private now: () => number = Date.now) {}

  private get(key: string): Entry | undefined {
    const e = this.entries.get(key);
    if (!e) return undefined;
    const t = this.now();
    if (e.lockedUntil <= t && t - e.first > WINDOW_MS) {
      this.entries.delete(key); // 窗口已过且未锁定：重新计数
      return undefined;
    }
    return e;
  }

  /** 锁定中则返回剩余毫秒，否则 0 */
  lockedFor(loginId: string, ip: string): number {
    const t = this.now();
    const rest = [this.get(`id:${loginId}`), this.get(`ip:${ip}`)].map((e) => (e ? e.lockedUntil - t : 0));
    return Math.max(0, ...rest);
  }

  recordFailure(loginId: string, ip: string) {
    this.bump(`id:${loginId}`, ACCOUNT_LIMIT);
    this.bump(`ip:${ip}`, IP_LIMIT);
  }

  recordSuccess(loginId: string) {
    this.entries.delete(`id:${loginId}`);
  }

  private bump(key: string, limit: number) {
    const t = this.now();
    if (this.entries.size >= MAX_KEYS) this.prune();
    const e = this.get(key) ?? { failures: 0, first: t, lockedUntil: 0 };
    e.failures += 1;
    if (e.failures >= limit) {
      e.lockedUntil = t + LOCK_MS;
      e.failures = 0; // 解锁后重新计数
      e.first = t;
    }
    this.entries.set(key, e);
  }

  private prune() {
    for (const key of [...this.entries.keys()]) this.get(key);
    if (this.entries.size >= MAX_KEYS) this.entries.clear(); // 仍然过多（异常流量）：宁可清空也不无限增长
  }
}

/** 进程内唯一实例（Next.js 开发模式热更新时挂在 globalThis 上，避免被重置） */
const g = globalThis as unknown as { __loginThrottle?: LoginThrottle };
export const loginThrottle = (g.__loginThrottle ??= new LoginThrottle());
