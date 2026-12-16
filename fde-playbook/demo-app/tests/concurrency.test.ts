// 并发测试：模拟"两名销售同时接单，库存只够一笔"（委托书痛点 1）。

import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { cancelOrder, confirmOrder, createOrder, shipOrder, startPicking } from "@/server/orders";
import { expectInvariants, seed, stockOf, tomorrow } from "./helpers";

let s: Awaited<ReturnType<typeof seed>>;
beforeEach(async () => {
  s = await seed();
});

describe("并发确认", () => {
  it("清洁剂 18 箱，两人同时确认 12 箱和 8 箱 → 只有一单成功", async () => {
    const a = await createOrder(s.users.tanaka, {
      customerId: s.customers.yamada, desiredDate: tomorrow(), lines: [{ productId: s.products.P002, quantity: 12 }],
    });
    const b = await createOrder(s.users.yamamoto, {
      customerId: s.customers.aoyama, desiredDate: tomorrow(), lines: [{ productId: s.products.P002, quantity: 8 }],
    });
    const results = await Promise.all([
      confirmOrder(s.users.tanaka, a.id, 1),
      confirmOrder(s.users.yamamoto, b.id, 1),
    ]);
    expect(results.filter((r) => r.status === "CONFIRMED")).toHaveLength(1);
    expect(results.filter((r) => r.status === "BACKORDER")).toHaveLength(1);
    expect((await stockOf(s.products.P002)).committed).toBeLessThanOrEqual(18);
    await expectInvariants();
  });

  it("10 张订单各 5 箱同时确认，库存 18 → 恰好 3 单成功", async () => {
    const orders = await Promise.all(
      Array.from({ length: 10 }, () =>
        createOrder(s.users.tanaka, {
          customerId: s.customers.aoyama, desiredDate: tomorrow(), lines: [{ productId: s.products.P002, quantity: 5 }],
        }),
      ),
    );
    const results = await Promise.all(orders.map((o) => confirmOrder(s.users.tanaka, o.id, 1)));
    expect(results.filter((r) => r.status === "CONFIRMED")).toHaveLength(3);
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 18, committed: 15, available: 3 });
    await expectInvariants();
  });

  it("同一订单被两人同时确认 → 只占用一次，另一人收到版本冲突", async () => {
    const o = await createOrder(s.users.tanaka, {
      customerId: s.customers.aoyama, desiredDate: tomorrow(), lines: [{ productId: s.products.P002, quantity: 5 }],
    });
    const results = await Promise.allSettled([
      confirmOrder(s.users.tanaka, o.id, 1),
      confirmOrder(s.users.yamamoto, o.id, 1),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "STALE_VERSION" });
    expect((await stockOf(s.products.P002)).committed).toBe(5);
    await expectInvariants();
  });
});

describe("重复发货（验收 A07）", () => {
  async function pickedOrder() {
    const o = await createOrder(s.users.tanaka, {
      customerId: s.customers.aoyama, desiredDate: tomorrow(), lines: [{ productId: s.products.P002, quantity: 6 }],
    });
    const c = await confirmOrder(s.users.tanaka, o.id, 1);
    const p = await startPicking(s.users.picker, o.id, (c as { version: number }).version);
    return { id: o.id, version: p.version };
  }

  it("同一张拣货单发两次（例如网络超时后重按）→ 第二次被拒绝，库存只扣一次", async () => {
    const o = await pickedOrder();
    await shipOrder(s.users.picker, o.id, o.version);
    await expect(shipOrder(s.users.picker, o.id, o.version)).rejects.toMatchObject({ code: "STALE_VERSION" });
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 12, committed: 0, available: 12 });
    expect(await db.stockMovement.count({ where: { type: "SHIP" } })).toBe(1);
    await expectInvariants();
  });

  it("两名仓库人员同时点发货 → 只有一人成功，库存只扣一次", async () => {
    const o = await pickedOrder();
    const r = await Promise.allSettled([
      shipOrder(s.users.picker, o.id, o.version),
      shipOrder(s.users.sato, o.id, o.version),
    ]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 12, committed: 0, available: 12 });
    expect(await db.stockMovement.count({ where: { type: "SHIP" } })).toBe(1);
    await expectInvariants();
  });

  it("已取消的订单不能发货（验收 A06）", async () => {
    const o = await pickedOrder();
    const c = await cancelOrder(s.users.tanaka, o.id, o.version, "顧客キャンセル");
    await expect(shipOrder(s.users.sato, o.id, c.version)).rejects.toMatchObject({ code: "INVALID_TRANSITION" });
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 18, committed: 0, available: 18 });
  });
});
