// Excel 初始化（决议 09）。不需要导入画面，由库存担当在交付时执行一次。
//
//   npm run db:import -- <file.xlsx>              先检查，没有错误才写入
//   npm run db:import -- <file.xlsx> --check      只检查，不写入
//   npm run db:import -- <file.xlsx> --by suzuki  指定执行人（默认：第一个「仕入・在庫管理」账号）

import { readFileSync } from "node:fs";
import type { Role } from "../src/domain/types";
import { DomainError } from "../src/domain/errors";
import { db } from "../src/server/db";
import { applyImport, parseImport } from "../src/server/import";

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--by");
  if (!file) throw new Error("使い方：npm run db:import -- <ファイル.xlsx> [--check] [--by ログインID]");
  const byIdx = args.indexOf("--by");
  const by = byIdx >= 0 ? args[byIdx + 1] : undefined;

  const parsed = await parseImport(readFileSync(file));
  console.log(`読み込み：商品 ${parsed.products.length} 件、顧客 ${parsed.customers.length} 件`);
  if (parsed.errors.length > 0) {
    console.log(`\nエラー ${parsed.errors.length} 件。何も取り込んでいません。\n`);
    for (const e of parsed.errors) console.log(`  [${e.sheet || "ファイル"}] ${e.message}`);
    process.exitCode = 1;
    return;
  }
  if (args.includes("--check")) {
    console.log("チェックのみ：エラーはありません。");
    return;
  }

  const user = await db.user.findFirst({
    where: by ? { loginId: by } : { role: "INVENTORY", active: true },
    orderBy: { id: "asc" },
  });
  if (!user) throw new Error("実行者のアカウントが見つかりません（「仕入・在庫管理」のアカウントが必要です）。");

  try {
    const s = await applyImport({ id: user.id, role: user.role as Role }, parsed);
    console.log(`\n取り込み完了（実行者：${user.name}）`);
    console.log(`  商品：新規 ${s.productsCreated} 件、更新 ${s.productsUpdated} 件`);
    console.log(`  顧客：新規 ${s.customersCreated} 件、更新 ${s.customersUpdated} 件`);
    if (s.stockChanges.length === 0) console.log("  在庫：変更なし（ファイルの数量と同じ）");
    for (const c of s.stockChanges) console.log(`  在庫：${c.code} ${c.name} ${c.before} → ${c.after}`);
    if (s.notInFile.length) console.log(`  ※ ファイルにない商品（変更していません）：${s.notInFile.join(", ")}`);
  } catch (e) {
    if (e instanceof DomainError) {
      console.log(`\n${e.message}`);
      process.exitCode = 1;
      return;
    }
    throw e;
  }
}

main().finally(() => db.$disconnect());
