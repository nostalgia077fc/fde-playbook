// Excel 初始化导入（12/10 决议 09、12/11 客户要求）。
//
// 客户要求：
//   - 商品编号重复 → 提示错误
//   - 库存为负 → 拒绝导入
//   - 必填为空 → 指出对应行
//   - 重复执行 → 不得造成库存翻倍
//   - 不需要专门的导入管理界面
//
// 做法：
//   1. 先完整检查整个文件，收集所有错误（带行号）。有任何错误 → 一条都不导入。
//   2. 商品、客户按编号「有则更新、无则新建」。
//   3. 库存不是「加上」文件里的数，而是「调整到」文件里的数：
//      新商品 → 入荷流水；已有商品 → 只记差额（棚卸调整）；差额为 0 → 什么都不做。
//      所以同一个文件执行两次，结果和执行一次完全相同。
//   4. 已经有订单（已开始运营）→ 拒绝初始化，之后的库存只能通过入荷・棚卸修正。

import ExcelJS from "exceljs";
import { DomainError } from "@/domain/errors";
import type { Actor } from "@/domain/types";
import { inTx } from "./db";
import { moveStock } from "./stock";

export const PRODUCT_SHEET = "商品";
export const CUSTOMER_SHEET = "顧客";

type Col = { key: string; header: string; required: boolean; kind: "text" | "int"; width: number };

export const PRODUCT_COLUMNS: Col[] = [
  { key: "code", header: "商品コード", required: true, kind: "text", width: 14 },
  { key: "name", header: "商品名", required: true, kind: "text", width: 24 },
  { key: "unit", header: "単位", required: true, kind: "text", width: 8 },
  { key: "packSpec", header: "入数", required: false, kind: "text", width: 14 },
  { key: "unitPrice", header: "単価（税抜・円）", required: true, kind: "int", width: 16 },
  { key: "safetyStock", header: "安全在庫", required: false, kind: "int", width: 10 },
  { key: "stock", header: "初期在庫（実地棚卸）", required: true, kind: "int", width: 20 },
];

export const CUSTOMER_COLUMNS: Col[] = [
  { key: "code", header: "顧客コード", required: true, kind: "text", width: 14 },
  { key: "name", header: "顧客名", required: true, kind: "text", width: 28 },
  { key: "address", header: "住所", required: true, kind: "text", width: 40 },
];

export type ProductRow = {
  row: number; code: string; name: string; unit: string; packSpec: string;
  unitPrice: number; safetyStock: number; stock: number;
};
export type CustomerRow = { row: number; code: string; name: string; address: string };
export type ImportError = { sheet: string; row: number | null; message: string };
export type ParsedImport = { products: ProductRow[]; customers: CustomerRow[]; errors: ImportError[] };

/** 单元格 → 字符串（兼容数字、公式结果、富文本） */
function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    if ("result" in v) return cellText(v.result as ExcelJS.CellValue);
    if ("richText" in v) return v.richText.map((t) => t.text).join("");
    if ("text" in v) return String(v.text);
    if (v instanceof Date) return v.toISOString();
    return "";
  }
  return String(v).trim();
}

function readSheet(
  wb: ExcelJS.Workbook,
  sheetName: string,
  cols: Col[],
  errors: ImportError[],
): { row: number; values: Record<string, string | number> }[] {
  const ws = wb.getWorksheet(sheetName);
  if (!ws) {
    errors.push({ sheet: sheetName, row: null, message: `シート「${sheetName}」がありません。テンプレートを使用してください。` });
    return [];
  }
  // 1 行目 = 見出し。列の順番が変わっても見出し名で探す
  const header = ws.getRow(1);
  const colIndex = new Map<string, number>();
  header.eachCell((cell, i) => colIndex.set(cellText(cell.value), i));
  for (const c of cols) {
    if (!colIndex.has(c.header)) errors.push({ sheet: sheetName, row: 1, message: `見出し「${c.header}」がありません。` });
  }
  if (errors.some((e) => e.sheet === sheetName)) return [];

  const out: { row: number; values: Record<string, string | number> }[] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const raw = Object.fromEntries(cols.map((c) => [c.key, cellText(row.getCell(colIndex.get(c.header)!).value)]));
    if (Object.values(raw).every((v) => v === "")) continue; // 空行は無視
    const values: Record<string, string | number> = {};
    for (const c of cols) {
      const v = raw[c.key];
      if (v === "") {
        if (c.required) errors.push({ sheet: sheetName, row: r, message: `${r}行目：「${c.header}」が空です。` });
        values[c.key] = c.kind === "int" ? 0 : "";
        continue;
      }
      if (c.kind === "int") {
        const n = Number(v.replace(/,/g, ""));
        if (!Number.isInteger(n)) {
          errors.push({ sheet: sheetName, row: r, message: `${r}行目：「${c.header}」は整数で入力してください（入力値：${v}）。` });
        } else if (n < 0) {
          errors.push({ sheet: sheetName, row: r, message: `${r}行目：「${c.header}」に負の数（${n}）は登録できません。` });
        }
        values[c.key] = n;
      } else {
        values[c.key] = v;
      }
    }
    out.push({ row: r, values });
  }
  return out;
}

function checkDuplicates(sheet: string, label: string, rows: { row: number; code: string }[], errors: ImportError[]) {
  const first = new Map<string, number>();
  for (const r of rows) {
    const prev = first.get(r.code);
    if (prev !== undefined) {
      errors.push({ sheet, row: r.row, message: `${r.row}行目：${label}「${r.code}」が${prev}行目と重複しています。` });
    } else first.set(r.code, r.row);
  }
}

/** 解析并检查整个文件。不碰数据库。 */
export async function parseImport(data: ArrayBuffer | Buffer): Promise<ParsedImport> {
  const wb = new ExcelJS.Workbook();
  const errors: ImportError[] = [];
  try {
    await wb.xlsx.load(data as ArrayBuffer);
  } catch {
    return { products: [], customers: [], errors: [{ sheet: "", row: null, message: "Excel ファイル（.xlsx）として読み込めませんでした。" }] };
  }
  const products = readSheet(wb, PRODUCT_SHEET, PRODUCT_COLUMNS, errors).map(({ row, values: v }) => ({
    row,
    code: String(v.code),
    name: String(v.name),
    unit: String(v.unit),
    packSpec: String(v.packSpec),
    unitPrice: Number(v.unitPrice),
    safetyStock: Number(v.safetyStock),
    stock: Number(v.stock),
  }));
  const customers = readSheet(wb, CUSTOMER_SHEET, CUSTOMER_COLUMNS, errors).map(({ row, values: v }) => ({
    row,
    code: String(v.code),
    name: String(v.name),
    address: String(v.address),
  }));
  checkDuplicates(PRODUCT_SHEET, "商品コード", products, errors);
  checkDuplicates(CUSTOMER_SHEET, "顧客コード", customers, errors);
  if (products.length === 0 && !errors.some((e) => e.sheet === PRODUCT_SHEET)) {
    errors.push({ sheet: PRODUCT_SHEET, row: null, message: "商品が1件もありません。" });
  }
  errors.sort((a, b) => a.sheet.localeCompare(b.sheet) || (a.row ?? 0) - (b.row ?? 0));
  return { products, customers, errors };
}

export type ImportSummary = {
  productsCreated: number;
  productsUpdated: number;
  customersCreated: number;
  customersUpdated: number;
  stockChanges: { code: string; name: string; before: number; after: number }[];
  notInFile: string[]; // DB にあるがファイルにない商品（変更しない）
};

/** 写入数据库。全部在一个事务里：中途出错则整体回滚。 */
export async function applyImport(actor: Actor, parsed: ParsedImport): Promise<ImportSummary> {
  if (actor.role !== "INVENTORY") throw new DomainError("FORBIDDEN", "初期化は「仕入・在庫管理」の担当者が実行してください。");
  if (parsed.errors.length > 0) throw new DomainError("VALIDATION", "ファイルにエラーがあるため、取り込みを中止しました。");

  return inTx(async (tx) => {
    if ((await tx.order.count()) > 0) {
      throw new DomainError(
        "INVALID_TRANSITION",
        "受注がすでに登録されているため、初期化できません。運用開始後の在庫は「入荷登録」「棚卸調整」で修正してください。",
      );
    }
    const s: ImportSummary = { productsCreated: 0, productsUpdated: 0, customersCreated: 0, customersUpdated: 0, stockChanges: [], notInFile: [] };

    for (const r of parsed.products) {
      const data = { name: r.name, unit: r.unit, packSpec: r.packSpec, unitPrice: r.unitPrice, safetyStock: r.safetyStock };
      const existing = await tx.product.findUnique({ where: { code: r.code } });
      if (!existing) {
        const p = await tx.product.create({ data: { code: r.code, ...data } });
        s.productsCreated++;
        if (r.stock > 0) {
          await moveStock(tx, { productId: p.id, type: "RECEIVE", quantity: r.stock, reason: "初期在庫（Excel 初期化・実地棚卸）" }, actor);
        }
        s.stockChanges.push({ code: r.code, name: r.name, before: 0, after: r.stock });
      } else {
        await tx.product.update({ where: { id: existing.id }, data });
        s.productsUpdated++;
        const diff = r.stock - existing.onHand;
        if (diff !== 0) {
          await moveStock(tx, { productId: existing.id, type: "ADJUST", quantity: diff, reason: "初期在庫（Excel 再初期化）" }, actor);
          s.stockChanges.push({ code: r.code, name: r.name, before: existing.onHand, after: r.stock });
        }
      }
    }

    for (const r of parsed.customers) {
      const existing = await tx.customer.findUnique({ where: { code: r.code } });
      if (existing) {
        await tx.customer.update({ where: { id: existing.id }, data: { name: r.name, address: r.address } });
        s.customersUpdated++;
      } else {
        await tx.customer.create({ data: { code: r.code, name: r.name, address: r.address } });
        s.customersCreated++;
      }
    }

    const codes = new Set(parsed.products.map((p) => p.code));
    s.notInFile = (await tx.product.findMany({ orderBy: { code: "asc" } })).filter((p) => !codes.has(p.code)).map((p) => p.code);
    return s;
  });
}

/** 模板：见出し + 说明シート。rows を渡すとサンプルデータ入りになる */
export async function buildWorkbook(rows?: {
  products: Omit<ProductRow, "row">[];
  customers: Omit<CustomerRow, "row">[];
}): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  const help = wb.addWorksheet("説明");
  help.columns = [{ width: 100 }];
  [
    "東和商事 受注・在庫管理システム 初期データ取込テンプレート",
    "",
    "1. 「商品」「顧客」シートの2行目から入力してください。1行目（見出し）は変更しないでください。",
    "2. 見出しが黄色の項目は必須です（商品：商品コード・商品名・単位・単価・初期在庫　顧客：顧客コード・顧客名・住所）。",
    "3. 数量・単価は0以上の整数で入力してください。単価は税抜（円）です。",
    "4. 初期在庫は実地棚卸で確認した数量を入力してください。",
    "5. エラーが1件でもあると、何も取り込まれません。表示された行を直して再実行してください。",
    "6. 同じファイルを再実行しても在庫は二重になりません（ファイルの数量に合わせます）。",
    "7. 受注を登録した後（運用開始後）は初期化できません。",
  ].forEach((t, i) => {
    help.getCell(i + 1, 1).value = t;
  });
  help.getRow(1).font = { bold: true, size: 13 };

  const add = (name: string, cols: Col[], data: Record<string, unknown>[]) => {
    const ws = wb.addWorksheet(name);
    ws.columns = cols.map((c) => ({ key: c.key, width: c.width }));
    ws.getRow(1).values = cols.map((c) => c.header);
    ws.getRow(1).font = { bold: true };
    cols.forEach((c, i) => {
      const cell = ws.getCell(1, i + 1);
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: c.required ? "FFFDE68A" : "FFE5E7EB" } };
      cell.note = c.required ? "必須" : "任意";
    });
    for (const d of data) ws.addRow(cols.map((c) => d[c.key] ?? ""));
    ws.views = [{ state: "frozen", ySplit: 1 }];
  };
  add(PRODUCT_SHEET, PRODUCT_COLUMNS, rows?.products ?? []);
  add(CUSTOMER_SHEET, CUSTOMER_COLUMNS, rows?.customers ?? []);
  return wb;
}
