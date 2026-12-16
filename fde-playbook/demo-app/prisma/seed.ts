// 演示环境初始化：12/11 09:00 的状态（纪要第 5 节）。
// 用法：npm run db:seed              （空数据库：建账号、顾客、商品、初始库存）
//       npm run db:seed -- --reset   （已有订单时也清空重建。只限演示环境，执行前自动备份；
//                                      生产环境 NODE_ENV=production 一律拒绝）
// 账号密码取自 .env 的 SEED_PASSWORD。

import { db } from "../src/server/db";
import { backupDb, decideSeed } from "../src/server/maintenance";
import { resetDb, seedBase, SEED_USERS } from "../src/server/seed-data";

async function main() {
  const password = process.env.SEED_PASSWORD;
  if (!password) throw new Error(".env に SEED_PASSWORD を設定してください");

  const decision = decideSeed({
    orders: await db.order.count(),
    reset: process.argv.includes("--reset"),
    env: process.env.NODE_ENV,
  });

  if (decision.action === "refuse") {
    console.error(decision.reason);
    if (process.env.NODE_ENV !== "production") {
      console.error("デモ環境で本当に作り直す場合だけ：npm run db:seed -- --reset（実行前に自動でバックアップします）");
    }
    process.exitCode = 1;
    return;
  }

  if (decision.action === "reset") {
    const file = await backupDb("before-reset");
    console.log(`初期化前のバックアップを作成しました：${file}`);
  }

  await resetDb();
  await seedBase({ password });
  console.log("初期データを作成しました。ログインID:", SEED_USERS.map((u) => `${u.loginId}(${u.name})`).join(", "));
}

main().finally(() => db.$disconnect());
