// 随机操作测试：随机执行几百个业务操作（包括会失败的），每一步后检查库存不变式。
// 手写用例只能覆盖想得到的场景，这个测试负责找"想不到"的组合。

import { beforeEach, expect, it } from "vitest";
import { DomainError } from "@/domain/errors";
import { db } from "@/server/db";
import { adjustToCount, receiveStock, recordDamage } from "@/server/inventory";
import { checkInvariants } from "@/server/invariants";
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
import { seed, tomorrow } from "./helpers";

let s: Awaited<ReturnType<typeof seed>>;
beforeEach(async () => {
  s = await seed();
});

// 可复现的伪随机数（失败时能用同一个 seed 重放）
function rng(seed: number) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

it("1500 步随机操作后，库存不变式始终成立", async () => {
  const rand = rng(20261209);
  const pick = <T,>(xs: T[]) => xs[Math.floor(rand() * xs.length)];
  const qty = () => 1 + Math.floor(rand() * 15);
  const productIds = Object.values(s.products);
  const u = s.users;
  const counts: Record<string, number> = {};

  for (let step = 0; step < 1500; step++) {
    const orders = await db.order.findMany({ include: { lines: true } });
    // 七成概率挑"能往下走"的订单，否则随机挑（包括会被拒绝的）
    const live = orders.filter((x) => x.status !== "SHIPPED" && x.status !== "CANCELLED");
    const o = orders.length ? pick(live.length && rand() < 0.7 ? live : orders) : null;
    const ops: [string, () => Promise<unknown>][] = [
      ["create", () => createOrder(pick([u.tanaka, u.yamamoto]), {
        customerId: s.customers.aoyama, desiredDate: tomorrow(),
        lines: [...new Set([pick(productIds), pick(productIds)])].map((productId) => ({ productId, quantity: qty() })),
      })],
      ["receive", () => receiveStock(u.suzuki, pick(productIds), qty(), "入荷")],
      ["damage", () => recordDamage(u.suzuki, pick(productIds), 1 + Math.floor(rand() * 8), "破損")],
      ["adjust", () => adjustToCount(u.suzuki, pick(productIds), Math.floor(rand() * 150), "棚卸")],
    ];
    if (o) {
      // 按订单当前状态加权：让"确认 → 备货 → 发货"这条主路径更常被走到
      const next: Record<string, () => Promise<unknown>> = {
        PENDING: () => confirmOrder(u.tanaka, o.id, o.version),
        BACKORDER: () => confirmOrder(u.tanaka, o.id, o.version),
        CONFIRMED: () => startPicking(u.picker, o.id, o.version),
        PICKING: () =>
          o.needsWarehouseAck ? acknowledgeChange(u.sato, o.id, o.version) : shipOrder(u.picker, o.id, o.version),
      };
      if (next[o.status]) for (let i = 0; i < 4; i++) ops.push([`advance:${o.status}`, next[o.status]]);
      ops.push(
        ["confirm", () => confirmOrder(u.tanaka, o.id, o.version)],
        ["toBackorder", () => moveToBackorder(u.tanaka, o.id, o.version, "顧客相談")],
        ["modify", () => modifyOrder(u.tanaka, o.id, o.version, {
          lines: o.lines.map((l) => ({ productId: l.productId, quantity: Math.max(1, l.quantity + Math.floor(rand() * 11) - 5) })),
        })],
        ["cancel", () => cancelOrder(u.tanaka, o.id, o.version, "取消")],
        ["pick", () => startPicking(u.picker, o.id, o.version)],
        ["ack", () => acknowledgeChange(u.sato, o.id, o.version)],
        ["ship", () => shipOrder(u.picker, o.id, o.version)],
        ["staleShip", () => shipOrder(u.picker, o.id, o.version - 1)],
      );
    }
    const [name, run] = pick(ops);
    try {
      await run();
      counts[`${name}:ok`] = (counts[`${name}:ok`] ?? 0) + 1;
    } catch (e) {
      if (!(e instanceof DomainError)) throw e; // 业务拒绝可以接受；其他错误 = bug
      counts[`${name}:${e.code}`] = (counts[`${name}:${e.code}`] ?? 0) + 1;
    }
    if (await db.product.count({ where: { committed: { gt: db.product.fields.onHand } } })) {
      counts["state:gap"] = (counts["state:gap"] ?? 0) + 1; // 履约缺口状态（12/10 允许）
    }
    const v = await checkInvariants();
    expect(v, `step ${step} (${name})`).toEqual([]);
  }
  // 确认这次随机跑确实覆盖到了关键路径
  for (const k of ["advance:PENDING:ok", "advance:PICKING:ok", "modify:ok", "cancel:ok", "toBackorder:ok", "state:gap"]) {
    expect(counts[k] ?? 0, k).toBeGreaterThan(0);
  }
});
