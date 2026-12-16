// 业务规则测试：每个 it 对应访谈纪要里的一个场景或 12/9 的一个决定。

import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import {
  acknowledgeChange,
  cancelOrder,
  confirmOrder,
  createOrder,
  modifyOrder,
  moveToBackorder,
  shipOrder,
  startPicking,
} from "@/server/orders";
import { adjustToCount, receiveStock, recordDamage } from "@/server/inventory";
import { expectInvariants, seed, stockOf, tomorrow } from "./helpers";

let s: Awaited<ReturnType<typeof seed>>;
beforeEach(async () => {
  s = await seed();
});

const order = (customerId: number, lines: [number, number][]) =>
  createOrder(s.users.tanaka, {
    customerId,
    desiredDate: tomorrow(),
    lines: lines.map(([productId, quantity]) => ({ productId, quantity })),
  });

describe("正常流程", () => {
  it("登记 → 确认 → 备货 → 发货：占用兑现为出库", async () => {
    const o = await order(s.customers.aoyama, [[s.products.P001, 20], [s.products.P002, 10], [s.products.P003, 15]]);
    expect(o.status).toBe("PENDING");
    expect((await stockOf(s.products.P002)).committed).toBe(0); // 待确认不占库存

    const c = await confirmOrder(s.users.tanaka, o.id, 1);
    expect(c.status).toBe("CONFIRMED");
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 18, committed: 10, available: 8 });

    const p = await startPicking(s.users.picker, o.id, c.version);
    await shipOrder(s.users.picker, o.id, p.version);
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 8, committed: 0, available: 8 });
    await expectInvariants();
  });
});

describe("防超卖（访谈纪要第 5 节）", () => {
  it("清洁剂 18 箱，已承诺 12 箱，另一客户要 8 箱 → 进入等待补货并提示缺货", async () => {
    const a = await order(s.customers.yamada, [[s.products.P002, 12]]);
    await confirmOrder(s.users.tanaka, a.id, 1);

    const b = await order(s.customers.aoyama, [[s.products.P002, 8]]);
    const r = await confirmOrder(s.users.yamamoto, b.id, 1);
    expect(r.status).toBe("BACKORDER");
    if (r.status === "BACKORDER") {
      expect(r.shortages).toEqual([{ productId: s.products.P002, requested: 8, available: 6 }]);
    }
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 18, committed: 12, available: 6 });
    await expectInvariants();
  });

  it("多商品订单全有或全无：一个商品不够，其他商品也不占用", async () => {
    const o = await order(s.customers.aoyama, [[s.products.P001, 20], [s.products.P002, 99]]);
    await confirmOrder(s.users.tanaka, o.id, 1);
    expect((await stockOf(s.products.P001)).committed).toBe(0);
    await expectInvariants();
  });

  it("到货后，等待补货的订单可以重新确认", async () => {
    const o = await order(s.customers.aoyama, [[s.products.P002, 30]]);
    const r1 = await confirmOrder(s.users.tanaka, o.id, 1);
    expect(r1.status).toBe("BACKORDER");
    await receiveStock(s.users.suzuki, s.products.P002, 20, "仕入先A 第1便");
    const r2 = await confirmOrder(s.users.tanaka, o.id, r1.version);
    expect(r2.status).toBe("CONFIRMED");
    await expectInvariants();
  });
});

describe("释放时机", () => {
  it("取消已确认订单 → 释放占用（12/9 决定）", async () => {
    const o = await order(s.customers.aoyama, [[s.products.P002, 10]]);
    const c = await confirmOrder(s.users.tanaka, o.id, 1);
    await cancelOrder(s.users.tanaka, o.id, c.version, "顧客都合");
    expect((await stockOf(s.products.P002)).committed).toBe(0);
    await expectInvariants();
  });

  it("已确认订单减量 → 释放差额", async () => {
    const o = await order(s.customers.aoyama, [[s.products.P002, 10]]);
    const c = await confirmOrder(s.users.tanaka, o.id, 1);
    await modifyOrder(s.users.tanaka, o.id, c.version, { lines: [{ productId: s.products.P002, quantity: 4 }] });
    expect((await stockOf(s.products.P002)).committed).toBe(4);
    await expectInvariants();
  });

  it("已确认订单加量但库存不够 → 拒绝修改，订单和占用保持原样（12/9 决定）", async () => {
    const o = await order(s.customers.aoyama, [[s.products.P002, 10]]);
    const c = await confirmOrder(s.users.tanaka, o.id, 1);
    await expect(
      modifyOrder(s.users.tanaka, o.id, c.version, { lines: [{ productId: s.products.P002, quantity: 25 }] }),
    ).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK" });

    const after = await db.order.findUniqueOrThrow({ where: { id: o.id }, include: { lines: true } });
    expect(after.version).toBe(c.version);
    expect(after.lines[0].quantity).toBe(10);
    expect((await stockOf(s.products.P002)).committed).toBe(10);
    await expectInvariants();
  });

  it("已确认 → 等待补货（手动）：仅销售、必须写原因、释放全部占用（12/9 决定）", async () => {
    const o = await order(s.customers.aoyama, [[s.products.P002, 10]]);
    const c = await confirmOrder(s.users.tanaka, o.id, 1);

    await expect(moveToBackorder(s.users.tanaka, o.id, c.version, " ")).rejects.toMatchObject({ code: "VALIDATION" });
    await expect(moveToBackorder(s.users.sato, o.id, c.version, "x")).rejects.toMatchObject({ code: "FORBIDDEN" });

    await moveToBackorder(s.users.tanaka, o.id, c.version, "顧客と相談し、入荷後に一括納品");
    expect((await stockOf(s.products.P002)).committed).toBe(0);
    const ev = await db.orderEvent.findFirstOrThrow({ where: { orderId: o.id, type: "BACKORDERED" } });
    expect(ev.reason).toBe("顧客と相談し、入荷後に一括納品");
    await expectInvariants();
  });
});

describe("防止按旧单 / 已取消订单发货", () => {
  it("备货中被修改 → 未确认不能发货 → 旧拣货单不能发货 → 用新版本发货", async () => {
    const o = await order(s.customers.aoyama, [[s.products.P002, 10]]);
    const c = await confirmOrder(s.users.tanaka, o.id, 1);
    const printed = await startPicking(s.users.picker, o.id, c.version); // 拣货单印的版本

    const m = await modifyOrder(s.users.tanaka, o.id, printed.version, {
      lines: [{ productId: s.products.P002, quantity: 6 }],
      reason: "顧客から数量変更の電話",
    });
    await expect(shipOrder(s.users.picker, o.id, m.version)).rejects.toMatchObject({ code: "NEEDS_WAREHOUSE_ACK" });

    await expect(acknowledgeChange(s.users.picker, o.id, m.version)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const a = await acknowledgeChange(s.users.sato, o.id, m.version);

    await expect(shipOrder(s.users.picker, o.id, printed.version)).rejects.toMatchObject({ code: "STALE_VERSION" });
    await shipOrder(s.users.picker, o.id, a.version);
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 12, committed: 0, available: 12 });
    await expectInvariants();
  });

  it("备货中被取消 → 释放占用、标记需仓库确认、不能发货", async () => {
    const o = await order(s.customers.aoyama, [[s.products.P002, 10]]);
    const c = await confirmOrder(s.users.tanaka, o.id, 1);
    const p = await startPicking(s.users.picker, o.id, c.version);
    const x = await cancelOrder(s.users.tanaka, o.id, p.version, "顧客キャンセル");

    const after = await db.order.findUniqueOrThrow({ where: { id: o.id } });
    expect(after.status).toBe("CANCELLED");
    expect(after.needsWarehouseAck).toBe(true);
    await expect(shipOrder(s.users.picker, o.id, x.version)).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await acknowledgeChange(s.users.sato, o.id, x.version); // 确认已回架
    await expectInvariants();
  });

  it("已发货订单不能修改或取消", async () => {
    const o = await order(s.customers.aoyama, [[s.products.P002, 1]]);
    const c = await confirmOrder(s.users.tanaka, o.id, 1);
    const p = await startPicking(s.users.picker, o.id, c.version);
    const sh = await shipOrder(s.users.picker, o.id, p.version);
    await expect(cancelOrder(s.users.tanaka, o.id, sh.version)).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    await expect(
      modifyOrder(s.users.tanaka, o.id, sh.version, { lines: [{ productId: s.products.P002, quantity: 2 }] }),
    ).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
  });
});

describe("权限与库存操作", () => {
  it("仓库人员不能确认订单", async () => {
    const o = await order(s.customers.aoyama, [[s.products.P002, 1]]);
    await expect(confirmOrder(s.users.picker, o.id, 1)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("管理者只能查看，不能直接操作订单（12/10 决定 03）", async () => {
    await expect(
      createOrder(s.users.nakamura, { customerId: s.customers.aoyama, desiredDate: tomorrow(), lines: [{ productId: s.products.P001, quantity: 1 }] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(receiveStock(s.users.sato, s.products.P001, 1)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("每次操作都留下履历", async () => {
    const o = await order(s.customers.aoyama, [[s.products.P002, 1]]);
    const c = await confirmOrder(s.users.tanaka, o.id, 1);
    await cancelOrder(s.users.yamamoto, o.id, c.version, "代理対応");
    const events = await db.orderEvent.findMany({ where: { orderId: o.id }, orderBy: { id: "asc" } });
    expect(events.map((e) => [e.type, e.version, e.actorId])).toEqual([
      ["CREATED", 1, s.users.tanaka.id],
      ["CONFIRMED", 2, s.users.tanaka.id],
      ["CANCELLED", 3, s.users.yamamoto.id],
    ]);
  });
});

describe("12/10 决定 02：损坏与履约缺口", () => {
  it("损坏如实登记，即使实物少于已承诺；列出受影响订单，不自动取消", async () => {
    const a = await order(s.customers.aoyama, [[s.products.P002, 10]]);
    const b = await order(s.customers.yamada, [[s.products.P002, 6]]);
    await confirmOrder(s.users.tanaka, a.id, 1);
    await confirmOrder(s.users.tanaka, b.id, 1);
    const impact = await recordDamage(s.users.suzuki, s.products.P002, 5, "漏液");
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 13, committed: 16, available: -3 });
    expect(impact.gap).toBe(3);
    expect(impact.affectedOrders.map((o) => o.id).sort()).toEqual([a.id, b.id].sort());
    // 订单保持原状态
    expect((await db.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("CONFIRMED");
    await expectInvariants();
  });

  it("有缺口时：新订单不能确认；销售转回入荷待ち后缺口消失", async () => {
    const a = await order(s.customers.aoyama, [[s.products.P002, 10]]);
    await confirmOrder(s.users.tanaka, a.id, 1);
    await recordDamage(s.users.suzuki, s.products.P002, 12, "漏液"); // 实物 6 < 已承诺 10
    const c = await order(s.customers.yamada, [[s.products.P002, 1]]);
    expect((await confirmOrder(s.users.tanaka, c.id, 1)).status).toBe("BACKORDER");
    await moveToBackorder(s.users.yamamoto, a.id, 2, "顧客と相談、入荷後に出荷");
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 6, committed: 0, available: 6 });
    await expectInvariants();
  });

  it("发货时检查实物：实物不够这一单就拒绝发货", async () => {
    const a = await order(s.customers.aoyama, [[s.products.P002, 15]]);
    await confirmOrder(s.users.tanaka, a.id, 1);
    const p = await startPicking(s.users.picker, a.id, 2);
    await recordDamage(s.users.suzuki, s.products.P002, 10, "漏液"); // 实物 8 < 15
    await expect(shipOrder(s.users.picker, a.id, p.version)).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK" });
    await expectInvariants();
  });

  it("损坏不能超过实物；盘点也可能造成缺口并提示", async () => {
    await expect(recordDamage(s.users.suzuki, s.products.P002, 19, "破損")).rejects.toMatchObject({ code: "VALIDATION" });
    const a = await order(s.customers.aoyama, [[s.products.P002, 10]]);
    await confirmOrder(s.users.tanaka, a.id, 1);
    const r = await adjustToCount(s.users.suzuki, s.products.P002, 8, "棚卸差異");
    expect(r).toMatchObject({ diff: -10, gap: 2 });
    await expectInvariants();
  });

  it("库存流水记录变动前后的实物数量", async () => {
    await recordDamage(s.users.suzuki, s.products.P002, 3, "箱つぶれ");
    const m = await db.stockMovement.findMany({ where: { productId: s.products.P002 }, orderBy: { id: "asc" } });
    expect(m.map((x) => [x.type, x.onHandBefore, x.quantity, x.onHandAfter])).toEqual([
      ["RECEIVE", 0, 18, 18],
      ["DAMAGE", 18, -3, 15],
    ]);
  });
});

describe("12/10 决定 04：单价", () => {
  it("销售可改单价并留履历；标准价调整不影响已登记订单", async () => {
    const a = await order(s.customers.aoyama, [[s.products.P001, 10]]);
    await db.product.update({ where: { id: s.products.P001 }, data: { unitPrice: 9999 } }); // 标准价调整
    const m = await modifyOrder(s.users.tanaka, a.id, 1, {
      lines: [{ productId: s.products.P001, quantity: 12 }], // 不指定单价 → 沿用原单价
      reason: "数量変更",
    });
    let line = await db.orderLine.findFirstOrThrow({ where: { orderId: a.id } });
    expect(line.unitPrice).toBe(2400);
    await modifyOrder(s.users.tanaka, a.id, m.version, {
      lines: [{ productId: s.products.P001, quantity: 12, unitPrice: 2200 }],
      reason: "大口値引き",
    });
    line = await db.orderLine.findFirstOrThrow({ where: { orderId: a.id } });
    expect(line.unitPrice).toBe(2200);
    const ev = await db.orderEvent.findFirstOrThrow({ where: { orderId: a.id, reason: "大口値引き" } });
    expect(JSON.parse(ev.detail).before[0].unitPrice).toBe(2400);
  });

  it("单价必须是 0 以上的整数", async () => {
    const a = await order(s.customers.aoyama, [[s.products.P001, 1]]);
    await expect(
      modifyOrder(s.users.tanaka, a.id, 1, { lines: [{ productId: s.products.P001, quantity: 1, unitPrice: -1 }] }),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });
});

describe("12/11：备货中因客户延期转回入荷待ち", () => {
  it("释放占用、标记需仓库确认；确认棚戻し前，重新确认后也不能开始备货", async () => {
    const a = await order(s.customers.aoyama, [[s.products.P002, 10]]);
    await confirmOrder(s.users.tanaka, a.id, 1);
    const p = await startPicking(s.users.picker, a.id, 2);
    const b = await moveToBackorder(s.users.yamamoto, a.id, p.version, "顧客都合で納期延期");
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 18, committed: 0, available: 18 });
    let o = await db.order.findUniqueOrThrow({ where: { id: a.id } });
    expect([o.status, o.needsWarehouseAck]).toEqual(["BACKORDER", true]);

    const c = await confirmOrder(s.users.yamamoto, a.id, b.version);
    expect(c.status).toBe("CONFIRMED");
    await expect(startPicking(s.users.picker, a.id, c.version)).rejects.toMatchObject({ code: "NEEDS_WAREHOUSE_ACK" });
    await expect(acknowledgeChange(s.users.picker, a.id, c.version)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const k = await acknowledgeChange(s.users.sato, a.id, c.version);
    await startPicking(s.users.picker, a.id, k.version);
    o = await db.order.findUniqueOrThrow({ where: { id: a.id } });
    expect([o.status, o.needsWarehouseAck]).toEqual(["PICKING", false]);
    await expectInvariants();
  });
});
