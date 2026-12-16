"use client";

import { useActionState } from "react";
import { Result } from "@/components/ActionForm";
import { inputCls, labelCls } from "@/components/ui";
import { login } from "../actions";

export function LoginForm() {
  const [state, action, pending] = useActionState(login, null);
  return (
    <form action={action} className="space-y-4">
      <div>
        <label className={labelCls} htmlFor="loginId">ログインID</label>
        <input id="loginId" name="loginId" autoComplete="username" required className={`${inputCls} w-full`} />
      </div>
      <div>
        <label className={labelCls} htmlFor="password">パスワード</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required className={`${inputCls} w-full`} />
      </div>
      <button disabled={pending} className="w-full rounded bg-blue-700 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50">
        {pending ? "ログイン中…" : "ログイン"}
      </button>
      <Result state={state} />
    </form>
  );
}
