// 不用 Docker 时的一次性准备：生成 .env（随机密钥）→ 载入演示数据库。之后执行 npm run dev。
//   npm run demo:setup             已有 .env 或数据库时保留
//   npm run demo:setup -- --reset  删除演示数据库，重新载入

import { execSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, rmSync, writeFileSync } from "node:fs";

const DATABASE_URL = "file:./demo.db?connection_limit=1";

if (!existsSync(".env")) {
  writeFileSync(
    ".env",
    `DATABASE_URL="${DATABASE_URL}"\nSESSION_SECRET="${randomBytes(32).toString("hex")}"\nDEMO_MODE="1"\nSEED_PASSWORD="towa-demo"\n`,
  );
  console.log("[demo] .env を作成しました");
}
if (process.argv.includes("--reset")) {
  for (const f of ["prisma/demo.db", "prisma/demo.db-journal"]) rmSync(f, { force: true });
}
const env = { ...process.env, DATABASE_URL };
execSync("npx prisma generate", { stdio: "inherit", env });
execSync("npx tsx scripts/demo-init.ts", { stdio: "inherit", env });
execSync("npx prisma db push --skip-generate", { stdio: "inherit", env });
console.log("[demo] 準備完了。npm run dev を実行し、http://localhost:3000 を開いてください");
