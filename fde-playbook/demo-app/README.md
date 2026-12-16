# 演示系统：東和商事 受注・在庫管理

自带 3 个多月运行数据的订单与库存管理系统，日语界面。所有企业、人员、地址和数据均为虚构。

## 启动（Docker）

```bash
docker compose up -d --build
```

打开 <http://127.0.0.1:8090>。账号 `tanaka`、`yamamoto`、`souko`、`sato`、`suzuki`、`nakamura`，密码都是 `towa-demo`，登录页上也有。不需要准备任何配置，密钥会在首次启动时随机生成。

| 想做什么 | 命令 |
|---|---|
| 查看启动日志 | `docker compose logs -f app` |
| 停止，保留数据 | `docker compose down` |
| **重置成初始数据** | `docker compose down -v`，再 `docker compose up -d` |
| 检查库存数据是否一致 | `docker compose exec app npx tsx scripts/db-tools.ts check` |
| 换端口 | 在本目录新建 `.env`，写一行 `DEMO_PORT=9000`，再启动 |

## 启动（不用 Docker）

需要 Node.js 22.13 以上。

```bash
npm ci
```

```bash
npm run demo:setup
```

```bash
npm run dev
```

打开 <http://localhost:3000>。重置数据：先停止系统，再执行 `npm run demo:setup -- --reset`。

## 迁移到另一台电脑

**有网络**：复制整个文件夹，重新启动即可。`node_modules`、`.next` 和 `.env` 不用复制。

**没有网络**：在有网络的电脑上构建并导出镜像（压缩后约 325 MB）：

```bash
docker save -o towa-demo-image.tar towa-demo:latest
```

把镜像文件和 `compose.yaml` 复制过去，在同一目录执行：

```bash
docker load -i towa-demo-image.tar
```

```bash
docker compose up -d --no-build
```

两台电脑的 CPU 架构要相同。Apple 芯片 Mac 上构建的镜像不能直接用于 Intel / AMD 电脑，这时请在目标架构的电脑上构建。

**带走自己操作过的数据**：先在旧电脑上备份并取出：

```bash
docker compose exec app npx tsx scripts/db-tools.ts backup
```

```bash
docker compose cp app:/data/backups ./my-backups
```

在新电脑启动后，把选中的备份放进去（`<文件名>` 换成实际名字），停止系统后恢复：

```bash
docker compose cp ./my-backups/<文件名> app:/data/backups/
```

```bash
docker compose stop
```

```bash
docker compose run --rm --no-deps app npx tsx scripts/db-tools.ts restore /data/backups/<文件名> --yes
```

```bash
docker compose up -d
```

## 演示数据

| 位置 | 内容 |
|---|---|
| `demo-data/db/` | 5 个 SQLite 数据库，对应周一到周五早上的状态，可以用 DB Browser for SQLite 直接打开 |
| `demo-data/csv/` | 订单、明细、商品库存、库存流水、操作履历，Excel 可直接打开（取自周一的数据库） |
| `demo-data/logs/` | 数据生成、容器启动、备份与自检、自动测试、验收剧本的实际执行日志 |

**规模**（周一版）：22 家客户、13 种商品、811 张订单、3,333 条操作履历、1,967 条库存流水。

**里面有什么情况**：缺货等待与到货后重新确认、各阶段的取消、备货中改单、分批到货、供应商欠品、托盘翻倒造成的大规模破损、月次盘点差异、员工离职交接、客户停止交易、协议价和别馆送货。

**怎么来的**：业务记录不是手写的。脚本按模拟日历逐步调用系统真实的业务函数，之后只把时间戳改成模拟时刻，所以状态、库存和履历彼此一致。业务数据是模拟的；`logs/` 是本项目实际执行命令时的输出，只去掉了本机路径和 npm 更新提示。

**日期会自动对齐**：首次启动时按今天是星期几选数据库，再整周平移日期。星期不会错位，但节假日不会跟着移动，历史里可能出现「节假日也在营业」。之后重启不再改动；放置几天后订单会陆续逾期，想恢复新鲜状态就重置。

重新生成全部数据（一般不需要）：`npm run demo:build-data`。

## 测试

在本目录执行过 `npm ci` 和 `npx prisma generate` 之后：

```bash
npm test
```

共 57 项：业务规则 22、Excel 导入 11、安全 9、并发 6、日期对齐 3、备份文件 3、验收剧本 2、1,500 步随机操作 1。测试使用单独的数据库，不影响演示数据。

## 代码地图

| 位置 | 内容 |
|---|---|
| `src/domain/rules.ts` | 状态机和权限规则，不碰数据库，建议从这里读起 |
| `src/server/orders.ts` | 订单操作，每个函数是一个事务 |
| `src/server/stock.ts`、`inventory.ts` | 库存占用、到货、破损、盘点 |
| `src/server/invariants.ts` | 库存不变式 |
| `src/app/` | 画面 |
| `tests/` | 测试 |
| `scripts/demo-init.ts`、`src/lib/demo.ts` | 演示数据载入、日期对齐、演示账号 |

代码注释中的「12/10 决定」指客户会议的日期，「R03」等编号指客户审查意见，背景见上一级目录的章节。

## 安全

- 演示密码是公开的，系统只监听 `127.0.0.1`，同一网络的其他人访问不到。**不要改成 `0.0.0.0`，不要录入真实数据。**
- 演示模式为了兼容 Safari 的本机访问，关闭了 Cookie 的 Secure 标记。用于其他用途时，去掉 `DEMO_MODE`，自行设置 `SESSION_SECRET` 和账号密码，并使用 HTTPS。
- 第三方依赖有已知漏洞提示（`npm audit`）。原项目评估为在本系统的用法下触及不到，但正式使用前应先升级。
