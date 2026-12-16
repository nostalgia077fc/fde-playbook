import { redirect } from "next/navigation";
import { currentUser } from "@/server/session";
import { DEMO_ACCOUNTS, DEMO_PASSWORD, isDemoMode } from "@/lib/demo";
import { LoginForm } from "./login-form";

export default async function LoginPage() {
  if (await currentUser()) redirect("/");
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#17263B]">
      <div className="w-[360px] rounded-lg bg-white p-8 shadow-xl">
        <h1 className="text-lg font-bold">東和商事</h1>
        <p className="mb-6 text-sm text-slate-600">受注・在庫管理システム</p>
        <LoginForm />
        {isDemoMode() && (
          <div className="mt-6 rounded border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
            <p className="font-medium">デモ用アカウント</p>
            <p className="mb-2">パスワード（共通）：<code className="whitespace-nowrap font-bold">{DEMO_PASSWORD}</code></p>
            <ul className="space-y-1">
              {DEMO_ACCOUNTS.map((a) => (
                <li key={a.loginId} className="flex justify-between">
                  <code>{a.loginId}</code>
                  <span>{a.name}（{a.role}）</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="mt-6 text-xs text-slate-400">※ FDE 実習用の模擬案件です。企業・人物・データはすべて架空です。</p>
      </div>
    </div>
  );
}
