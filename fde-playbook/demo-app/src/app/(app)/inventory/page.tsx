import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { PageTitle, Panel, Tag, inputCls, labelCls } from "@/components/ui";
import { productsWithStock } from "@/server/queries";
import { requireUser } from "@/server/session";
import { adjustAction, damageAction, receiveAction } from "../../actions";

export default async function InventoryPage() {
  const u = await requireUser();
  const products = await productsWithStock();
  const canEdit = u.role === "INVENTORY";
  const ProductSelect = () => (
    <div>
      <label className={labelCls}>商品</label>
      <select name="productId" required className={`${inputCls} w-56`}>
        {products.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}（{p.unit}）</option>)}
      </select>
    </div>
  );

  return (
    <>
      <PageTitle sub="引当可能 = 実在庫 − 引当済（確定済み・出荷準備中の注文）。実在庫は入荷・出荷・破損・棚卸の記録でのみ変わります。">在庫・入荷</PageTitle>
      <Panel className="mb-5">
        <table className="data">
          <thead>
            <tr>
              <th>コード</th><th>商品</th><th>入数</th><th className="num">実在庫</th><th className="num">引当済</th>
              <th className="num">引当可能</th><th className="num">安全在庫</th><th>状態</th><th></th>
            </tr>
          </thead>
          <tbody>
            {products.map((p) => (
              <tr key={p.id}>
                <td>{p.code}</td>
                <td className="font-medium">{p.name}</td>
                <td className="text-xs text-slate-600">{p.packSpec}</td>
                <td className="num">{p.onHand}{p.unit}</td>
                <td className="num">{p.committed}{p.unit}</td>
                <td className={`num font-bold ${p.available <= 0 ? "text-red-600" : ""}`}>{Math.max(0, p.available)}{p.unit}</td>
                <td className="num text-slate-600">{p.safetyStock}{p.unit}</td>
                <td className="space-x-1">
                  {p.gap > 0 && <Tag tone="red">欠損 {p.gap}{p.unit}</Tag>}
                  {p.available < p.safetyStock && <Tag tone="amber">安全在庫割れ</Tag>}
                </td>
                <td><Link href={`/inventory/${p.id}`} className="text-sm text-blue-700 hover:underline">在庫履歴</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-slate-500">安全在庫は早朝のダッシュボードで知らせるためだけに使います。自動発注や販売停止は行いません。</p>
      </Panel>

      {canEdit ? (
        <div className="grid grid-cols-3 gap-5">
          <Panel title="入荷登録（分納は届いた分だけ登録）">
            <ActionForm action={receiveAction} submitLabel="入荷を登録">
              <ProductSelect />
              <div><label className={labelCls}>数量</label><input name="quantity" type="number" min={1} required className={`${inputCls} w-28`} /></div>
              <div><label className={labelCls}>メモ</label><input name="reason" className={`${inputCls} w-full`} placeholder="例：第1便、仕入先〇〇" /></div>
            </ActionForm>
          </Panel>
          <Panel title="破損登録">
            <ActionForm action={damageAction} submitLabel="破損を登録" variant="danger">
              <ProductSelect />
              <div><label className={labelCls}>数量</label><input name="quantity" type="number" min={1} required className={`${inputCls} w-28`} /></div>
              <div><label className={labelCls}>理由（必須）</label><input name="reason" required className={`${inputCls} w-full`} placeholder="例：漏液" /></div>
              <p className="text-xs text-slate-600">実際の数をそのまま登録します。確定済みの注文に足りなくなった場合は、影響する注文を表示します（自動キャンセルはしません）。</p>
            </ActionForm>
          </Panel>
          <Panel title="棚卸調整">
            <ActionForm action={adjustAction} submitLabel="実棚数に合わせる" variant="secondary">
              <ProductSelect />
              <div><label className={labelCls}>実棚数</label><input name="counted" type="number" min={0} required className={`${inputCls} w-28`} /></div>
              <div><label className={labelCls}>理由（必須）</label><input name="reason" required className={`${inputCls} w-full`} placeholder="例：月末棚卸" /></div>
            </ActionForm>
          </Panel>
        </div>
      ) : (
        <p className="text-sm text-slate-500">入荷・破損・棚卸の登録は「仕入・在庫管理」の担当者が行います。</p>
      )}
    </>
  );
}
