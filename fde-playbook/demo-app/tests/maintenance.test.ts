// 备份文件的命名与保留顺序。12/16 迁移演练发现：同一分钟内备份两次会因文件重名报错。

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backupDb, regularBackups } from "@/server/maintenance";

describe("备份文件", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "towa-backup-"));
    vi.stubEnv("BACKUP_DIR", dir);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-16T16:33:00+09:00") });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("同一分钟内连续备份：每次都生成新文件，不报错也不覆盖", async () => {
    const files = [await backupDb(), await backupDb(), await backupDb(), await backupDb("before-reset"), await backupDb("before-reset")];
    expect(files.map((f) => path.basename(f))).toEqual([
      "towa-20261216-1633.db",
      "towa-20261216-1633-2.db",
      "towa-20261216-1633-3.db",
      "towa-20261216-1633-before-reset.db",
      "towa-20261216-1633-before-reset-2.db",
    ]);
    expect(files.every((f) => existsSync(f))).toBe(true);
  });

  it("旧文件被清理后不重用它的序号，否则新备份会被当成最旧的", async () => {
    const first = await backupDb();
    await backupDb();
    rmSync(first);
    expect(path.basename(await backupDb())).toBe("towa-20261216-1633-3.db");
  });

  it("清理用的排序：按时间和序号从旧到新，不包含带标签的备份", () => {
    expect(
      regularBackups([
        "towa-20261216-1633-10.db",
        "towa-20261216-1634.db",
        "towa-20261216-1633-before-reset.db",
        "towa-20261216-1633-2.db",
        "towa-20261216-1633.db",
        "history.db",
      ]),
    ).toEqual(["towa-20261216-1633.db", "towa-20261216-1633-2.db", "towa-20261216-1633-10.db", "towa-20261216-1634.db"]);
  });
});
