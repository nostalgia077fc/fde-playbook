# 東和商事 受注・在庫管理 —— 单容器部署（Next.js + SQLite）
#
# 数据库文件放在 /data，部署时必须挂载持久卷，否则容器重建后数据会丢失。
# SESSION_SECRET 未设置时，首次启动自动生成并保存在 /data/session-secret。
# 使用方法见 README.md

FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npx prisma generate && npm run build
# 构建完成后去掉开发依赖（测试框架、lint 等），运行镜像里只留运行时需要的包
RUN npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=3000 \
    DATABASE_URL="file:/data/towa.db?connection_limit=1" \
    BACKUP_DIR=/data/backups \
    EXPORT_DIR=/data/exports
# 运维脚本（备份・导出・自检・导入）在容器内用 tsx 执行，prisma CLI 用于启动时同步表结构，两者属于运行时依赖
COPY --from=build /app /app
RUN mkdir -p /data && chmod +x scripts/docker-start.sh
VOLUME ["/data"]
EXPOSE 3000
CMD ["scripts/docker-start.sh"]
