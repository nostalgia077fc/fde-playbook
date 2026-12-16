import { notFound } from "next/navigation";
import { fmtDate, fmtDateTime, orderNo } from "@/lib/format";
import { orderDetail } from "@/server/queries";
import { requireUser } from "@/server/session";
import { PrintButton } from "./print-button";

/** 拣货单：版本号印得足够大，发货时要输入这个数字 */
export default async function PickListPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const o = await orderDetail(Number((await params).id));
  if (!o) notFound();
  return (
    <div className="mx-auto max-w-3xl bg-white p-10 shadow print:shadow-none">
      <div className="no-print mb-6 flex justify-end"><PrintButton /></div>
      <div className="flex items-start justify-between border-b-2 border-black pb-4">
        <div>
          <h1 className="text-2xl font-bold">ピッキングリスト</h1>
          <p className="mt-1 text-sm">{orderNo(o.id)}　印刷 {fmtDateTime(new Date())}</p>
        </div>
        <div className="rounded border-4 border-black px-5 py-2 text-center">
          <div className="text-xs">版番号</div>
          <div className="text-4xl font-black">第{o.version}版</div>
        </div>
      </div>
      {o.status !== "PICKING" && (
        <p className="mt-4 border border-black p-2 text-sm font-bold">※ この注文は現在「出荷準備中」ではありません。出荷準備を開始すると版番号が変わります。</p>
      )}
      {o.needsWarehouseAck && <p className="mt-4 border-2 border-black p-2 text-sm font-bold">※ 未確認の変更があります。倉庫責任者の確認後に印刷し直してください。</p>}
      <dl className="my-6 grid grid-cols-[110px_1fr] gap-y-2 text-base">
        <dt>顧客</dt><dd className="font-bold">{o.customer.name}</dd>
        <dt>配送先</dt><dd>{o.deliveryAddress}</dd>
        <dt>希望納期</dt><dd className="font-bold">{fmtDate(o.desiredDate)}</dd>
        {o.note && (<><dt>備考</dt><dd>{o.note}</dd></>)}
      </dl>
      <table className="w-full border-collapse text-base">
        <thead><tr className="border-b-2 border-black"><th className="py-2 text-left">コード</th><th className="text-left">商品</th><th className="text-left">入数</th><th className="text-right">数量</th><th className="w-20 text-center">確認</th></tr></thead>
        <tbody>
          {o.lines.map((l) => (
            <tr key={l.id} className="border-b border-gray-400">
              <td className="py-3">{l.product.code}</td><td>{l.product.name}</td><td className="text-sm">{l.product.packSpec}</td>
              <td className="text-right text-xl font-bold">{l.quantity} {l.product.unit}</td><td className="text-center text-2xl">□</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-8 text-sm">出荷時、システムにこのリストの版番号（第{o.version}版）を入力してください。番号が合わない場合は注文が修正されています。</p>
    </div>
  );
}
