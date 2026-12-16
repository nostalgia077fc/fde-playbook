#!/bin/sh
# 定时备份（compose.yaml 的 backup 服务）：启动后立即备份一次，之后每 BACKUP_INTERVAL_HOURS 小时一次。
# 备份失败不退出循环，只在日志里报错，下一轮继续。
INTERVAL_HOURS="${BACKUP_INTERVAL_HOURS:-24}"
while true; do
  if npx tsx scripts/db-tools.ts backup --prune; then
    echo "[backup] OK $(date '+%Y-%m-%d %H:%M:%S %Z')"
  else
    echo "[backup] FAILED $(date '+%Y-%m-%d %H:%M:%S %Z')" >&2
  fi
  sleep $((INTERVAL_HOURS * 3600))
done
