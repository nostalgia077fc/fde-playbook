import { db } from "@/server/db";
import { checkInvariants } from "@/server/invariants";
import { resetDb, seedBase } from "@/server/seed-data";
import { expect } from "vitest";

export { resetDb };

/** 用 12/10 会议纪要的初始数据搭场景（与演示环境相同） */
export async function seed() {
  await resetDb();
  return seedBase();
}

export async function stockOf(productId: number) {
  const p = await db.product.findUniqueOrThrow({ where: { id: productId } });
  return { onHand: p.onHand, committed: p.committed, available: p.onHand - p.committed };
}

export async function expectInvariants() {
  expect(await checkInvariants()).toEqual([]);
}

export const tomorrow = () => new Date(Date.now() + 86_400_000);
