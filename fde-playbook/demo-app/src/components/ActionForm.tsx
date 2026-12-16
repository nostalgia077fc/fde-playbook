"use client";

// 通用表单：提交到 Server Action，显示结果消息。所有写操作按钮都用它。

import Link from "next/link";
import { useActionState } from "react";
import type { ActionState } from "@/lib/action-state";
import { useToast } from "./Toast";

type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/**
 * 成功 → 右上角通知（按钮消失也能看到）；失败/警告 → 表单下方（需要看明细，表单也不会消失）。
 * 通知在 Promise 返回时直接发出，不依赖表单是否还在画面上。
 */
export function useToastedAction(action: Action) {
  const toast = useToast();
  return useActionState<ActionState, FormData>(async (prev, fd) => {
    const r = await action(prev, fd);
    if (r?.ok) toast(r.message);
    return r;
  }, null);
}

type Props = {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  hidden?: Record<string, string | number>;
  children?: React.ReactNode;
  submitLabel: string;
  confirm?: string; // 提交前弹出确认
  variant?: "primary" | "danger" | "secondary";
  className?: string;
  inline?: boolean;
};

const BTN = {
  primary: "bg-blue-700 hover:bg-blue-800 text-white",
  danger: "bg-red-600 hover:bg-red-700 text-white",
  secondary: "bg-white hover:bg-slate-50 text-slate-800 border border-slate-300",
};

export function ActionForm({ action, hidden, children, submitLabel, confirm, variant = "primary", className, inline }: Props) {
  const [state, formAction, pending] = useToastedAction(action);
  return (
    <form
      action={formAction}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
      className={className}
    >
      {hidden && Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <div className={inline ? "flex flex-wrap items-end gap-2" : "space-y-3"}>
        {children}
        <button
          type="submit"
          disabled={pending}
          className={`rounded px-4 py-2 text-sm font-medium disabled:opacity-50 ${BTN[variant]}`}
        >
          {pending ? "処理中…" : submitLabel}
        </button>
      </div>
      <Result state={state} />
    </form>
  );
}

export function Result({ state }: { state: ActionState }) {
  if (!state || state.ok) return null; // 成功消息由 Toast 显示
  return (
    <div
      role={state.ok ? "status" : "alert"}
      className={`mt-3 rounded border px-3 py-2 text-sm ${
        state.ok ? "border-green-300 bg-green-50 text-green-900" : "border-amber-400 bg-amber-50 text-amber-950"
      }`}
    >
      <p>{state.message}</p>
      {state.details && (
        <ul className="mt-1 list-disc pl-5">
          {state.details.map((d, i) => (
            <li key={i}>{d.href ? <Link className="underline" href={d.href}>{d.text}</Link> : d.text}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
