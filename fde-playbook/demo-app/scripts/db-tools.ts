// 运维工具（用法见 README.md）
//
//   npm run db:backup                 在线备份到 backups/（系统运行中也可以执行）
//   npm run db:backup -- --prune      备份后只保留最新 BACKUP_KEEP 份定期备份（默认 14）
//   npm run db:restore -- <文件> --yes 用备份覆盖当前数据库（必须先停止系统）
//   npm run db:export                 导出 CSV（Excel 可直接打开）到 exports/
//   npm run db:check                  库存自检（已占用、实物、流水是否一致）
//   NEW_PASSWORD=... npm run db:passwd -- <ログインID>   重置某个员工的密码（一期没有账号管理画面）

import { copyFileSync, existsSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { db } from "../src/server/db";
import { checkInvariants } from "../src/server/invariants";
import { backupDb, backupStamp, regularBackups } from "../src/server/maintenance";
import { hashPassword } from "../src/server/password";

const stamp = backupStamp;

/** DATABASE_URL="file:./dev.db?..." → prisma/dev.db 的绝对路径（相对路径以 prisma/ 为基准） */
function dbFile(): string {
  const url = process.env.DATABASE_URL ?? "";
  const m = url.match(/^file:([^?]+)/);
  if (!m) throw new Error("SQLite の DATABASE_URL ではありません");
  return path.resolve("prisma", m[1]);
}

async function backup(prune: boolean) {
  const out = await backupDb();
  console.log(`バックアップを作成しました：${out}`);
  if (!prune) return;
  // 定期备份（towa-YYYYMMDD-HHMM.db）只保留最新 BACKUP_KEEP 份；初始化前等带标签的备份不动
  const keep = Number(process.env.BACKUP_KEEP ?? 14);
  const dir = path.dirname(out);
  const regular = regularBackups(readdirSync(dir));
  for (const f of regular.slice(0, Math.max(0, regular.length - keep))) {
    unlinkSync(path.join(dir, f));
    console.log(`古いバックアップを削除しました：${f}`);
  }
}

function restore(file: string | undefined, yes: boolean) {
  if (!file || !existsSync(file)) throw new Error("復元するバックアップファイルを指定してください");
  const target = dbFile();
  if (!yes) {
    console.log(`現在のデータベース ${target} を ${file} で上書きします。`);
    console.log("システムを停止してから、--yes を付けて再実行してください。");
    process.exitCode = 1;
    return;
  }
  if (existsSync(target)) {
    const keep = `${target}.before-restore-${stamp()}`;
    copyFileSync(target, keep); // 万一のため、上書き前のデータも残す
    console.log(`上書き前のデータを保存しました：${keep}`);
  }
  copyFileSync(file, target);
  console.log(`復元しました：${file} → ${target}`);
}

function csv(rows: (string | number | null | undefined)[][]): string {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + rows.map((r) => r.map(esc).join(",")).join("\r\n") + "\r\n"; // BOM：Excel で文字化けしない
}

const jst = (d: Date | null) => (d ? new Date(d.getTime() + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ") : "");

async function exportCsv() {
  const dir = path.resolve(process.env.EXPORT_DIR ?? "exports", stamp());
  mkdirSync(dir, { recursive: true });
  const products = await db.product.findMany({ orderBy: { code: "asc" } });
  writeFileSync(path.join(dir, "商品在庫.csv"), csv([
    ["商品コード", "商品名", "単位", "入数", "単価(税抜)", "安全在庫", "実在庫", "引当済", "引当可能(内部値)"],
    ...products.map((p) => [p.code, p.name, p.unit, p.packSpec, p.unitPrice, p.safetyStock, p.onHand, p.committed, p.onHand - p.committed]),
  ]));
  const orders = await db.order.findMany({ include: { customer: true, assignee: true, lines: { include: { product: true } } }, orderBy: { id: "asc" } });
  writeFileSync(path.join(dir, "受注.csv"), csv([
    ["受注番号", "状態", "顧客コード", "顧客名", "配送先", "希望納期", "担当", "版", "倉庫確認待ち", "備考", "登録日時", "出荷日時"],
    ...orders.map((o) => [`J-${String(o.id).padStart(5, "0")}`, o.status, o.customer.code, o.customer.name, o.deliveryAddress, jst(o.desiredDate).slice(0, 10), o.assignee.name, o.version, o.needsWarehouseAck ? "要" : "", o.note, jst(o.createdAt), jst(o.shippedAt)]),
  ]));
  writeFileSync(path.join(dir, "受注明細.csv"), csv([
    ["受注番号", "商品コード", "商品名", "数量", "単価(税抜)", "金額(税抜)"],
    ...orders.flatMap((o) => o.lines.map((l) => [`J-${String(o.id).padStart(5, "0")}`, l.product.code, l.product.name, l.quantity, l.unitPrice, l.quantity * l.unitPrice])),
  ]));
  const moves = await db.stockMovement.findMany({ include: { product: true, actor: true }, orderBy: { id: "asc" } });
  writeFileSync(path.join(dir, "在庫履歴.csv"), csv([
    ["日時", "商品コード", "商品名", "種類", "変動前", "増減", "変動後", "受注番号", "理由", "担当"],
    ...moves.map((m) => [jst(m.createdAt), m.product.code, m.product.name, m.type, m.onHandBefore, m.quantity, m.onHandAfter, m.orderId ? `J-${String(m.orderId).padStart(5, "0")}` : "", m.reason, m.actor.name]),
  ]));
  const events = await db.orderEvent.findMany({ include: { actor: true }, orderBy: { id: "asc" } });
  writeFileSync(path.join(dir, "操作履歴.csv"), csv([
    ["日時", "受注番号", "版", "操作", "変更前状態", "変更後状態", "理由", "担当", "詳細(JSON)"],
    ...events.map((e) => [jst(e.createdAt), `J-${String(e.orderId).padStart(5, "0")}`, e.version, e.type, e.fromStatus, e.toStatus, e.reason, e.actor.name, e.detail]),
  ]));
  console.log(`CSV を出力しました：${dir}`);
}

async function check() {
  const v = await checkInvariants();
  if (v.length === 0) {
    console.log("在庫自己点検：異常なし（引当済＝注文合計、実在庫＝在庫履歴の合計、履歴の前後数量が連続）");
    const gaps = await db.product.findMany();
    for (const p of gaps.filter((x) => x.committed > x.onHand)) {
      console.log(`  ※ 業務上の注意：${p.code} ${p.name} 実在庫 ${p.onHand} < 引当済 ${p.committed}（欠損 ${p.committed - p.onHand}）`);
    }
  } else {
    console.log(`在庫自己点検：異常 ${v.length} 件`);
    for (const x of v) console.log(`  [${x.code}] ${x.message}`);
    process.exitCode = 1;
  }
}

/** 只改一个账号的密码，不动其他数据。新密码从环境变量读，避免出现在命令参数里 */
async function passwd(loginId: string | undefined) {
  const pw = process.env.NEW_PASSWORD ?? "";
  if (!loginId) throw new Error("ログインIDを指定してください：NEW_PASSWORD=... npm run db:passwd -- <ログインID>");
  if (pw.length < 8) throw new Error("NEW_PASSWORD に8文字以上の新しいパスワードを設定してください");
  const user = await db.user.findUnique({ where: { loginId } });
  if (!user) throw new Error(`ログインID「${loginId}」は存在しません`);
  await db.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(pw) } });
  console.log(`${user.name}（${loginId}）のパスワードを変更しました。`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "backup") await backup(rest.includes("--prune"));
  else if (cmd === "restore") restore(rest.find((a) => !a.startsWith("--")), rest.includes("--yes"));
  else if (cmd === "export") await exportCsv();
  else if (cmd === "check") await check();
  else if (cmd === "passwd") await passwd(rest.find((a) => !a.startsWith("--")));
  else throw new Error("backup | restore | export | check | passwd");
}

main().finally(() => db.$disconnect());
