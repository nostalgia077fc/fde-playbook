#!/bin/sh
# 容器启动：密钥 → 演示数据（仅首次）→ 表结构同步 → 启动服务
set -e
mkdir -p /data/backups
# 密钥不随包分发：首次启动时随机生成，保存在数据卷里，重启后继续使用
if [ -z "$SESSION_SECRET" ]; then
  if [ ! -s /data/session-secret ]; then
    (umask 077; node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))' > /data/session-secret)
  fi
  SESSION_SECRET=$(cat /data/session-secret)
  export SESSION_SECRET
fi
if [ "$DEMO_MODE" = "1" ]; then npx tsx scripts/demo-init.ts; fi
npx prisma db push --skip-generate
exec npx next start -p "${PORT:-3000}"
