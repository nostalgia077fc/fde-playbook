// 生成 Excel 模板（空）和演示用样例（12/10 纪要第 5 节的初始数据）
//   npm run import:template

import { buildWorkbook } from "../src/server/import";
import { SEED_CUSTOMERS, SEED_PRODUCTS } from "../src/server/seed-data";

async function main() {
  await (await buildWorkbook()).xlsx.writeFile("templates/初期データ_テンプレート.xlsx");
  const sample = await buildWorkbook({
    products: SEED_PRODUCTS.map(([code, name, unit, packSpec, unitPrice, safetyStock, stock]) => ({
      code, name, unit, packSpec, unitPrice, safetyStock, stock,
    })),
    customers: SEED_CUSTOMERS.map(({ code, name, address }) => ({ code, name, address })),
  });
  await sample.xlsx.writeFile("templates/初期データ_サンプル.xlsx");
  console.log("templates/ に作成しました：初期データ_テンプレート.xlsx、初期データ_サンプル.xlsx");
}

main();
