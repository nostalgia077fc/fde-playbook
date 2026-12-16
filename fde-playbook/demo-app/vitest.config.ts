import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    env: { DATABASE_URL: "file:./test.db?connection_limit=1" },
    globalSetup: ["tests/global-setup.ts"],
    fileParallelism: false, // 所有测试共用一个 SQLite 文件
    testTimeout: 60_000,
  },
});
