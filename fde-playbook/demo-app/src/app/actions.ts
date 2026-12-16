"use server";

// 画面的所有写操作。每个 Action：取当前登录用户 → 调用业务函数 → 把业务错误翻成画面消息。
// 业务规则全部在 src/server/orders.ts / inventory.ts，这里不写规则。

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { DomainError } from "@/domain/errors";
import type { ActionState } from "@/lib/action-state";
import { fmtDate, orderNo, parseDateJst } from "@/lib/format";
import { ORDER_STATUS_LABEL, type OrderStatus, type Role } from "@/domain/types";
import { HOME } from "@/lib/home";
import { db } from "@/server/db";
import { adjustToCount, receiveStock, recordDamage, type StockImpact } from "@/server/inventory";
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
import { loginThrottle } from "@/server/login-throttle";
import { verifyPassword } from "@/server/password";
import { endSession, requireUser, startSession, type SessionUser } from "@/server/session";

const ok = (message: string, details?: { text: string; href?: string }[]): ActionState => ({ ok: true, message, details, at: Date.now() });
const fail = (message: string, details?: { text: string; href?: string }[]): ActionState => ({ ok: false, message, details, at: Date.now() });

async function shortageDetails(e: DomainError) {
  if (!e.shortages?.length) return undefined;
  const ps = await db.product.findMany({ where: { id: { in: e.shortages.map((s) => s.productId) } } });
  const byId = new Map(ps.map((p) => [p.id, p]));
  return e.shortages.map((s) => {
    const p = byId.get(s.productId);
    return { text: `${p?.name ?? s.productId}：必要 ${s.requested}${p?.unit ?? ""} ／ 引当可能 ${Math.max(0, s.available)}${p?.unit ?? ""}` };
  });
}

/** 执行业务操作，统一处理错误与画面刷新 */
async function run(fn: (u: SessionUser) => Promise<ActionState>): Promise<ActionState> {
  const u = await requireUser();
  try {
    const r = await fn(u);
    revalidatePath("/", "layout");
    return r;
  } catch (e) {
    if (e instanceof DomainError) return fail(e.message, await shortageDetails(e));
    if (e instanceof z.ZodError) return fail("入力内容を確認してください。");
    throw e;
  }
}

const int = z.coerce.number().int();
const num = (fd: FormData, k: string) => int.parse(fd.get(k));
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

// ───────── ログイン ─────────

/** 来源 IP：经反向代理时取 X-Forwarded-For 的第一个。直接暴露时该头可伪造，所以账号维度的限制才是主防线 */
async function clientIp(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
}

export async function login(_: ActionState, fd: FormData): Promise<ActionState> {
  const loginId = str(fd, "loginId");
  const ip = await clientIp();
  const locked = loginThrottle.lockedFor(loginId, ip);
  if (locked > 0) {
    // 锁定中不校验密码（R04）
    return fail(`ログインに続けて失敗したため、一時的にログインできません。約${Math.ceil(locked / 60_000)}分後にもう一度お試しください。`);
  }
  const u = await db.user.findUnique({ where: { loginId } });
  if (!u || !u.active || !u.passwordHash || !(await verifyPassword(str(fd, "password"), u.passwordHash))) {
    loginThrottle.recordFailure(loginId, ip);
    return fail("ログインIDまたはパスワードが正しくありません。");
  }
  loginThrottle.recordSuccess(loginId);
  await startSession(u.id);
  redirect(HOME[u.role as Role]);
}

export async function logout() {
  await endSession();
  redirect("/login");
}

// ───────── 受注 ─────────

const linesSchema = z
  .array(z.object({ productId: int, quantity: int, unitPrice: int.optional() }))
  .min(1);

const orderFormSchema = z.object({
  customerId: int,
  desiredDate: z.string(),
  deliveryAddress: z.string().optional(),
  note: z.string().optional(),
  reason: z.string().optional(),
  lines: linesSchema,
});

function parseOrderForm(fd: FormData) {
  const raw = orderFormSchema.parse({
    customerId: fd.get("customerId"),
    desiredDate: str(fd, "desiredDate"),
    deliveryAddress: str(fd, "deliveryAddress") || undefined,
    note: str(fd, "note"),
    reason: str(fd, "reason"),
    lines: JSON.parse(String(fd.get("lines") ?? "[]")),
  });
  let desiredDate: Date;
  try {
    desiredDate = parseDateJst(raw.desiredDate);
  } catch {
    throw new DomainError("VALIDATION", "希望納期を入力してください。");
  }
  return { ...raw, desiredDate };
}

export async function createOrderAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let id = 0;
  const r = await run(async (u) => {
    const input = parseOrderForm(fd);
    const o = await createOrder(u, input);
    id = o.id;
    return ok(`${orderNo(o.id)} を登録しました。`);
  });
  if (r?.ok) redirect(`/orders/${id}`);
  return r;
}

export async function modifyOrderAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(async (u) => {
    const input = parseOrderForm(fd);
    const id = num(fd, "orderId");
    const before = await db.order.findUniqueOrThrow({ where: { id } });
    await modifyOrder(u, id, num(fd, "version"), input);
    return ok(
      before.status === "PICKING"
        ? `${orderNo(id)} を修正しました。倉庫責任者が確認するまで出荷は停止されます。`
        : `${orderNo(id)} を修正しました。`,
    );
  });
}

export async function confirmOrderAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(async (u) => {
    const id = num(fd, "orderId");
    const r = await confirmOrder(u, id, num(fd, "version"));
    if (r.status === "CONFIRMED") return ok(`${orderNo(id)} を確定し、在庫を引き当てました。`);
    const err = new DomainError("INSUFFICIENT_STOCK", "", r.shortages);
    return fail("在庫が不足しているため「入荷待ち」になりました。どの商品も引き当てていません。", await shortageDetails(err));
  });
}

export async function toBackorderAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(async (u) => {
    const id = num(fd, "orderId");
    const before = await db.order.findUniqueOrThrow({ where: { id } });
    await moveToBackorder(u, id, num(fd, "version"), str(fd, "reason"));
    return ok(
      `${orderNo(id)} を「入荷待ち」に戻し、引当を解除しました。` +
        (before.status === "PICKING" ? "倉庫ボードに棚戻しの指示が表示されます。" : ""),
    );
  });
}

export async function cancelOrderAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(async (u) => {
    const id = num(fd, "orderId");
    await cancelOrder(u, id, num(fd, "version"), str(fd, "reason"));
    return ok(`${orderNo(id)} をキャンセルしました。`);
  });
}

// ───────── 倉庫 ─────────

export async function startPickingAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(async (u) => {
    const id = num(fd, "orderId");
    await startPicking(u, id, num(fd, "version"));
    return ok(`${orderNo(id)} の出荷準備を開始しました。ピッキングリストを印刷してください。`);
  });
}

export async function ackChangeAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(async (u) => {
    const id = num(fd, "orderId");
    const o = await db.order.findUniqueOrThrow({ where: { id } });
    await acknowledgeChange(u, id, num(fd, "version"));
    return ok(
      o.status === "PICKING"
        ? `${orderNo(id)} の変更を確認しました。ピッキングリストを印刷し直してください。`
        : `${orderNo(id)} の棚戻し完了を記録しました。`,
    );
  });
}

/** 发货：输入纸质拣货单上印的版本号（12/10 遗留问题：只看屏幕不够，仓库手里拿的是纸） */
export async function shipAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(async (u) => {
    const v = str(fd, "pickListVersion");
    if (!/^\d+$/.test(v)) return fail("ピッキングリストに印刷された版番号を入力してください。");
    const id = num(fd, "orderId");
    await shipOrder(u, id, Number(v));
    const o = await db.order.findUniqueOrThrow({ where: { id }, include: { customer: true } });
    return ok(`${orderNo(id)} ${o.customer.name} を出荷しました。`);
  });
}

// ───────── 在庫 ─────────

function impactDetails(impact: StockImpact & { unit: string }) {
  return impact.affectedOrders.map((o) => ({
    text: `${orderNo(o.id)} ${o.customerName}（${ORDER_STATUS_LABEL[o.status as OrderStatus]}・希望納期 ${fmtDate(o.desiredDate)}・${o.quantity}${impact.unit}・担当 ${o.assigneeName}）`,
    href: `/orders/${o.id}`,
  }));
}

export async function receiveAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(async (u) => {
    const p = await db.product.findUniqueOrThrow({ where: { id: num(fd, "productId") } });
    await receiveStock(u, p.id, num(fd, "quantity"), str(fd, "reason"));
    const waiting = await db.order.count({ where: { status: "BACKORDER", lines: { some: { productId: p.id } } } });
    return ok(
      `${p.name} の入荷を登録しました。` + (waiting ? `この商品を含む入荷待ちの注文が${waiting}件あります（営業が再確定します）。` : ""),
    );
  });
}

export async function damageAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(async (u) => {
    const p = await db.product.findUniqueOrThrow({ where: { id: num(fd, "productId") } });
    const impact = await recordDamage(u, p.id, num(fd, "quantity"), str(fd, "reason"));
    if (impact.gap === 0) return ok(`${p.name} の破損を登録しました。確定済みの注文への影響はありません。`);
    return fail(
      `破損を登録しました。実在庫が確定済み注文より ${impact.gap}${p.unit} 不足しています。営業に連絡し、下記の注文を「入荷待ち」に戻すか判断してください。`,
      impactDetails({ ...impact, unit: p.unit }),
    );
  });
}

export async function adjustAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return run(async (u) => {
    const p = await db.product.findUniqueOrThrow({ where: { id: num(fd, "productId") } });
    const r = await adjustToCount(u, p.id, num(fd, "counted"), str(fd, "reason"));
    const msg = `${p.name} を実棚数に合わせました（差異 ${r.diff > 0 ? "+" : ""}${r.diff}${p.unit}）。`;
    if (r.gap === 0) return ok(msg);
    return fail(`${msg} 確定済み注文より ${r.gap}${p.unit} 不足しています。`, impactDetails({ ...r, unit: p.unit }));
  });
}
