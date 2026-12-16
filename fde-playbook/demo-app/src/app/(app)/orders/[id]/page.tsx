import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/ActionForm";
import { ChangeDiff } from "@/components/ChangeDiff";
import { OrderForm } from "@/components/OrderForm";
import { PageTitle, Panel, StatusBadge, Tag, inputCls, labelCls } from "@/components/ui";
import { canDo, canTransition, reserves } from "@/domain/rules";
import { ORDER_STATUS_LABEL, type OrderStatus } from "@/domain/types";
import { fmtDate, fmtDateTime, isOverdue, orderNo, toDateInput, yen } from "@/lib/format";
import { db } from "@/server/db";
import { gapProductIds, orderDetail, productsWithStock } from "@/server/queries";
import { requireUser } from "@/server/session";
import {
  ackChangeAction,
  cancelOrderAction,
  confirmOrderAction,
  modifyOrderAction,
  startPickingAction,
  toBackorderAction,
} from "../../../actions";

const EVENT_LABEL: Record<string, string> = {
  CREATED: "登録",
  CONFIRMED: "確定（在庫引当）",
  BACKORDERED: "入荷待ち",
  MODIFIED: "修正",
  CANCELLED: "キャンセル",
  PICKING_STARTED: "出荷準備開始",
  CHANGE_ACKED: "倉庫責任者が変更を確認",
  SHIPPED: "出荷",
};

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const u = await requireUser();
  const o = await orderDetail(Number((await params).id));
  if (!o) notFound();
  const status = o.status as OrderStatus;
  const [customers, products, gapIds] = await Promise.all([db.customer.findMany(), productsWithStock(), gapProductIds()]);
  const pname = new Map(products.map((p) => [p.id, p]));
  const hidden = { orderId: o.id, version: o.version };
  const total = o.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
  const gapLines = reserves(status) ? o.lines.filter((l) => gapIds.has(l.productId)) : [];
  // 12/11 决定：仓库人员必须看纸上的版本号，所以仓库角色在画面上看不到最新版本号
  const showVersion = u.role !== "WAREHOUSE" && u.role !== "WAREHOUSE_LEAD";
  const can = (a: Parameters<typeof canDo>[1]) => canDo(u.role, a) && (a === "create" || canTransition(a, status));

  return (
    <>
      <div className="mb-1 text-sm"><Link href="/orders" className="text-blue-700 hover:underline">← 受注一覧</Link></div>
      <PageTitle>
        <span className="mr-3">{orderNo(o.id)}</span>
        <StatusBadge status={o.status} />
        {showVersion && <span className="ml-3 text-sm font-normal text-slate-500">第{o.version}版</span>}
        {o.needsWarehouseAck && <span className="ml-2"><Tag tone="violet">倉庫確認待ち（出荷停止中）</Tag></span>}
      </PageTitle>

      {gapLines.length > 0 && (
        <div className="mb-4 rounded border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900">
          <b>在庫欠損の影響があります：</b>
          {gapLines.map((l) => `${l.product.name}（実在庫 ${l.product.onHand}${l.product.unit} ／ 引当合計 ${l.product.committed}${l.product.unit}）`).join("、")}。
          顧客と相談のうえ、必要なら「入荷待ちに戻す」を行ってください。
        </div>
      )}

      <div className="grid grid-cols-[1fr_380px] gap-5">
        <div className="space-y-5">
          <Panel title="受注内容">
            <dl className="mb-4 grid grid-cols-[100px_1fr_100px_1fr] gap-y-2 text-sm">
              <dt className="text-slate-500">顧客</dt><dd>{o.customer.name}</dd>
              <dt className="text-slate-500">希望納期</dt>
              <dd>{fmtDate(o.desiredDate)} {isOverdue(o) && <Tag tone="red">納期超過</Tag>}</dd>
              <dt className="text-slate-500">配送先</dt><dd>{o.deliveryAddress}</dd>
              <dt className="text-slate-500">担当</dt><dd>{o.assignee.name}</dd>
              <dt className="text-slate-500">備考</dt><dd className="col-span-3">{o.note || "—"}</dd>
            </dl>
            <table className="data">
              <thead><tr><th>商品</th><th className="num">数量</th><th className="num">単価（税抜）</th><th className="num">小計</th></tr></thead>
              <tbody>
                {o.lines.map((l) => (
                  <tr key={l.id}>
                    <td>{l.product.code} {l.product.name}</td>
                    <td className="num">{l.quantity}{l.product.unit}</td>
                    <td className="num">{yen(l.unitPrice)}{l.unitPrice !== l.product.unitPrice && <span className="ml-1 text-xs text-amber-700">（標準 {yen(l.product.unitPrice)}）</span>}</td>
                    <td className="num">{yen(l.quantity * l.unitPrice)}</td>
                  </tr>
                ))}
                <tr><td colSpan={3} className="num font-bold">合計（税抜）</td><td className="num font-bold">{yen(total)}</td></tr>
              </tbody>
            </table>
          </Panel>

          {o.change && (
            <Panel title="倉庫責任者の確認待ちの変更">
              <ChangeDiff before={o.change.before} after={o.change.after} products={pname} />
            </Panel>
          )}

          {can("modify") && (
            <Panel title="受注を修正する">
              <OrderForm
                action={modifyOrderAction}
                customers={customers}
                products={products}
                ownReserved={reserves(status) ? Object.fromEntries(o.lines.map((l) => [l.productId, l.quantity])) : {}}
                initial={{
                  orderId: o.id,
                  version: o.version,
                  customerId: o.customerId,
                  desiredDate: toDateInput(o.desiredDate),
                  deliveryAddress: o.deliveryAddress,
                  note: o.note,
                  lines: o.lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitPrice: l.unitPrice })),
                }}
                submitLabel="修正を保存"
                needsReason
                warning={status === "PICKING" ? "出荷準備中の注文です。修正するとすぐに出荷が止まり、倉庫責任者が変更内容を確認するまで出荷できません。" : undefined}
              />
            </Panel>
          )}
        </div>

        <div className="space-y-5">
          <Panel title="操作">
            <div className="space-y-4">
              {can("confirm") && (
                <ActionForm action={confirmOrderAction} hidden={hidden} submitLabel="確定する（在庫を引き当てる）">
                  <p className="text-xs text-slate-600">全明細の在庫が足りる場合のみ引き当てます。1つでも足りなければ「入荷待ち」になります。</p>
                </ActionForm>
              )}
              {can("toBackorder") && (
                <ActionForm action={toBackorderAction} hidden={hidden} submitLabel="入荷待ちに戻す" variant="secondary">
                  <div>
                    <label className={labelCls}>理由（必須）</label>
                    <input name="reason" required className={`${inputCls} w-full`} placeholder="例：顧客と相談、納期延期で合意" />
                  </div>
                  {status === "PICKING" && <p className="text-xs text-violet-800">出荷準備中のため、倉庫にピッキング済み商品の棚戻しが指示されます。</p>}
                </ActionForm>
              )}
              {can("startPicking") && <ActionForm action={startPickingAction} hidden={hidden} submitLabel="出荷準備を開始" />}
              {can("ackChange") && o.needsWarehouseAck && (
                <ActionForm action={ackChangeAction} hidden={hidden} submitLabel={status === "PICKING" ? "変更内容を確認した" : "棚戻し完了を確認"} />
              )}
              {can("cancel") && (
                <ActionForm
                  action={cancelOrderAction}
                  hidden={hidden}
                  submitLabel="キャンセルする"
                  variant="danger"
                  confirm={`${orderNo(o.id)} をキャンセルします。よろしいですか？`}
                >
                  <div>
                    <label className={labelCls}>理由</label>
                    <input name="reason" className={`${inputCls} w-full`} />
                  </div>
                  {status === "PICKING" && <p className="text-xs text-violet-800">出荷準備中のため、倉庫に商品を棚へ戻すよう通知されます。</p>}
                </ActionForm>
              )}
              {(status === "PICKING" || status === "CONFIRMED") && (
                <Link href={`/warehouse/${o.id}/print`} className="block text-sm text-blue-700 hover:underline">ピッキングリストを表示</Link>
              )}
              {status === "SHIPPED" && <p className="text-sm text-slate-600">出荷済みの注文は修正・キャンセルできません。</p>}
            </div>
          </Panel>

          <Panel title="操作履歴">
            <ol className="space-y-3 text-sm">
              {o.events.slice().reverse().map((e) => {
                const d = JSON.parse(e.detail) as { before?: { productId: number; quantity: number; unitPrice: number }[]; after?: { productId: number; quantity: number; unitPrice: number }[] };
                return (
                  <li key={e.id} className="border-l-2 border-slate-200 pl-3">
                    <div className="text-xs text-slate-500">{fmtDateTime(e.createdAt)}{showVersion && `・第${e.version}版`}・{e.actor.name}</div>
                    <div className="font-medium">
                      {EVENT_LABEL[e.type] ?? e.type}
                      {e.fromStatus && e.fromStatus !== e.toStatus && (
                        <span className="ml-1 text-xs font-normal text-slate-500">
                          {ORDER_STATUS_LABEL[e.fromStatus as OrderStatus]} → {ORDER_STATUS_LABEL[e.toStatus as OrderStatus]}
                        </span>
                      )}
                    </div>
                    {e.reason && <div className="text-xs text-slate-700">理由：{e.reason}</div>}
                    {d.before && d.after && <ChangeDiff before={d.before} after={d.after} products={pname} compact />}
                  </li>
                );
              })}
            </ol>
          </Panel>
        </div>
      </div>
    </>
  );
}
