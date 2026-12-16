import Link from "next/link";
import { canDo } from "@/domain/rules";
import { ORDER_STATUS_LABEL, ORDER_STATUSES, type OrderStatus } from "@/domain/types";
import { PageTitle, StatusBadge, Tag } from "@/components/ui";
import { fmtDate, fmtDateTime, isOverdue, orderNo, todayJst, yen } from "@/lib/format";
import { gapProductIds, listOrders } from "@/server/queries";
import { requireUser } from "@/server/session";

type Filter = OrderStatus | "OPEN" | "ALL";
const TABS: [Filter, string][] = [
  ["OPEN", "未出荷すべて"],
  ...ORDER_STATUSES.map((s) => [s, ORDER_STATUS_LABEL[s]] as [Filter, string]),
  ["ALL", "すべて"],
];

export default async function OrdersPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const u = await requireUser();
  const sp = await searchParams;
  const filter = (TABS.find(([k]) => k === sp.status)?.[0] ?? "OPEN") as Filter;
  const [orders, gapIds] = await Promise.all([listOrders(filter === "ALL" ? undefined : filter), gapProductIds()]);
  const today = todayJst();

  return (
    <>
      <div className="flex items-start justify-between">
        <PageTitle sub={filter === "BACKORDER" ? "希望納期の早い順、同じ日は登録の早い順に並んでいます。入荷後、上から順に再確定してください。" : undefined}>
          受注一覧
        </PageTitle>
        {canDo(u.role, "create") && (
          <Link href="/orders/new" className="rounded bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800">
            ＋ 新規受注
          </Link>
        )}
      </div>

      <div className="mb-3 flex flex-wrap gap-1">
        {TABS.map(([k, label]) => (
          <Link
            key={k}
            href={`/orders?status=${k}`}
            className={`rounded-full border px-3 py-1 text-sm ${k === filter ? "border-[#17263B] bg-[#17263B] text-white" : "border-slate-300 bg-white hover:bg-slate-50"}`}
          >
            {label}
          </Link>
        ))}
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <table className="data">
          <thead>
            <tr>
              <th>受注番号</th>
              <th>状態</th>
              <th>顧客</th>
              <th>希望納期</th>
              <th>明細</th>
              <th className="num">金額（税抜）</th>
              <th>担当</th>
              <th>更新</th>
            </tr>
          </thead>
          <tbody>
            {orders.length === 0 && (
              <tr><td colSpan={8} className="py-8 text-center text-slate-500">該当する注文はありません。</td></tr>
            )}
            {orders.map((o) => {
              const hasGap = (o.status === "CONFIRMED" || o.status === "PICKING") && o.lines.some((l) => gapIds.has(l.productId));
              return (
                <tr key={o.id} className="hover:bg-slate-50">
                  <td><Link className="font-medium text-blue-700 underline" href={`/orders/${o.id}`}>{orderNo(o.id)}</Link></td>
                  <td className="space-x-1">
                    <StatusBadge status={o.status} />
                    {o.needsWarehouseAck && <Tag tone="violet">倉庫確認待ち</Tag>}
                    {hasGap && <Tag tone="red">在庫欠損</Tag>}
                  </td>
                  <td>{o.customer.name}</td>
                  <td className="whitespace-nowrap">
                    {fmtDate(o.desiredDate)} {isOverdue(o, today) && <Tag tone="red">納期超過</Tag>}
                  </td>
                  <td className="text-xs text-slate-700">
                    {o.lines.map((l) => `${l.product.name} ${l.quantity}${l.product.unit}`).join("、")}
                  </td>
                  <td className="num">{yen(o.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0))}</td>
                  <td>{o.assignee.name}</td>
                  <td className="whitespace-nowrap text-xs text-slate-500">{fmtDateTime(o.updatedAt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
