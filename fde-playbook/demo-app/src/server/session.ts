// 登录会话：Cookie 里存 "userId.过期时间.签名"，签名用 HMAC-SHA256 防篡改。
// 第一期不做员工管理后台（12/10 决定 03），账号由 seed 预建。

import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { Actor, Role } from "@/domain/types";
import { isDemoMode } from "@/lib/demo";
import { db } from "./db";

const COOKIE = "towa_session";
const MAX_AGE = 60 * 60 * 12; // 12 小时（一个工作日）

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET を32文字以上で設定してください");
  return s;
}

const sign = (payload: string) => createHmac("sha256", secret()).update(payload).digest("hex");

export async function startSession(userId: number) {
  const payload = `${userId}.${Date.now() + MAX_AGE * 1000}`;
  (await cookies()).set(COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && !isDemoMode(), // デモは http://127.0.0.1 のみ。Safari は http で Secure Cookie を保存しない
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function endSession() {
  (await cookies()).delete(COOKIE);
}

export type SessionUser = Actor & { name: string; loginId: string };

export async function currentUser(): Promise<SessionUser | null> {
  const raw = (await cookies()).get(COOKIE)?.value;
  if (!raw) return null;
  const [id, exp, sig] = raw.split(".");
  if (!id || !exp || !sig) return null;
  const expected = Buffer.from(sign(`${id}.${exp}`), "hex");
  const given = Buffer.from(sig, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (Number(exp) < Date.now()) return null;
  const u = await db.user.findUnique({ where: { id: Number(id) } });
  if (!u || !u.active) return null;
  return { id: u.id, role: u.role as Role, name: u.name, loginId: u.loginId };
}

/** 页面和 Server Action 的入口：未登录跳转到登录页 */
export async function requireUser(): Promise<SessionUser> {
  const u = await currentUser();
  if (!u) redirect("/login");
  return u;
}
