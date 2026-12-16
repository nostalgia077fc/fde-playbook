import { execSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

// 每次跑测试前：删掉测试专用的 SQLite 文件，再按 schema 建一个空库。
// 只动 prisma/test.db，不会碰开发用的 dev.db。
export default function setup() {
  const file = path.resolve(__dirname, "../prisma/test.db");
  rmSync(file, { force: true });
  rmSync(`${file}-journal`, { force: true });
  execSync("npx prisma db push --skip-generate", {
    env: { ...process.env, DATABASE_URL: "file:./test.db" },
    stdio: "pipe",
  });
}
