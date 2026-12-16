import Link from "next/link";
import { notFound } from "next/navigation";
import { PageTitle, Panel, StatusBadge, Tag } from "@/components/ui";
import { MOVEMENT_LABEL, type MovementType } from "@/domain/types";
import { fmtDate, fmtDateTime, orderNo } from "@/lib/format";
import { ledger } from "@/server/queries";
import { requireUser } from "@/server/session";

export default async function LedgerPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const r = await ledger(Number((await params).id));
  if (!r) notFound();
  const { product: p, movements, reservations } = r;
  return (
    <>
      <div className="mb-1 text-sm"><Link href="/inventory" className="text-blue-700 hover:underline">← 在庫・入荷</Link></div>
      <PageTitle
        sub={`実在庫 ${p.onHand}${p.unit} ／ 引当済 ${p.committed}${p.unit} ／ 引当可能 ${Math.max(0, p.available)}${p.unit}` + (p.gap > 0 ? ` ／ 欠損 ${p.gap}${p.unit}` : "")}
      >
        {p.code} {p.name} {p.gap > 0 && <Tag tone="red">欠損 {p.gap}{p.unit}</Tag>}
      </PageTitle>
      <div className="grid grid-cols-[1fr_420px] gap-5">
        <Panel title="在庫履歴（新しい順）">
          <table className="data">
            <thead><tr><th>日時</th><th>種類</th><th className="num">変動前</th><th className="num">増減</th><th className="num">変動後</th><th>関連注文・理由</th><th>担当</th></tr></thead>
            <tbody>
              {movements.map((m) => (
                <tr key={m.id}>
                  <td className="whitespace-nowrap">{fmtDateTime(m.createdAt)}</td>
                  <td>{MOVEMENT_LABEL[m.type as MovementType]}</td>
                  <td className="num text-slate-600">{m.onHandBefore}</td>
                  <td className={`num font-bold ${m.quantity < 0 ? "text-red-600" : "text-green-700"}`}>{m.quantity > 0 ? "+" : ""}{m.quantity}</td>
                  <td className="num font-bold">{m.onHandAfter}</td>
                  <td className="text-xs">
                    {m.order && <Link className="text-blue-700 underline" href={`/orders/${m.order.id}`}>{orderNo(m.order.id)} {m.order.customer.name}</Link>}
                    {m.reason}
                  </td>
                  <td>{m.actor.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
        <Panel title={`引当中の注文（合計 ${p.committed}${p.unit}）`}>
          {reservations.length === 0 ? <p className="text-sm text-slate-500">ありません。</p> : (
            <table className="data">
              <thead><tr><th>注文</th><th>状態</th><th>希望納期</th><th className="num">数量</th></tr></thead>
              <tbody>
                {reservations.map((l) => (
                  <tr key={l.id}>
                    <td><Link className="text-blue-700 underline" href={`/orders/${l.orderId}`}>{orderNo(l.orderId)}</Link><div className="text-xs">{l.order.customer.name}</div></td>
                    <td><StatusBadge status={l.order.status} /></td>
                    <td>{fmtDate(l.order.desiredDate)}</td>
                    <td className="num">{l.quantity}{p.unit}</td>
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
