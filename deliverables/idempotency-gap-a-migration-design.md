# 幂等缺口 A 迁移设计（选项 3：新增 site_id IS NULL 部分唯一索引）

- 状态：已实施（W208）；基线 HEAD `999ecaaf`
- W207 修正裁定：索引键**去掉 event_day**（见 §0.1 耦合风险）
- 目标：堵住 `site_id IS NULL` 事件的幂等空洞；**不删除、不改写任何存量数据**。

## 0. 问题与证据

- 现有唯一索引（`packages/store/src/migrate.ts:727`）：
  `CREATE UNIQUE INDEX events_event_id_uniq ON events(kind, site_id, event_id, event_day) WHERE event_id IS NOT NULL`
- SQLite/PG 的唯一索引都不把 NULL 视为相等值：当 `site_id IS NULL` 时，任意多条 `(kind, event_id, event_day)` 相同的行都能插入（migrate.ts:725-726 注释已自认「各方言都不互斥——这是刻意的」）。
- 预筛分支同样跳过 NULL-site：`repository/events.ts:82-84` 只有 `eventId && payload.siteId` 才做 LIKE 预筛；:114-116 落库时 `site_id = payload.siteId ?? null`。
- 缺口真实存在：`apps/api/src/routes/telemetry.ts:75` `siteId` 可选、:103 `eventId` 可选、:207 `recordEvent("vitals", { meta })` 无 siteId；`packages/store/test/event-idempotency.test.ts:56-169` 全为带 siteId 场景，**无 NULL-site 覆盖**。
- 后果：无站点事件（vitals 等）带 eventId 的出箱重放会重复落库，且无硬约束兜底（:118-122 的唯一违反翻译只在有索引时生效）。

### 0.1 events.ts:82 的耦合风险（W207 修正裁定的依据）

- `repository/events.ts:82`：`const eventDay = eventId && payload.siteId ? Math.floor(created / EVENT_DAY_MS) : null;` —— **无 siteId 的行 event_day 恒为 NULL**。
- 初版选项 3 把 event_day 放进索引键 `(kind, site_id, event_id, event_day)` 的等价形态，会重蹈 NULL 不互斥：NULL event_day 彼此不相等，索引拦不住同一 event_id 的重放，AC-T2 必红。
- 不动 events.ts:82：改它会影响所有现存事件的日桶语义（含带 siteId 的站点点击、跨天「新动作」规则），回归面远超本缺陷；与架构师否掉选项 2 是同一逻辑。
- app 层预筛同样缺位：`repository/events.ts:84` 的 LIKE 预筛要求 `payload.siteId`，NULL-site 行走不到这条快速路径。因此**对新索引而言，NULL-site 行的应用预筛完全缺位，部分唯一索引是唯一兜底**——这正是索引键必须排除 event_day、必须覆盖 `(kind,event_id)` 的原因。
- 幂等语义：同一 event_id 只落一行；event_day 属于站点点击的业务规则（跨天复用视为新动作），不该带进 NULL-site 幂等键。刻意代价：NULL-site 跨天同 event_id 也会拦成一行（首访 event_id 形如 `fv-<sessionId>`，跨天重发就是重放，本就该拦）。

## 1. DDL（双方言相同语法）

新增索引（选项 3）：

```sql
CREATE UNIQUE INDEX IF NOT EXISTS events_event_id_null_site_uniq
  ON events(kind, event_id)
  WHERE event_id IS NOT NULL AND site_id IS NULL;
```

- 列存在性：`event_id` 由 `migrate.ts:99` 的 `COLUMN_ALTERS` 双方言补齐；`events` 表 DDL 已声明（SQLite `driver.ts:305-309`，PG `driver.ts:1115-1119`）。
- 为什么键里没有 event_day：见 §0.1。
- 与现有 `events_event_id_uniq` **并存、不冲突**：后者含 site_id 列（NULL 行彼此不互斥），新索引只覆盖 NULL-site 子集。两者 WHERE 条件不同、索引名不同。
- 不放 driver.ts DDL：与 W106 索引同理由——引用由 `migrateColumns` 补齐的列，旧库 DDL 先于列迁移会整体失败；由版本迁移在列迁移之后建。
- 双方言语法：`CREATE UNIQUE INDEX ... WHERE partial` 在 SQLite 3.8+ 与 PostgreSQL 均原生支持；此处无方言差异，无需 `toPgSql` 改写。

## 2. 迁移前存量重复探测（dry-run，不删数据）

探测 SQL（双方言通用，`?` 占位符由仓储层绑定）：

```sql
SELECT kind, event_id, COUNT(*) AS n
FROM events
WHERE event_id IS NOT NULL AND site_id IS NULL
GROUP BY kind, event_id
HAVING COUNT(*) > 1
ORDER BY n DESC;
```

处置策略（强制门禁）：
1. 迁移 `up()` 第一步先跑上述查询；`n > 0` 时**拒绝建索引并抛错**（CREATE UNIQUE INDEX 也会失败，但报错难读），错误信息带重复组数与前 3 组 `(kind,event_id,n)`，指向人工处理。
2. 人工处置选项（**不由迁移自动删**）：按业务判断保留最早/最新一行，导出重复行快照后再删；因为无 siteId 的事件语义弱（vitals 等），自动删有丢证据风险。
3. 重复清零后重跑迁移；`CREATE UNIQUE INDEX IF NOT EXISTS` 幂等。
4. 探测与建索引必须在**同一迁移事务**内（`withMigrationTransaction`，schema-migrations.ts:364 已保证台账与迁移同事务），避免探测后、建索引前被并发写入插入重复。

## 3. 回滚

```sql
DROP INDEX IF EXISTS events_event_id_null_site_uniq;
```

纯索引、无数据改动；双方言均 `IF EXISTS` 幂等。回滚只影响幂等硬约束，不影响 `events_event_id_uniq` 与查询。

## 4. 登记（不动既有内容）

在 `packages/store/src/migrations/schema-migrations.ts` 的 `BUILTIN_MIGRATIONS` 数组**末尾追加**一个新版本（现有末项 `20261129_events_replay_index` 在 :343-352，v1 的 `cleanTaxonomyAndDuplicates(db, { dryRun: false })` 在 :249 保持原样）：

```ts
{
  version: "20261201_events_event_id_null_site_uniq",
  name: "site_id IS NULL 事件幂等唯一索引（缺口 A）",
  up: async (db: Db) => {
    await migrateEventsNullSiteIdempotency(db); // 新文件 migrations/events-null-site-idempotency.ts
  },
  checksum: "v1_events_null_site_idempotency",
}
```

`migrateEventsNullSiteIdempotency(db)` 实现要点（新文件，不碰 events-replay.ts / driver.ts / schema-migrations.ts 既有内容）：
- 先跑 §2 探测 SQL，`rows.length > 0` 抛错（带明细）；
- 再执行 §1 DDL；PG 走 `db.pg.query(ddl)`，SQLite 走 `db.sqlite.exec(ddl)`（与 `events-replay.ts:22-30` 同款分支）；
- 另导出 `rollbackEventsNullSiteIdempotency(db)` 执行 §3 DROP。

## 5. 双库验证

### 5.1 SQLite（新库 + 存量库）
- 新库：`openDb({dialect:"sqlite"})` → `runVersionedMigrations`（driver.ts:1733）建索引；
  断言 `SELECT name FROM sqlite_master WHERE type='index' AND name='events_event_id_null_site_uniq'` 有 1 行。
- 幂等行为：新单测 `packages/store/test/event-idempotency-null-site.test.ts`：
  - `recordEvent("vitals", { eventId:"v1", meta:{...} })` 两次 → 第一次 true、第二次 false，且 `SELECT COUNT(*) FROM events WHERE kind='vitals' AND event_id='v1'` = 1；
  - 不同 eventId 各记一行；不同 kind 同 eventId 不去重；带 siteId 的既有行为不受影响。
- EXPLAIN：旧 `events_event_id_uniq` 也覆盖 (kind, site_id, event_id)，规划器可能选它；用 `INDEXED BY events_event_id_null_site_uniq` 固定路径，`EXPLAIN QUERY PLAN SELECT id FROM events INDEXED BY events_event_id_null_site_uniq WHERE kind=? AND event_id=? AND site_id IS NULL` 应含 `USING INDEX events_event_id_null_site_uniq`，证明部分索引存在且可用于 NULL-site 查询。实测原文：`SEARCH events USING INDEX events_event_id_null_site_uniq (kind=? AND event_id=?)`。

### 5.2 PG 真库（本机无 URL，CI 验）
- 条件：`NAVHUB_TEST_DATABASE_URL` 未设时 `scripts/run-pg-suite.mjs:34-49` 直接 exit 1，本机**未验证 PG 真库**。
- CI 建库已就绪：`.github/workflows/ci.yml:170-191`（pgvector/pgvector:pg17 + 健康检查）。
- 新增 e2e `packages/store/test/pg-null-site-idempotency.e2e.test.ts`，**必须登记进 `scripts/run-pg-suite.mjs:182-184` 清单**（当前仅 3 个文件；不登记=本地 skip、CI 也不跑）。
- 用例：
  1. `SELECT indexname FROM pg_indexes WHERE tablename='events' AND indexname='events_event_id_null_site_uniq'` → 1 行；
  2. 同 `(kind,event_id)`、`site_id NULL` 插两行 → 第二次 SQLSTATE 23505（unique_violation），经 `isUniqueViolation`（events.ts:134+）翻译为幂等命中 false；
  3. 不同 site_id 的同键仍可各插一行（旧索引语义不回退）；
  4. EXPLAIN（会话级 `SET enable_seqscan=off`）：
     ```
     EXPLAIN (FORMAT TEXT)
     SELECT id FROM events WHERE kind=$1 AND event_id=$2 AND site_id IS NULL;
     RESET enable_seqscan;
     ```
     期望 `Index Scan using events_event_id_null_site_uniq on events`，不得 `Seq Scan on events`。
- 跑 `pnpm test:pg:suite`（ci.yml:208），并用 `ci-defused-gates --job test-postgres`（ci.yml:217-222）确认非 skipped。

## 6. 风险与约束

- 存量重复是**硬阻塞**：有重复时迁移失败是正确行为（保护数据），需人工清理后再迁移，不允许自动删。
- 部分索引的 WHERE 条件必须与查询谓词一致（`site_id IS NULL`）才会被规划器选中；EXPLAIN 用 `enable_seqscan=off` 判定索引可用性。
- 本设计不改 `events-replay.ts` / `driver.ts` / `schema-migrations.ts` 既有内容，只在 schema-migrations 末尾追加新版本注册；未动 v1 `{ dryRun: false }`。
