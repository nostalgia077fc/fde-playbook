// 小型显示组件（服务端组件，无状态）

import { ORDER_STATUS_LABEL, type OrderStatus } from "@/domain/types";

const STATUS_STYLE: Record<OrderStatus, string> = {
  PENDING: "bg-slate-100 text-slate-700 border-slate-300",
  BACKORDER: "bg-amber-100 text-amber-900 border-amber-300",
  CONFIRMED: "bg-blue-100 text-blue-900 border-blue-300",
  PICKING: "bg-violet-100 text-violet-900 border-violet-300",
  SHIPPED: "bg-green-100 text-green-900 border-green-300",
  CANCELLED: "bg-slate-200 text-slate-500 border-slate-300 line-through",
};

export function StatusBadge({ status }: { status: string }) {
  const s = status as OrderStatus;
  return (
    <span className={`inline-block whitespace-nowrap rounded border px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[s]}`}>
      {ORDER_STATUS_LABEL[s]}
    </span>
  );
}

export function Tag({ tone, children }: { tone: "red" | "amber" | "violet" | "slate"; children: React.ReactNode }) {
  const t = {
    red: "bg-red-600 text-white",
    amber: "bg-amber-500 text-white",
    violet: "bg-violet-600 text-white",
    slate: "bg-slate-500 text-white",
  }[tone];
  return <span className={`inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-bold ${t}`}>{children}</span>;
}

export function PageTitle({ children, sub }: { children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="mb-5">
      <h1 className="text-xl font-bold text-slate-900">{children}</h1>
      {sub && <p className="mt-1 text-sm text-slate-600">{sub}</p>}
    </div>
  );
}

export function Panel({ title, children, className }: { title?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg border border-slate-200 bg-white p-4 ${className ?? ""}`}>
      {title && <h2 className="mb-3 text-sm font-bold text-slate-700">{title}</h2>}
      {children}
    </section>
  );
}

export const inputCls = "rounded border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-600 focus:outline-none";
export const labelCls = "block text-xs font-medium text-slate-600 mb-1";
