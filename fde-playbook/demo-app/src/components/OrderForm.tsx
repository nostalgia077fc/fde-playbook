"use client";

// 受注の登録・修正フォーム。
// 12/10 反馈：登记时就显示可销售库存；真正的检查在「確定」时由服务器再做一次。

import { useState } from "react";
import type { ActionState } from "@/lib/action-state";
import { Result, useToastedAction } from "./ActionForm";
import { inputCls, labelCls } from "./ui";

type Product = { id: number; code: string; name: string; unit: string; unitPrice: number; available: number };
type Customer = { id: number; name: string; address: string };
type Line = { productId: number; quantity: number | ""; unitPrice: number | "" };

type Props = {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  customers: Customer[];
  products: Product[];
  /** 修改时：这张订单自己已占用的数量（加回可销售库存里显示，避免"自己挡自己"） */
  ownReserved?: Record<number, number>;
  initial?: {
    orderId: number;
    version: number;
    customerId: number;
    desiredDate: string;
    deliveryAddress: string;
    note: string;
    lines: { productId: number; quantity: number; unitPrice: number }[];
  };
  submitLabel: string;
  needsReason?: boolean;
  warning?: string;
};

export function OrderForm({ action, customers, products, ownReserved = {}, initial, submitLabel, needsReason, warning }: Props) {
  const [state, formAction, pending] = useToastedAction(action);
  const [customerId, setCustomerId] = useState<number | "">(initial?.customerId ?? "");
  const [address, setAddress] = useState(initial?.deliveryAddress ?? "");
  const [lines, setLines] = useState<Line[]>(initial?.lines ?? [{ productId: 0, quantity: "", unitPrice: "" }]);
  const byId = new Map(products.map((p) => [p.id, p]));

  const update = (i: number, patch: Partial<Line>) =>
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const valid = lines.filter((l) => l.productId && l.quantity !== "");
  const priceOf = (l: Line) => Number(l.unitPrice === "" ? byId.get(l.productId)?.unitPrice ?? 0 : l.unitPrice);
  const total = valid.reduce((s, l) => s + Number(l.quantity) * priceOf(l), 0);
  const payload = JSON.stringify(
    valid.map((l) => ({ productId: l.productId, quantity: Number(l.quantity), ...(l.unitPrice === "" ? {} : { unitPrice: Number(l.unitPrice) }) })),
  );

  return (
    <form action={formAction} className="space-y-5">
      {initial && (
        <>
          <input type="hidden" name="orderId" value={initial.orderId} />
          <input type="hidden" name="version" value={initial.version} />
        </>
      )}
      <input type="hidden" name="lines" value={payload} />
      {warning && <p className="rounded border border-violet-300 bg-violet-50 px-3 py-2 text-sm text-violet-900">{warning}</p>}

      <div className="grid grid-cols-[1fr_180px] gap-4">
        <div>
          <label className={labelCls}>顧客</label>
          <select
            name="customerId"
            required
            disabled={!!initial}
            value={customerId}
            onChange={(e) => {
              const c = customers.find((x) => x.id === Number(e.target.value));
              setCustomerId(c ? c.id : "");
              if (c) setAddress(c.address);
            }}
            className={`${inputCls} w-full`}
          >
            <option value="">選択してください</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          {initial && <input type="hidden" name="customerId" value={initial.customerId} />}
        </div>
        <div>
          <label className={labelCls}>希望納期</label>
          <input type="date" name="desiredDate" required defaultValue={initial?.desiredDate} className={`${inputCls} w-full`} />
        </div>
      </div>
      <div>
        <label className={labelCls}>配送先住所</label>
        <input name="deliveryAddress" value={address} onChange={(e) => setAddress(e.target.value)} className={`${inputCls} w-full`} />
      </div>

      <div>
        <label className={labelCls}>明細（単価は税抜・円。空欄なら標準単価）</label>
        <table className="data rounded border border-slate-200">
          <thead>
            <tr>
              <th>商品</th>
              <th className="num">引当可能</th>
              <th className="num">数量</th>
              <th className="num">単価</th>
              <th className="num">小計</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const p = byId.get(l.productId);
              const avail = p ? p.available + (ownReserved[p.id] ?? 0) : null;
              const short = p && l.quantity !== "" && avail !== null && Number(l.quantity) > avail;
              return (
                <tr key={i}>
                  <td>
                    <select
                      value={l.productId || ""}
                      onChange={(e) => update(i, { productId: Number(e.target.value), unitPrice: "" })}
                      className={`${inputCls} w-64`}
                    >
                      <option value="">商品を選択</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id} disabled={lines.some((x, j) => j !== i && x.productId === p.id)}>
                          {p.code} {p.name}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className={`num whitespace-nowrap ${avail !== null && avail <= 0 ? "font-bold text-red-600" : ""}`}>
                    {avail === null ? "—" : `${Math.max(0, avail)}${p!.unit}`}
                  </td>
                  <td className="num">
                    <input
                      type="number"
                      min={1}
                      step={1}
                      value={l.quantity}
                      onChange={(e) => update(i, { quantity: e.target.value === "" ? "" : Number(e.target.value) })}
                      className={`${inputCls} w-20 text-right`}
                    />
                    {short && <div className="mt-1 text-xs text-amber-700">引当可能数を超えています</div>}
                  </td>
                  <td className="num">
                    <input
                      type="number"
                      min={0}
                      step={1}
                      placeholder={p ? String(p.unitPrice) : ""}
                      value={l.unitPrice}
                      onChange={(e) => update(i, { unitPrice: e.target.value === "" ? "" : Number(e.target.value) })}
                      className={`${inputCls} w-24 text-right`}
                    />
                  </td>
                  <td className="num whitespace-nowrap">
                    {p && l.quantity !== "" ? `¥${(Number(l.quantity) * priceOf(l)).toLocaleString("ja-JP")}` : ""}
                  </td>
                  <td>
                    {lines.length > 1 && (
                      <button type="button" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} className="text-xs text-red-600 hover:underline">
                        削除
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="mt-2 flex items-center justify-between">
          <button
            type="button"
            onClick={() => setLines((ls) => [...ls, { productId: 0, quantity: "", unitPrice: "" }])}
            className="text-sm text-blue-700 hover:underline"
          >
            ＋ 明細を追加
          </button>
          <span className="text-sm text-slate-600">
            合計（税抜）：<b className="text-slate-900">¥{total.toLocaleString("ja-JP")}</b>
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className={labelCls}>備考</label>
          <input name="note" defaultValue={initial?.note} className={`${inputCls} w-full`} />
        </div>
        {needsReason && (
          <div>
            <label className={labelCls}>修正理由（履歴に残ります）</label>
            <input name="reason" required className={`${inputCls} w-full`} placeholder="例：顧客から数量変更の連絡" />
          </div>
        )}
      </div>

      <button disabled={pending} className="rounded bg-blue-700 px-5 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50">
        {pending ? "処理中…" : submitLabel}
      </button>
      <Result state={state} />
    </form>
  );
}
