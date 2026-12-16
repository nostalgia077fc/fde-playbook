import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { PageTitle, Panel, StatusBadge } from "@/components/ui";
import { fmtDate, orderNo } from "@/lib/format";
import { dashboard } from "@/server/queries";
import { requireUser } from "@/server/session";

type O = { id: number; status: string; desiredDate: Date; customer: { name: string } };

function OrderList({ items, empty }: { items: O[]; empty: string }) {
  if (items.length === 0) return <p className="text-sm text-slate-500">{empty}</p>;
  return (
    <ul className="divide-y divide-slate-100 text-sm">
      {items.slice(0, 8).map((o) => (
        <li key={o.id} className="flex items-center gap-2 py-1.5">
          <Link href={`/orders/${o.id}`} className="text-blue-700 hover:underline">{orderNo(o.id)}</Link>
          <span className="flex-1 truncate">{o.customer.name}</span>
          <span className="text-xs text-slate-500">{fmtDate(o.desiredDate)}</span>
          <StatusBadge status={o.status} />
        </li>
      ))}
      {items.length > 8 && <li className="pt-1.5 text-xs text-slate-500">ほか {items.length - 8} 件</li>}
    </ul>
  );
}

function Kpi({ label, value, unit, tone, href }: { label: string; value: number; unit: string; tone: "ok" | "warn" | "bad"; href: string }) {
  const color = tone === "bad" && value > 0 ? "text-red-600" : tone === "warn" && value > 0 ? "text-amber-600" : "text-slate-900";
  return (
    <Link href={href} className="rounded-lg border border-slate-200 bg-white p-4 hover:border-blue-400">
      <div className="text-xs font-medium text-slate-600">{label}</div>
      <div className={`mt-1 text-3xl font-bold ${color}`}>{value}<span className="ml-1 text-sm font-normal text-slate-500">{unit}</span></div>
    </Link>
  );
}

export default async function DashboardPage() {
  await requireUser();
  const d = await dashboard();
  return (
    <>
      <PageTitle sub={`${fmtDate(d.today)} 時点。数字をクリックすると一覧を表示します。`}>朝のダッシュボード <AutoRefresh seconds={60} /></PageTitle>
      <div className="mb-5 grid grid-cols-5 gap-4">
        <Kpi label="本日出荷予定（未出荷）" value={d.dueToday.length} unit="件" tone="ok" href="/warehouse" />
        <Kpi label="入荷待ち" value={d.backorder.length} unit="件" tone="warn" href="/orders?status=BACKORDER" />
        <Kpi label="納期超過・未出荷" value={d.overdue.length} unit="件" tone="bad" href="/orders?status=OPEN" />
        <Kpi label="出荷準備中に変更あり" value={d.changed.length} unit="件" tone="bad" href="/warehouse" />
        <Kpi label="安全在庫を下回る商品" value={d.belowSafety.length} unit="品目" tone="warn" href="/inventory" />
      </div>

      {d.gaps.length > 0 && (
        <Panel title="要注意の注文：破損等による在庫欠損" className="mb-5 border-red-300">
          <p className="mb-2 text-sm text-red-800">
            {d.gaps.map((g) => `${g.name}：実在庫 ${g.onHand}${g.unit} ／ 引当済 ${g.committed}${g.unit}（${g.gap}${g.unit} 不足）`).join("　")}
          </p>
          <OrderList items={d.gapOrders} empty="" />
        </Panel>
      )}

      <div className="grid grid-cols-3 gap-5">
        <Panel title={`本日出荷予定（出荷済み ${d.shippedToday} 件）`}><OrderList items={d.dueToday} empty="本日納期の未出荷注文はありません。" /></Panel>
        <Panel title="納期超過・未出荷"><OrderList items={d.overdue} empty="ありません。" /></Panel>
        <Panel title="入荷待ち（再確定の順番）"><OrderList items={d.backorder} empty="ありません。" /></Panel>
        <Panel title="出荷準備中に変更あり"><OrderList items={d.changed} empty="ありません。" /></Panel>
        <Panel title="安全在庫を下回る商品" className="col-span-2">
          {d.belowSafety.length === 0 ? <p className="text-sm text-slate-500">ありません。</p> : (
            <table className="data">
              <thead><tr><th>商品</th><th className="num">引当可能</th><th className="num">安全在庫</th><th className="num">実在庫</th></tr></thead>
              <tbody>
                {d.belowSafety.map((p) => (
                  <tr key={p.id}>
                    <td><Link href={`/inventory/${p.id}`} className="text-blue-700 hover:underline">{p.name}</Link></td>
                    <td className="num font-bold text-amber-700">{Math.max(0, p.available)}{p.unit}{p.gap > 0 && <span className="ml-1 text-xs text-red-600">（欠損 {p.gap}{p.unit}）</span>}</td>
                    <td className="num">{p.safetyStock}{p.unit}</td>
                    <td className="num">{p.onHand}{p.unit}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Panel>
      </div>
    </>
  );
}
