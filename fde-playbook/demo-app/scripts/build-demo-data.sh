#!/bin/sh
# 重新生成 demo-data/：5 个快照数据库 + CSV 导出 + 生成日志（维护者用，学习者不需要执行）
set -e
cd "$(dirname "$0")/.."
export TZ=Asia/Tokyo
OUT="$PWD/demo-data"
rm -rf "$OUT/db" "$OUT/csv"
mkdir -p "$OUT/db" "$OUT/csv" "$OUT/logs"
LOG="$OUT/logs/01_履歴データ生成.log"
: > "$LOG"
PW=$(npx tsx -e 'import("./src/lib/demo").then(m=>console.log((m.default??m).DEMO_PASSWORD))')
for s in 1-mon:2026-12-14 2-tue:2026-12-15 3-wed:2026-12-16 4-thu:2026-12-17 5-fri:2026-12-18; do
  export DATABASE_URL="file:$OUT/db/${s%%:*}.db?connection_limit=1"
  echo "===== ${s%%:*}.db（${s##*:} 朝の状態）=====" >> "$LOG"
  npx prisma db push --skip-generate > /dev/null
  npx tsx scripts/simulate-history.ts --from 2026-09-01 --to "${s##*:}" >> "$LOG" 2>&1
  for u in tanaka yamamoto souko sato suzuki nakamura; do
    NEW_PASSWORD="$PW" npx tsx scripts/db-tools.ts passwd "$u" > /dev/null
  done
  npx tsx scripts/db-tools.ts check >> "$LOG" 2>&1
done
TMP=$(mktemp -d)
DATABASE_URL="file:$OUT/db/1-mon.db?connection_limit=1" EXPORT_DIR="$TMP" npx tsx scripts/db-tools.ts export > /dev/null
mv "$TMP"/*/*.csv "$OUT/csv/"
rm -rf "$TMP"
echo "完了：$OUT"
