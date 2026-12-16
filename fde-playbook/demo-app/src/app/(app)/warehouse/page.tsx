import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { AutoRefresh } from "@/components/AutoRefresh";
import { ChangeDiff } from "@/components/ChangeDiff";
import { PageTitle, Tag, inputCls } from "@/components/ui";
import { canDo } from "@/domain/rules";
import { fmtDate, isOverdue, orderNo, todayJst } from "@/lib/format";
import { productsWithStock, warehouseBoard } from "@/server/queries";
import { requireUser } from "@/server/session";
import { ackChangeAction, shipAction, startPickingAction } from "../../actions";

type Card = Awaited<ReturnType<typeof warehouseBoard>>[number];

export default async function WarehousePage() {
  const u = await requireUser();
  const [orders, products] = await Promise.all([warehouseBoard(), productsWithStock()]);
  const pmap = new Map(products.map((p) => [p.id, p]));
  const today = todayJst();
  const todo = orders.filter((o) => o.status === "CONFIRMED" && !o.needsWarehouseAck);
  const picking = orders.filter((o) => o.status === "PICKING" && !o.needsWarehouseAck);
  const attention = orders.filter((o) => o.needsWarehouseAck);

  const Column = ({ title, hint, tone, items, render }: { title: string; hint: string; tone: string; items: Card[]; render: (o: Card) => React.ReactNode }) => (
    <section className="flex min-h-[60vh] flex-col rounded-lg bg-slate-200/60 p-3">
      <h2 className={`mb-1 flex items-center justify-between rounded px-2 py-1 text-sm font-bold text-white ${tone}`}>
        <span>{title}</span><span className="rounded bg-white/25 px-2">{items.length}</span>
      </h2>
      <p className="mb-3 px-1 text-xs text-slate-600">{hint}</p>
      <div className="space-y-3">{items.map((o) => <div key={o.id}>{render(o)}</div>)}</div>
    </section>
  );

  const Head = ({ o }: { o: Card }) => {
    const overdue = isOverdue(o, today);
    const isToday = o.desiredDate.getTime() === today.getTime();
    return (
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <Link href={`/orders/${o.id}`} className="text-xs text-blue-700 hover:underline">{orderNo(o.id)}</Link>
          <div className="text-base font-bold leading-tight">{o.customer.name}</div>
        </div>
        <div className="text-right">
          <div className={`text-lg font-bold leading-tight ${overdue ? "text-red-600" : isToday ? "text-blue-800" : ""}`}>{fmtDate(o.desiredDate)}</div>
          {overdue ? <Tag tone="red">納期超過</Tag> : isToday ? <Tag tone="slate">本日</Tag> : null}
        </div>
      </div>
    );
  };

  const Lines = ({ o }: { o: Card }) => (
    <ul className="mb-2 space-y-0.5 text-sm">
      {o.lines.map((l) => (
        <li key={l.id} className="flex justify-between"><span>{l.product.name}</span><b>{l.quantity}{l.product.unit}</b></li>
      ))}
    </ul>
  );

  return (
    <>
      <PageTitle sub="出荷はピッキングリストに印刷された版番号を入力して行います。注文が修正されると版番号が変わり、古いリストでは出荷できません。">
        倉庫ボード <AutoRefresh />
      </PageTitle>
      <div className="grid grid-cols-3 gap-4">
        <Column
          title="出荷指示（確定済み）"
          hint="希望納期の早い順。出荷準備を開始してリストを印刷します。"
          tone="bg-blue-700"
          items={todo}
          render={(o) => (
            <div className="rounded-md border border-slate-200 bg-white p-3 shadow-sm">
              <Head o={o} />
              <Lines o={o} />
              {canDo(u.role, "startPicking") && (
                <ActionForm action={startPickingAction} hidden={{ orderId: o.id, version: o.version }} submitLabel="出荷準備を開始" />
              )}
            </div>
          )}
        />
        <Column
          title="出荷準備中"
          hint="ピッキング後、リストの版番号を入力して出荷します。"
          tone="bg-violet-700"
          items={picking}
          render={(o) => (
            <div className="rounded-md border border-slate-200 bg-white p-3 shadow-sm">
              <Head o={o} />
              <Lines o={o} />
              <div className="mb-2 flex items-center justify-end text-xs">
                <Link href={`/warehouse/${o.id}/print`} target="_blank" className="text-blue-700 hover:underline">ピッキングリスト印刷</Link>
              </div>
              {canDo(u.role, "ship") && (
                <ActionForm action={shipAction} hidden={{ orderId: o.id }} submitLabel="出荷" inline>
                  <p className="w-full text-xs text-slate-700">お手元のピッキングリストに記載されている版番号を入力してください。</p>
                  <label className="text-xs text-slate-600">
                    版番号
                    <input name="pickListVersion" inputMode="numeric" required className={`${inputCls} ml-2 w-16 text-right`} />
                  </label>
                </ActionForm>
              )}
            </div>
          )}
        />
        <Column
          title="要確認（変更・キャンセル）"
          hint="出荷準備中に修正・キャンセル・入荷待ちへ戻された注文です。確認するまで出荷できません。"
          tone="bg-red-600"
          items={attention}
          render={(o) => (
            <div className="rounded-md border-2 border-red-300 bg-white p-3 shadow-sm">
              <Head o={o} />
              <div className="mb-2"><Tag tone="red">出荷停止中</Tag></div>
              {o.status === "CANCELLED" ? (
                <p className="mb-2 rounded bg-red-50 px-2 py-1.5 text-sm font-bold text-red-800">キャンセルされました。ピッキング済みの商品を棚に戻してください。</p>
              ) : o.status !== "PICKING" ? (
                <div className="mb-2">
                  <p className="rounded bg-red-50 px-2 py-1.5 text-sm font-bold text-red-800">
                    顧客都合で「入荷待ち」に戻りました。ピッキング済みの商品を棚に戻してください。
                  </p>
                  <Lines o={o} />
                </div>
              ) : (
                <div className="mb-2">
                  <p className="mb-1 text-xs font-bold text-violet-800">修正内容（変更前 → 変更後）</p>
                  {o.change && <ChangeDiff before={o.change.before} after={o.change.after} products={pmap} compact />}
                  <p className="mt-2 text-xs text-slate-600">確認後、リストを印刷し直してください（版番号が変わります）。</p>
                </div>
              )}
              {canDo(u.role, "ackChange") ? (
                <ActionForm
                  action={ackChangeAction}
                  hidden={{ orderId: o.id, version: o.version }}
                  submitLabel={o.status === "PICKING" ? "実物を確認した" : "棚戻し完了"}
                  variant="danger"
                />
              ) : (
                <p className="text-xs text-slate-500">倉庫責任者の確認が必要です。</p>
              )}
            </div>
          )}
        />
      </div>
    </>
  );
}
