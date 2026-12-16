// 修改前后对比（12/10 决定 01：仓库负责人看到修改前后内容再确认）

type L = { productId: number; quantity: number; unitPrice: number };
type P = { name: string; unit: string };

export function ChangeDiff({ before, after, products, compact }: { before: L[]; after: L[]; products: Map<number, P>; compact?: boolean }) {
  const ids = [...new Set([...before, ...after].map((l) => l.productId))];
  const b = new Map(before.map((l) => [l.productId, l]));
  const a = new Map(after.map((l) => [l.productId, l]));
  const rows = ids
    .map((id) => ({ id, p: products.get(id), b: b.get(id), a: a.get(id) }))
    .filter((r) => r.b?.quantity !== r.a?.quantity || r.b?.unitPrice !== r.a?.unitPrice);
  if (rows.length === 0) return compact ? <div className="text-xs text-slate-500">明細の変更なし（納期・住所・備考のみ）</div> : <p className="text-sm text-slate-600">明細の変更はありません（納期・住所・備考のみ）。</p>;
  return (
    <table className={compact ? "mt-1 text-xs" : "data"}>
      {!compact && <thead><tr><th>商品</th><th className="num">変更前</th><th></th><th className="num">変更後</th></tr></thead>}
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className={compact ? "pr-2" : ""}>{r.p?.name ?? r.id}</td>
            <td className={compact ? "pr-1 text-right" : "num"}>{r.b ? `${r.b.quantity}${r.p?.unit ?? ""}` : "—"}{r.b && r.a && r.b.unitPrice !== r.a.unitPrice ? ` @${r.b.unitPrice}` : ""}</td>
            <td className="px-1 text-slate-400">→</td>
            <td className={`${compact ? "text-right" : "num"} font-bold ${!r.a ? "text-red-700" : "text-violet-800"}`}>
              {r.a ? `${r.a.quantity}${r.p?.unit ?? ""}` : "削除"}{r.b && r.a && r.b.unitPrice !== r.a.unitPrice ? ` @${r.a.unitPrice}` : ""}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
