// 首次启动时载入演示数据库：选快照 → 整周平移日期 → 放到 DATABASE_URL 指向的位置。
// 目标文件已存在时什么都不做，所以重启不会覆盖你操作过的数据。
//
//   npx tsx scripts/demo-init.ts [--date 2027-03-03]   （--date 仅用于测试）

import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { planSnapshot } from "../src/lib/demo";
import { parseDateJst } from "../src/lib/format";

async function main() {
  const m = (process.env.DATABASE_URL ?? "").match(/^file:([^?]+)/);
  if (!m) throw new Error("DATABASE_URL が SQLite のファイルを指していません");
  const target = path.resolve("prisma", m[1]); // Prisma と同じく prisma/ を基準にする
  if (existsSync(target)) {
    console.log(`[demo] 既存のデータベースを使います：${target}`);
    return;
  }

  const i = process.argv.indexOf("--date");
  const { file, shiftDays } = planSnapshot(i >= 0 ? parseDateJst(process.argv[i + 1]) : new Date());
  mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.loading`; // 途中で失敗しても、中途半端なファイルを本番の名前で残さない
  rmSync(tmp, { force: true });
  copyFileSync(path.resolve("demo-data/db", file), tmp);

  const db = new PrismaClient({ datasourceUrl: `file:${tmp}?connection_limit=1` });
  const ms = shiftDays * 86_400_000;
  try {
    await db.$transaction([
      db.$executeRaw`UPDATE "Order" SET "desiredDate" = "desiredDate" + ${ms}, "createdAt" = "createdAt" + ${ms},
        "updatedAt" = "updatedAt" + ${ms}, "shippedAt" = "shippedAt" + ${ms}`,
      db.$executeRaw`UPDATE "OrderEvent" SET "createdAt" = "createdAt" + ${ms}`,
      db.$executeRaw`UPDATE "StockMovement" SET "createdAt" = "createdAt" + ${ms}`,
    ]);
  } finally {
    await db.$disconnect();
  }
  renameSync(tmp, target);
  console.log(`[demo] デモデータを読み込みました：${file}（日付を ${shiftDays} 日ずらしました）`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
