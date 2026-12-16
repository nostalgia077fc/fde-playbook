// 运维操作的共用部分：在线备份、初始化（seed）前的安全判断。
// R03（12/13 客户审查）：防止正式环境误执行 --reset 清空数据库。

import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { db } from "./db";

const stamp = () => {
  const d = new Date(Date.now() + 9 * 3600_000).toISOString(); // JST
  return d.slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
};

export { stamp as backupStamp };

/** 在线备份：VACUUM INTO 由数据库自己写出一致的副本，系统运行中执行也安全。返回备份文件路径。 */
export async function backupDb(label = ""): Promise<string> {
  const dir = path.resolve(process.env.BACKUP_DIR ?? "backups"); // 容器内为 /data/backups（持久卷）
  mkdirSync(dir, { recursive: true });
  const name = `towa-${stamp()}${label ? `-${label}` : ""}`;
  // 同一分钟内重复备份时加序号：VACUUM INTO 遇到已存在的文件会报错。
  // 取「已有最大序号 + 1」而不是第一个空位：旧文件被清理后重用小序号，会让新备份被当成最旧的删掉。
  const used = readdirSync(dir).map((f) =>
    f === `${name}.db` ? 1 : f.startsWith(`${name}-`) ? Number(f.slice(name.length + 1, -3)) || 0 : 0,
  );
  const n = Math.max(0, ...used) + 1;
  const out = path.join(dir, n === 1 ? `${name}.db` : `${name}-${n}.db`);
  await db.$executeRawUnsafe(`VACUUM INTO '${out.replace(/'/g, "''")}'`);
  return out;
}

/**
 * 从文件名中挑出定期备份，按生成顺序（旧 → 新）排列。
 * 带标签的备份（初始化前等）不算在内。不能直接按文件名排序：同一分钟的 "…-1633-2.db" 会排到 "…-1633.db" 前面。
 */
export function regularBackups(files: string[]): string[] {
  return files
    .map((f) => ({ f, m: f.match(/^towa-(\d{8}-\d{4})(?:-(\d+))?\.db$/) }))
    .filter((x) => x.m !== null)
    .sort((a, b) => a.m![1].localeCompare(b.m![1]) || Number(a.m![2] ?? 1) - Number(b.m![2] ?? 1))
    .map((x) => x.f);
}

export type SeedDecision =
  | { action: "seed" } // 空数据库：直接初始化
  | { action: "reset" } // 演示环境 + --reset：先备份再清空重建
  | { action: "refuse"; reason: string };

/**
 * 是否允许初始化。
 * - 没有订单：允许（首次部署、空库）
 * - 有订单、未加 --reset：拒绝
 * - 有订单、加了 --reset、生产环境（NODE_ENV=production）：拒绝。正式环境不提供"一条命令清库"的路径
 * - 有订单、加了 --reset、非生产环境：允许，但调用方必须先备份
 */
export function decideSeed(input: { orders: number; reset: boolean; env: string | undefined }): SeedDecision {
  if (input.orders === 0) return { action: "seed" };
  if (!input.reset) {
    return {
      action: "refuse",
      reason: `注文が ${input.orders} 件登録されています。初期化すると全データが消えるため中止しました。`,
    };
  }
  if (input.env === "production") {
    return {
      action: "refuse",
      reason:
        `本番環境（NODE_ENV=production）では、注文が登録されたデータベースを初期化できません（注文 ${input.orders} 件）。` +
        "どうしても作り直す場合は、バックアップを取ったうえでデータボリュームを入れ替えてください。",
    };
  }
  return { action: "reset" };
}
