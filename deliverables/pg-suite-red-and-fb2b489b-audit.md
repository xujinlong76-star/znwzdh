# PG 跨方言套件长期红根因静态分析 + fb2b489b 迁移 PG 兼容性审计

- 取证时点：HEAD `d475ab28`（`git rev-parse --short HEAD`）；fb2b489b 为 3 次提交前（`git log --oneline -8`）
- 作者：存储算法师；只读分析，未改任何源码/迁移/脚本，未 commit/push
- **本机无 `NAVHUB_TEST_DATABASE_URL`（实测 NOT SET）；本文所有 PG 行为均为静态推断，未跑过真库，不得当作真库结论**

## 1. 静态检查实测（跑过的）

```
$ node scripts/check-pg-suite.mjs
[pg-prepush] ✓ 静态接线检查通过（e2e 清单 / runRollup dialect / JobRunner 复用）
[pg-prepush] ⚠️ 真 PG 未跑（SKIP）：未设置 NAVHUB_TEST_DATABASE_URL...
CHECK_EXIT=0
```
磁盘 e2e 4 个，入口登记 4 个，逐字一致：
```
llm-quota-reservation-pg.e2e.test.ts / pg-dialect.e2e.test.ts
pg-null-site-idempotency.e2e.test.ts / rollup-pg.e2e.test.ts
```
结论：**排除「清单漏登记」假设**（fb2b489b 新增的 e2e 已正确登记在 run-pg-suite.mjs:185）。

## 2. 根因假设分级表（按证据强度排序）

| 级别 | 假设 | 证据（文件:行号，取证 HEAD=d475ab28） | 性质 |
|---|---|---|---|
| H1（环境/前置，证据最强） | `pnpm test:pg:suite` 在跑任何测试前就红：pg_trgm 预装或冷启动预建失败 | `scripts/run-pg-suite.mjs:36-58` 无 URL 直接 exit 1；:66-113 `ensurePgTrgmInPublic` 校验 extnamespace=public 与 gin_trgm_ops 存在，失败 :119-129 exit 1；:148-162 `ensureColdStartSchema` 用 openDb 预建 DDL/迁移，失败 :163-174 exit 1。CI 红在 `Run pnpm test:pg:suite`（gates.json 自述），因此**任何前置 exit 1 都表现为该步红** | 静态强证据；具体是哪一道需 CI 日志确认 |
| H2（方言/冷启动竞态） | 三个 e2e 并行建表撞 `pg_type_typname_nsp_index`（42P07/42710） | run-pg-suite.mjs:132-146 注释记录实测：12 路并发 5/5 轮 11/12 撞键、5 路建 _schema_migrations 10/10 撞键；修法即 :148-162 的预建。**若预建被跳过或对新建的 4th worker 覆盖不足**，竞态复现 | 注释为历史实测；当前是否复现需真库 |
| H3（事件夹具/状态污染） | e2e 之间共享同一库，events 状态互相污染 | `pg-dialect.e2e.test.ts:66-71` beforeAll 显式 `DELETE FROM events`；`pg-null-site-idempotency.e2e.test.ts:36-40` beforeAll 只删自己 eventId 的行。`run-pg-suite.mjs:177-188` 四个文件一次 spawn（并行 fork worker） | 静态证据；是否实际互相干扰需真库日志 |
| H4（代码/方言 SQL） | 新增 e2e 的 PG 特有写法有错（如 `ctx.repo.db.pg` 取法、EXPLAIN 列别名） | pg-null-site-idempotency.e2e.test.ts:23/44/62 用 `(ctx.repo.db as {pg:...}).pg` 强转；pg-dialect.e2e.test.ts:41 用 `createContext(loadConfig(...))` 同构装配，取法一致 | 静态推断；类型已过 typecheck，但真库执行未验 |
| H5（环境/版本） | pgvector/pgvector:pg17 镜像不带 pg_trgm 或扩展装配异常 | `.github/workflows/ci.yml:178-191` 用 `pgvector/pgvector:pg17`；run-pg-suite.mjs:52-53 注释称该镜像自带 pg_trgm | 依赖镜像事实，需 CI 确认 |
| H6（环境/连接） | PG service 未就绪/连接串错 | ci.yml:176 `NAVHUB_TEST_DATABASE_URL=postgres://navhub:navhub@127.0.0.1:5432/navhub_test`；:181-191 环境一致 + pg_isready 5s×10 健康检查 | 已有健康检查，可能性较低 |

## 3. fb2b489b 迁移的 PG 兼容性逐条判定

改集（`git show --stat fb2b489b`）：`events-null-site-idempotency.ts`(+84)、`schema-migrations.ts`(+11)、两个 e2e、`run-pg-suite.mjs`(+1)、设计文档。

| 项 | 判定 | 依据与理由 |
|---|---|---|
| 部分唯一索引语法 | **PG 兼容（静态）** | `events-null-site-idempotency.ts:26-28` `CREATE UNIQUE INDEX IF NOT EXISTS ... ON events(kind, event_id) WHERE event_id IS NOT NULL AND site_id IS NULL`——标准 PG 部分唯一索引语法；`IF NOT EXISTS` PG 原生支持 |
| 索引列存在性 | **PG 兼容（静态）** | events PG DDL `driver.ts:1115-1119` 含 kind/site_id/event_id；`event_id` 由 `migrate.ts:99` COLUMN_ALTERS 双方言补齐；迁移在列迁移后由版本台账执行（`driver.ts:1791` → `schema-migrations.ts:346+`） |
| `event_day` 计算在 PG 下行为 | **无风险（静态）** | W207 修正后索引键**不含** event_day；`events.ts:82` 的 `event_day = ... : null` 只在 PG 侧作为普通 INTEGER/BIGINT 列写入（driver.ts:100 PG `BIGINT`），无方言分支差异，不影响新唯一索引 |
| 存量重复探测 SQL | **PG 兼容（静态），但有状态风险** | 文件 :32-35 的 `SELECT ... GROUP BY kind,event_id HAVING COUNT(*)>1` 是通用 SQL，无 `?` 占位符（:46 直接 `db.pg.query(sql)` 无 params，安全）。但**冷启动预建时若库里已有 NULL-site 重复行，迁移抛错（:72-75），导致 `ensureColdStartSchema` exit 1 → suite 在测试前红**——这是「让长期红更红」的唯一具体路径 |
| 迁移注册/禁回退纪律 | **PG 安全（静态）** | `schema-migrations.ts` 只追加 import + 新版本 `20261201_events_event_id_null_site_uniq`；v1 `cleanTaxonomyAndDuplicates(db,{dryRun:false})` 未动（本轮 diff 仅 +11 行注册）；`git diff HEAD -- schema-migrations.ts driver.ts events-replay.ts` 在 fb2b489b 之外为空 |
| 新 e2e 的 PG 特有写法 | **待真库证实** | 4th worker 与 3 个既有 worker 并行，若它自己的 `beforeAll`（:36-40）删行与别的套件写 events 并发，可能产生偶发；typecheck 通过不等于 SQL 执行通过 |

**关键结论**：fb2b489b 的 DDL 本身在 PG 上没有语法/列存在性缺陷；**唯一需要警惕的是「存量重复探测门禁在 CI 共用库上有重复行时抛错，使冷启动预建失败」**。这是设计上的刻意保护（不自动删数据），但必须与 CI 的库清理策略对齐。

## 4. 修复/验证方案工单文本（交总管排期，不自行实施）

**工单：PG test-postgres 长期红定位 + fb2b489b 兼容确认（P0）**
1. 取一次 CI `test-postgres` 的完整日志（`Run pnpm test:pg:suite` 步），判断红在哪一层：
   - 若日志含 `[pg-suite] ❌ pg_trgm 预装失败` → 查 pgvector/pgvector:pg17 内 pg_trgm 与 public schema（run-pg-suite.mjs:66-113）；
   - 若含 `[pg-suite] ❌ 冷启动预建失败` → 重点看是否 `[events-null-site] 检测到 N 组存量重复`（events-null-site-idempotency.ts:72-75），是则属 fb2b489b 与共用库状态的耦合；
   - 若两道前置都打印成功（`[pg-suite] ... 已就绪` / `冷启动 DDL/迁移已预建`）才进入 vitest 层红，按 e2e 逐个看。
2. 让冷启动预建与 e2e 的库状态确定：CI 在 `test-postgres` job 的 service 启动后、`pnpm test:pg:suite` 前，显式清空 `events` 表（或 `TRUNCATE events RESTART IDENTITY CASCADE`），保证 fb2b489b 的存量探测看到干净起点；此步与 `pg-dialect.e2e.test.ts:71` 的自清语义一致，不新增应用代码。
3. 真库验证 fb2b489b（需 `NAVHUB_TEST_DATABASE_URL`）：跑 `pnpm test:pg:suite`，断言 4 个 e2e 全绿；单独跑 `pg-null-site-idempotency.e2e.test.ts` 的索引存在、唯一违反、EXPLAIN 三例；本机无 URL 时**标注未验证 PG 真库**。
4. 若第 1 步显示红与 fb2b489b 无关（前置两道都过、红在既有 3 个 e2e），则按 H2/H3 处理：`ensureColdStartSchema` 扩到登记清单里的全部 worker 共用表，或把 4 个 e2e 改为串行（`--maxWorkers=1`），消除并行建表/状态干扰。
5. 验收口径：`pnpm test:pg:suite` exit 0 + `ci-defused-gates --job test-postgres`（ci.yml:217-222）确认非 skipped；否则不得宣称 PG 已验。

**静态推断 vs 需真库证实**：本文 §2 的 H1–H6 是静态推断/历史注释，未跑过真库；§3 的「语法兼容」「列存在性」「注册安全」是静态可证的；§3 的「状态风险」「e2e 执行」、§4 的全部验证步骤**必须等 CI 真库日志或有 PG 环境才能证实**。
