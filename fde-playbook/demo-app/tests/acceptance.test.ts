// 12/10 会议纪要第 5 节「连续业务验收样例」逐步重放。
// 演示前跑一遍：这个测试通过 = 剧本在系统里能走通，每一步的库存数字都和纸面一致。

import { describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { receiveStock, recordDamage } from "@/server/inventory";
import {
  acknowledgeChange,
  confirmOrder,
  createOrder,
  modifyOrder,
  moveToBackorder,
  shipOrder,
  startPicking,
} from "@/server/orders";
import { expectInvariants, seed, stockOf, tomorrow } from "./helpers";

async function runUntilDamage() {
  const s = await seed();
  const { tanaka, yamamoto, sato, suzuki } = s.users;
  const P = s.products;

  // 09:05 田中：青山ホテル 复印纸 20、清洁剂 10、垃圾袋 15，确认占用
  const aoyama = await createOrder(tanaka, {
    customerId: s.customers.aoyama, desiredDate: tomorrow(),
    lines: [{ productId: P.P001, quantity: 20 }, { productId: P.P002, quantity: 10 }, { productId: P.P003, quantity: 15 }],
  });
  const a1 = await confirmOrder(tanaka, aoyama.id, 1);
  expect(a1.status).toBe("CONFIRMED");
  expect(await stockOf(P.P002)).toEqual({ onHand: 18, committed: 10, available: 8 });

  // 09:10 山本：山田飲食 清洁剂 12、洗手液 5 → 整单等待补货
  const yamada = await createOrder(yamamoto, {
    customerId: s.customers.yamada, desiredDate: tomorrow(),
    lines: [{ productId: P.P002, quantity: 12 }, { productId: P.P005, quantity: 5 }],
  });
  const y1 = await confirmOrder(yamamoto, yamada.id, 1);
  expect(y1.status).toBe("BACKORDER");
  expect(await stockOf(P.P005)).toEqual({ onHand: 42, committed: 0, available: 42 }); // 洗手液也没占用

  // 09:30 佐藤：开始备货（拣货单印第 3 版）
  const pick = await startPicking(sato, aoyama.id, a1.version);

  // 10:15 田中：清洁剂 10 → 6；仓库必须重新核对
  const mod = await modifyOrder(tanaka, aoyama.id, pick.version, {
    lines: [{ productId: P.P001, quantity: 20 }, { productId: P.P002, quantity: 6 }, { productId: P.P003, quantity: 15 }],
    reason: "顧客から数量変更の連絡",
  });
  expect(await stockOf(P.P002)).toEqual({ onHand: 18, committed: 6, available: 12 });

  // 10:40 佐藤：拿旧拣货单发货 → 拒绝；未确认变更 → 拒绝；确认后按最新版发货
  await expect(shipOrder(sato, aoyama.id, pick.version)).rejects.toMatchObject({ code: "STALE_VERSION" });
  await expect(shipOrder(sato, aoyama.id, mod.version)).rejects.toMatchObject({ code: "NEEDS_WAREHOUSE_ACK" });
  const ack = await acknowledgeChange(sato, aoyama.id, mod.version);
  await shipOrder(sato, aoyama.id, ack.version);
  expect(await stockOf(P.P002)).toEqual({ onHand: 12, committed: 0, available: 12 });

  // 11:00 鈴木：清洁剂第一批到货 20
  await receiveStock(suzuki, P.P002, 20, "第1便");
  // 11:15 山本：重新确认山田飲食
  const y2 = await confirmOrder(yamamoto, yamada.id, y1.version);
  expect(y2.status).toBe("CONFIRMED");
  expect(await stockOf(P.P002)).toEqual({ onHand: 32, committed: 12, available: 20 });
  await expectInvariants();

  return { s, yamada, y2 };
}

describe("12/11 连续业务验收样例", () => {
  it("普通损坏（15 箱，12/11 保留为普通损坏测试）：全程走通，不产生缺口", async () => {
    const { s, yamada, y2 } = await runUntilDamage();
    const { yamamoto, suzuki } = s.users;
    const P = s.products;

    // 13:30 鈴木：15 箱漏液
    const impact = await recordDamage(suzuki, P.P002, 15, "漏液");
    expect(impact).toEqual({ gap: 0, affectedOrders: [] });
    expect(await stockOf(P.P002)).toEqual({ onHand: 17, committed: 12, available: 5 });

    // 14:00 山本：客户同意延期 → 转回入荷待ち（无缺口时也允许销售主动转回）
    const b = await moveToBackorder(yamamoto, yamada.id, y2.version, "顧客と相談、納期延期で合意");
    expect(await stockOf(P.P002)).toEqual({ onHand: 17, committed: 0, available: 17 });

    // 15:00 鈴木：第二批到货 10 → 销售可重新确认
    await receiveStock(suzuki, P.P002, 10, "第2便");
    expect((await confirmOrder(yamamoto, yamada.id, b.version)).status).toBe("CONFIRMED");
    expect(await stockOf(P.P002)).toEqual({ onHand: 27, committed: 12, available: 15 });
    await expectInvariants();
  });

  it("正式验收剧本（损坏 21 箱，12/11 决定）：缺口 1 箱，列出山田飲食，由销售决定", async () => {
    const { s, yamada, y2 } = await runUntilDamage();
    const impact = await recordDamage(s.users.suzuki, s.products.P002, 21, "漏液");
    expect(impact.gap).toBe(1);
    expect(impact.affectedOrders.map((o) => o.id)).toEqual([yamada.id]);
    expect((await db.order.findUniqueOrThrow({ where: { id: yamada.id } })).status).toBe("CONFIRMED");

    const b = await moveToBackorder(s.users.yamamoto, yamada.id, y2.version, "破損による欠品、顧客と相談");
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 11, committed: 0, available: 11 });

    // 15:00 第二批到货 10 → 重新确认（纪要 12/11 修订后的验收数据）
    await receiveStock(s.users.suzuki, s.products.P002, 10, "第2便");
    expect((await confirmOrder(s.users.yamamoto, yamada.id, b.version)).status).toBe("CONFIRMED");
    expect(await stockOf(s.products.P002)).toEqual({ onHand: 21, committed: 12, available: 9 });
    await expectInvariants();
  });
});
