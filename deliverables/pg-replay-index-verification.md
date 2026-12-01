# W106 events_identity_query_site_idx · PG 真库验证方案（W155）

- 状态：可执行清单（只读产出，未改代码/加迁移）
- 基线：HEAD `d8bf8eaf`
- 现状：SQLite 已实测命中（`SEARCH events USING INDEX events_identity_query_site_idx`）；**PG 真库未验证**（本机无 `NAVHUB_TEST_DATABASE_URL`，`scripts/run-pg-suite.mjs:34-49` 会直接 exit 1 拒绝执行）。

## 1. DDL_PG 分支确认：PG 下真能建索引

链路（均实测行号）：
1. `driver.ts:1791` PG `openDb` 调 `await runVersionedMigrations(db)`；
2. `schema-migrations.ts:346-350` 版本 `20261129_events_replay_index` → `await migrateEventsReplayIndex(db)`；
3. `events-replay.ts:20` DDL 原文：
   `CREATE INDEX IF NOT EXISTS events_identity_query_site_idx ON events(identity, query, site_id)`；
4. `events-replay.ts:23-27` PG 分支 `if (db.dialect === "pg") { if (!db.pg) throw; await db.pg.query(REPLAY_INDEX_DDL); return; }`；
5. `driver.ts:1115-1119` PG `events` 表含 `identity TEXT, query TEXT, site_id TEXT` 三列——索引列全部存在，DDL 不会 "no such column"。

结论：DDL 语法在三列 TEXT 上是标准 PG btree 复合索引，`CREATE INDEX IF NOT EXISTS` 幂等；新库（走版本台账）与存量库（版本迁移）同一路径可达。**未在真库执行过，以下 CI 步骤即为首次真库验证。**

## 2. CI 里怎么建 PG 库（已存在，无需改 CI）

`.github/workflows/ci.yml:170-191` 的 `test-postgres` 作业已经准备好：
- image：`pgvector/pgvector:pg17`（:179），自带 vector 扩展；
- env：`POSTGRES_USER=navhub / PASSWORD=navhub / DB=navhub_test`（:181-183）；
- 连接串：`NAVHUB_TEST_DATABASE_URL=postgres://navhub:navhub@127.0.0.1:5432/navhub_test`（:176）；
- 健康检查：`pg_isready -U navhub -d navhub_test`，5s×10 重试（:187-191），确保就绪再跑测试。

本地等价复现（可选）：
```
docker run --rm -p 5432:5432 -e POSTGRES_USER=navhub -e POSTGRES_PASSWORD=navhub -e POSTGRES_DB=navhub_test pgvector/pgvector:pg17
export NAVHUB_TEST_DATABASE_URL=postgres://navhub:navhub@127.0.0.1:5432/navhub_test
```

## 3. 跑哪条 EXPLAIN（PG 语法依据）

PG 用 `EXPLAIN (FORMAT TEXT)`，与 SQLite 的 `EXPLAIN QUERY PLAN` 不同；绑定参数用 `$1/$2/$3`。
回放查询（`search.ts:replayFeedbackEvents` 的形态：`identity=? AND kind=?`，按 created_at 排序）对应：

```sql
EXPLAIN (FORMAT TEXT)
SELECT site_id, meta FROM events
WHERE identity = $1 AND kind = $2 AND site_id = $3;
```

参数：`$1='user-replay-1', $2='search_feedback', $3='site-0'`。

**期望输出（命中索引）**：
```
Index Scan using events_identity_query_site_idx on events  (cost=.. rows=..)
  Index Cond: ((identity = $1) AND (query IS NOT NULL))
```
判定要点：出现 `Index Scan using events_identity_query_site_idx`（或 `Bitmap Index Scan` + `Bitmap Heap Scan`），**不得**是 `Seq Scan on events`。

注意（规划器现实）：复合索引前两列是 `(identity, query)`，而回放谓词是 `identity + kind + site_id`、`query IS NOT NULL`。小表或低选择性时 PG 规划器可能仍选 Seq Scan——这不算索引失效。验证方法：
```
SET enable_seqscan = off;   -- 仅本次会话，强制规划器考虑索引路径
EXPLAIN (FORMAT TEXT) SELECT ... ;
RESET enable_seqscan;
```
开启后必须出现 `events_identity_query_site_idx`；若仍不出现，说明索引没建成或表达式不匹配，判失败。`enable_seqscan=off` 是会话级、不落库、不改代码。

## 4. 可执行清单（按顺序）

1. **确保索引随版本台账建出**：CI 跑 `pnpm test:pg:suite` 时，`scripts/run-pg-suite.mjs:148-162` 的 `ensureColdStartSchema` 会先单路 `openDb({dialect:"pg"})` 预建 DDL + 版本迁移，索引随之创建；校验：
   ```sql
   SELECT indexname FROM pg_indexes WHERE tablename='events' AND indexname='events_identity_query_site_idx';
   ```
   期望返回 1 行。
2. **登记新测试**：新增 `packages/store/test/pg-replay-index.e2e.test.ts`，并**必须**加入 `scripts/run-pg-suite.mjs:182-184` 的清单（当前仅 3 个文件）。不登记 = 本地 skip、CI 也不跑（伪绿）。
3. **测试用例设计**（文件内）：
   - 前置：用 `db.pg.query` 插 3 条 `kind='search_feedback'` 事件（identity 相同、query/site_id 不同）；
   - 索引存在断言（第 1 步的 SQL）；
   - `EXPLAIN (FORMAT TEXT)` 断言 `plan` 文本含 `events_identity_query_site_idx`（在 `enable_seqscan=off` 下）；
   - 功能等价：按 identity+query+site_id 查询返回对应 1 行，验证索引列顺序与查询谓词一致。
4. **跑**：`pnpm test:pg:suite`（CI 作业 `ci.yml:208`），expect exit 0；本机无 URL 会 exit 1（已声明未验证 PG 真库）。
5. **撤防账**：`ci.yml:217-222` `ci-defused-gates --job test-postgres` 必须确认 pg-suite 真跑（非 skipped），否则该门禁形同虚设。

## 5. 风险与回滚

- 索引是纯索引、无损：`events-replay.ts:33-39` 的 `rollbackEventsReplayIndex` 执行 `DROP INDEX IF EXISTS events_identity_query_site_idx` 即完全回退。
- 不动禁回退文件：`schema-migrations.ts`、`driver.ts`、`events-replay.ts` 本方案零修改（当前 diff 仅为 W106 既有在途：driver 2 行注释、schema-migrations 11 行版本注册）。
- EXPLAIN 仅验证「索引可被使用」，不等于生产查询一定走索引；生产规划受数据量/统计信息影响，`ANALYZE events` 后再观察为佳。
