// Excel 初始化：12/11 纪要第 3 节「Excel 初始化异常」的客户期望逐条验证。

import { beforeEach, describe, expect, it } from "vitest";
import type { Actor } from "@/domain/types";
import { db } from "@/server/db";
import { applyImport, buildWorkbook, CUSTOMER_SHEET, parseImport, PRODUCT_SHEET } from "@/server/import";
import { createOrder } from "@/server/orders";
import { expectInvariants, resetDb, stockOf } from "./helpers";

let suzuki: Actor;
let tanaka: Actor;
beforeEach(async () => {
  await resetDb();
  suzuki = { id: (await db.user.create({ data: { loginId: "suzuki", name: "鈴木", role: "INVENTORY" } })).id, role: "INVENTORY" };
  tanaka = { id: (await db.user.create({ data: { loginId: "tanaka", name: "田中", role: "SALES" } })).id, role: "SALES" };
});

const P = (code: string, stock: number | string, extra: Record<string, unknown> = {}) => ({
  code, name: `商品${code}`, unit: "箱", packSpec: "", unitPrice: 1000, safetyStock: 5, stock, ...extra,
});
const C = (code: string) => ({ code, name: `顧客${code}`, address: "東京都" });

/** 用和正式模板相同的函数生成文件，再按字节读回来 —— 走和真实文件一样的路径 */
async function file(products: Record<string, unknown>[], customers: Record<string, unknown>[] = [C("C001")]) {
  const wb = await buildWorkbook({ products: products as never, customers: customers as never });
  return parseImport(Buffer.from(await wb.xlsx.writeBuffer()));
}

describe("正常导入", () => {
  it("商品・顾客新建，初始库存以入荷流水登记", async () => {
    const parsed = await file([P("P001", 120), P("P002", 18)], [C("C001"), C("C002")]);
    expect(parsed.errors).toEqual([]);
    const s = await applyImport(suzuki, parsed);
    expect(s).toMatchObject({ productsCreated: 2, customersCreated: 2 });
    const p1 = await db.product.findUniqueOrThrow({ where: { code: "P001" } });
    expect(await stockOf(p1.id)).toEqual({ onHand: 120, committed: 0, available: 120 });
    await expectInvariants();
  });

  it("重复执行同一文件：库存不翻倍，也不新增流水", async () => {
    const parsed = await file([P("P001", 120)]);
    await applyImport(suzuki, parsed);
    const s2 = await applyImport(suzuki, parsed);
    expect(s2).toMatchObject({ productsCreated: 0, productsUpdated: 1, stockChanges: [] });
    const p = await db.product.findUniqueOrThrow({ where: { code: "P001" } });
    expect(p.onHand).toBe(120);
    expect(await db.stockMovement.count()).toBe(1);
    await expectInvariants();
  });

  it("盘点数改了再执行：只调整差额（棚卸调整），结果等于文件里的数", async () => {
    await applyImport(suzuki, await file([P("P001", 120)]));
    const s = await applyImport(suzuki, await file([P("P001", 117)]));
    expect(s.stockChanges).toEqual([{ code: "P001", name: "商品P001", before: 120, after: 117 }]);
    const m = await db.stockMovement.findMany({ orderBy: { id: "asc" } });
    expect(m.map((x) => [x.type, x.quantity])).toEqual([["RECEIVE", 120], ["ADJUST", -3]]);
    await expectInvariants();
  });
});

describe("异常数据（客户期望）", () => {
  it("商品编号重复 → 提示错误（指出两行）", async () => {
    const parsed = await file([P("P001", 1), P("P002", 1), P("P001", 2)]);
    expect(parsed.errors.map((e) => e.message)).toEqual(["4行目：商品コード「P001」が2行目と重複しています。"]);
  });

  it("库存为负 → 拒绝导入", async () => {
    const parsed = await file([P("P001", -5)]);
    expect(parsed.errors.map((e) => e.message)).toEqual(["2行目：「初期在庫（実地棚卸）」に負の数（-5）は登録できません。"]);
    await expect(applyImport(suzuki, parsed)).rejects.toMatchObject({ code: "VALIDATION" });
    expect(await db.product.count()).toBe(0);
  });

  it("必填为空 → 指出对应行和列", async () => {
    const parsed = await file([P("P001", 10), P("P002", "", { name: "" })], [{ code: "C001", name: "顧客", address: "" }]);
    expect(parsed.errors.map((e) => `${e.sheet}:${e.message}`)).toEqual([
      `${PRODUCT_SHEET}:3行目：「商品名」が空です。`,
      `${PRODUCT_SHEET}:3行目：「初期在庫（実地棚卸）」が空です。`,
      `${CUSTOMER_SHEET}:2行目：「住所」が空です。`,
    ]);
  });

  it("小数、文字 → 指出行号", async () => {
    const parsed = await file([P("P001", "十"), P("P002", 1.5)]);
    expect(parsed.errors).toHaveLength(2);
    expect(parsed.errors[0].message).toContain("2行目");
  });

  it("有一行错误 → 整个文件都不导入（全有或全无）", async () => {
    const parsed = await file([P("P001", 10), P("P002", -1)]);
    await expect(applyImport(suzuki, parsed)).rejects.toThrow();
    expect(await db.product.count()).toBe(0);
    expect(await db.customer.count()).toBe(0);
  });

  it("不是 Excel 文件 → 提示", async () => {
    const parsed = await parseImport(Buffer.from("hello"));
    expect(parsed.errors[0].message).toContain("読み込めませんでした");
  });

  it("已有订单（运营已开始）→ 拒绝初始化", async () => {
    await applyImport(suzuki, await file([P("P001", 10)]));
    const c = await db.customer.findFirstOrThrow();
    const p = await db.product.findFirstOrThrow();
    await createOrder(tanaka, { customerId: c.id, desiredDate: new Date(), lines: [{ productId: p.id, quantity: 1 }] });
    await expect(applyImport(suzuki, await file([P("P001", 50)]))).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    expect((await db.product.findFirstOrThrow()).onHand).toBe(10);
  });

  it("只有库存担当能执行", async () => {
    await expect(applyImport(tanaka, await file([P("P001", 1)]))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
