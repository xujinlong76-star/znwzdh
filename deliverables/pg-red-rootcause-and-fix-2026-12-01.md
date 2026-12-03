# PG 跨方言长期红：真库复现、根因钉死与修复报告（W234→W237）

- 基线：HEAD `d475ab28`；真库实证日期 2026-12-01
- 真库：一次性 embedded-postgres（zonky 二进制，PG19；**无 vector 扩展**、有 pg_trgm 1.6），仓库外临时目录 `C:\Users\88\AppData\Local\Temp\navhub-pg-tmp`，独立端口 55432 / 独立数据目录；连接串（脱敏）`postgres://***@127.0.0.1:55432/navhub_test`。**未指向任何既有库**。
- 静态推断与实证分开标注；本机无 CI 日志（admin 专用），红层由本地真库复现钉死。

## 1. 结论（实证）

PG 跨方言长期红的**真根因不是** W234 的 H2/H3（并行建表竞态 / 状态污染）或脏库探测假设，而是 **migrate.ts 的 categories.enabled 在 PG 上把布尔写成整数字面量**：

```
[migrate] 迁移步骤失败（已记录，下次启动重试）: 20261107_clean_taxonomy_and_duplicates column "enabled" is of type boolean but expression is of type integer
[pg-suite] ❌ 冷启动预建失败：column "enabled" is of type boolean but expression is of type integer
```

红层锁定在 `scripts/run-pg-suite.mjs` 第②段冷启动预建（:148-174），在 vitest 实跑前就 exit 1，因此两轮 CI 都表现为 `Run pnpm test:pg:suite` 红、pg-bench 被跳过（撤防账点名）。

## 2. 修复来历线（实证，总管裁定正确）

| 节点 | 事实 | 证据 |
|---|---|---|
| cbeb9bd7 | `fix(store): bind enabled value in taxonomy migration INSERT for PostgreSQL`——把字面量 `1` 改为绑定参数；commit message 明写「PG has no integer-to-boolean implicit cast, pg-suite cold-start prebuild exited 1 (job 140344132394)」 | `git show cbeb9bd7 -- packages/store/src/migrate.ts` |
| 该修复 blob | `17763b987a767ae889dd6781db4043983ab1d667` | `git rev-parse cbeb9bd7:packages/store/src/migrate.ts` |
| 4eced9b9 | 「sync: 提交电脑实况树 2026-11-26–29 积累改动」快照把旧工作树字面量版带回 | `git show --stat 4eced9b9` |
| HEAD=d475ab28 当前 blob | `b9d795fe5062fdd4b7e88438b221e9abe74f459d`（字面量版，**= 已被回退的坏版**） | `git rev-parse HEAD:packages/store/src/migrate.ts` |
| 本次 W237 修复 | 工作树 blob 恢复为 `17763b98…`（= cbeb9bd7 已推修复） | `git hash-object packages/store/src/migrate.ts` |

**定性**：本次修复 = 恢复被 4eced9b9 快照误回退的 cbeb9bd7 修复。与 W3 首轮「HEAD=绑定=好」记忆不相反——那条记的正是正确状态，快照把方向弄乱。真库 A/B：绑定参数版 suite 全绿，字面量版冷启动预建红——实证。

修复 diff（packages/store/src/migrate.ts:1448）：
```diff
- VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'registry', ?, ?)", [cat.id, ..., cat.sort, now, now]
+ VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'registry', ?, ?)", [cat.id, ..., cat.sort, 1, now, now]
```

## 3. 第二处红：新增 e2e 的 PG 占位符（实证）

首次修复冷启动后，suite 进到 vitest 层仍红：
```
error: syntax error at end of input
❯ packages/store/test/pg-null-site-idempotency.e2e.test.ts:40
  await pg.query("DELETE FROM events WHERE event_id = ?", [eventId]);
```
原因：直接 `pg.query` 不走 `repo.raw` 的 `toPgSql` 转换，`?` 在 PG 非法。改为 `$1`（该 e2e 其余直接 `pg.query` 无占位符或用 repo.raw，不受影响）。修复后 PG EXPLAIN 实证输出：
```
[W208 PG EXPLAIN]
Index Scan using events_event_id_uniq on events  (cost=0.14..8.16 rows=1 width=8)
  Index Cond: ((kind = 'vitals'::text) AND (site_id IS NULL) AND (event_id = 'pg-null-site-1'::text))
```
说明：规划器选了旧 `events_event_id_uniq`（也覆盖 kind/site_id/event_id），非新 `events_event_id_null_site_uniq`；两者都能服务 NULL-site 查询，关键是 `Index Scan` 而非 `Seq Scan`。新索引存在由 e2e 的 pg_indexes 断言钉死。**这不是 fb2b489b 的缺陷**——fb2b489b 的 DDL 静态兼容、冷启动在修复 migrate.ts 后通过；唯一问题是本 e2e 自己的占位符写法。

## 4. 转绿验收（实证命令原文 + exit code）

```
$ pnpm test:pg:suite   （NAVHUB_TEST_DATABASE_URL 指向一次性实例）
[pg-suite] pg_trgm 已就绪（public schema，gin_trgm_ops 可见）
[pg-suite] 冷启动 DDL/迁移已预建（worker 启动时不再并发建表）
 Test Files  4 passed (4)
      Tests  39 passed (39)
=== PG_SUITE_EXIT=0 ===

$ npx vitest run packages/store/test/event-idempotency.test.ts packages/store/test/event-null-site-idempotency.test.ts
 Test Files  2 passed (2)      Tests  22 passed (22)
=== SQLITE_EXIT=0 ===
```

## 5. pg-bench（pnpm test:pg）与环境限制（定性=环境，非代码缺陷）

本机 embedded-postgres（zonky）`pg_available_extensions` 实测仅 `pg_trgm`（1.6），**无 vector 扩展**；CI 的 `pgvector/pgvector:pg17`（ci.yml:179）自带 vector，因此 CI 上不红。本机原红：
```
error: relation "sites_vec" does not exist (42P01)
❯ scripts/pg-check.mts:81  await db.query("DELETE FROM sites_vec");
```
主管裁决：批准加固一半、不批假绿。实施（scripts/pg-check.mts）：
1. `DELETE FROM sites_vec` 改为 `to_regclass('public.sites_vec')` 存在才删（纯健壮性，避免 42P01 掩盖真实原因）；
2. vector 缺失时显式拒绝执行（exit 1），文案点名 vector 扩展/MemoryVectorStore 降级/假绿风险/CI 镜像；
3. `check("pgvector (HNSW) 就绪", ...)` 收紧为匹配就绪原文。

修后实测（本机无 vector）：
```
capabilities: ["pgvector 不可用，语义检索降级：extension \"vector\" is not available", ...]
pg-check 拒绝执行：目标 PG 缺少 vector 扩展，PgVectorStore 已降级 MemoryVectorStore。
此时基准量的不是 PostgreSQL（语义通道走进程内数组），继续跑只会得到假绿。
请使用带 pgvector 的 PG（CI 的 pgvector/pgvector:pg17，或本机 docker 同镜像）后重试。
=== PG_CHECK_EXIT=1 ===   ← 有意红，有名有姓，符合裁决
```
**本单收口判据**：`pnpm test:pg:suite` exit 0（4 files/39 tests）；pg-bench 红属环境能力缺失，CI 版本终验走推送后 test-postgres 作业（主管修正裁决：不必下载 PG17）。若推送后仍红，再领「PG17 本地复现」工单。

## 6. 假绿风险点名清单（降级 MemoryVectorStore 时）

| 用例/脚本 | 是否会假装测 PG | 处置 |
|---|---|---|
| `scripts/pg-check.mts:125-145`（FTS/拼音/search 断言） | 会——vector 缺失时 search 走 MemoryVectorStore，仍返回命中，看起来绿 | 已加 :88-97 拒绝闸，vector 缺失直接 exit 1，不会跑到这些断言 |
| `pg-check.mts:101` "pgvector 就绪" 检查 | 原来只查 notes 含 "pgvector"，降级文案也含该词 → 会假绿 | 收紧为 `pgvector (HNSW) 就绪` 精确匹配，且前置拒绝闸先拦截 |
| `pg-dialect.e2e.test.ts:44-45` | **不覆盖语义通道**（embedding.enabled=false，无语义断言） | 声明的覆盖范围外，不算假绿；但结论「跨方言一致」不含语义通道，属已知限制 |
| `rollup-pg.e2e.test.ts` / `llm-quota-reservation-pg.e2e.test.ts` / `pg-null-site-idempotency.e2e.test.ts` | 无语义检索断言，不受降级影响 | 无需处置 |

## 7. 边界与改动清单

```
diff --stat:
 packages/store/src/migrate.ts                            | 4 ++--     (恢复 cbeb9bd7)
 packages/store/test/pg-null-site-idempotency.e2e.test.ts | 3 ++-      (? → $1)
 scripts/pg-check.mts                                     | ~16 ++     (表存在才删 + 拒绝语义)
```
sha256（git hash-object）：migrate.ts=17763b98…（=已推修复）；e2e test=edf1a094…。
- 未动 ci.yml/gates.json/palette 门禁基线；未 skip/only 减测试；未 commit/push。
- 一次性 PG 实例与二进制全在仓库外临时目录，用独立端口 55432/独立数据目录；收尾时 stop 并清理。
- 未动 `events-null-site-idempotency.ts` / `events.ts` 写入路径（主管授权④契约双签，本单无需动）。
