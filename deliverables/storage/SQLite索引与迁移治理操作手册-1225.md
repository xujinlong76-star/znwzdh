# SQLite 索引与迁移治理操作手册（2026-12-25，W1030）

> 适用对象：山羊胡网（NavHub）存储/运维/开发会话。范围仅 SQLite 真库 `data/navhub.db` 与 `packages/store` 源码；PG 真库未验证（无 `NAVHUB_TEST_DATABASE_URL`），不把本报告数字当作 PG 结论。
> 本手册是**可执行操作指南**，全部数字来自 W884/W908/W944/W967/W986 实跑证据；禁止在未做在线备份前对真实库执行任何 DROP/ALTER/迁移。

## 0. 证据台账与当前状态基线

| 工单 | 证据文件（相对仓库根） | 字节 / 行数 | 分支 @ head SHA | PR | 核心结论 |
|---|---|---|---|---|---|
| W884 | `deliverables/storage/SQLite慢查询与索引审计-1225.md`（旧树 `cf4852df`） | 20905B / 175 行 | 只读审计 | — | 23 条核心查询 EXPLAIN；`sqlite_stat1` 过期 2.16×；P0 ANALYZE + P1 覆盖索引 |
| W908 | 迁移代码 `packages/store/src/migrate.ts` + `schema-migrations.ts:834` | 6 文件 +184/−18 | `fix/dsh-sqlite-index-1225` @ `a2fe6272e5175cd396888d6b6ce17e3b5279fe67` | — | `20261225_facet_filter_cover_analyze` + `site_facets_key_val_site_idx` + `PRAGMA optimize` |
| W944 | `deliverables/storage/SQLite索引清理复核-1225.md` | 11937B / 84 行 | `docs/dsh-sqlite-index-hygiene-1225` @ `cd071af9d08f6a0f2b86113e4fc90a3913935c25` | — | 12 条候选 DROP 前后 EXPLAIN/warm 与 23 查询零差异；11 条需源码清理，仅 1 条可直接 DROP |
| W967 | `packages/store/src/{driver,migrate,schema}.ts` + `db-only-performance-index.test.ts` | 5 文件 +134/−5 | `fix/dsh-sqlite-index-registry-1225` @ `51da0166e3dd735ac2456f24626a6fc70a41f1f3` | #1621 | 3 条 DB-only 性能索引补登记 |
| W986 | `deliverables/storage/迁移一致性与回滚演练-1225.md` | 7877B / 94 行 | `docs/dsh-sqlite-migration-drill-1225` @ `aade6dc1cf3e47cf2dbb8ab367482bf4086f93f0` | #1631 | 五阶段副本演练：23 查询行数零差异、`integrity_check=ok` |

真库基线（W986 收尾只读复查，2026-12-25）：

```text
REAL_DB_INDEXES=167  W908_LEDGER=0
```

含义：真实 `data/navhub.db` **尚未应用 W908 迁移**（无 `site_facets_key_val_site_idx`、无 `20261225_facet_filter_cover_analyze` 台账行），但已含 W967 补登记的 3 条索引（`idx_categories_parent_sort`、`idx_sites_cat_status`、`idx_sites_browse_covering`）。W908/W944/W967/W986 全部改动仍在「已推未合并/未部署」状态。

## 1. 治理对象与事实源契约

### 1.1 覆盖索引（W908）
```sql
CREATE INDEX IF NOT EXISTS site_facets_key_val_site_idx
  ON site_facets(facet_key, facet_value, site_id);
```
- 对症查询：`repository/sites.ts:1551 filterSiteIdsByFacets` 的 `SELECT DISTINCT site_id FROM site_facets WHERE facet_key = ? AND facet_value IN (...)`。
- 复杂度：原 `site_facets_key_val_idx(facet_key,facet_value)` 需对命中行逐行回表取 `site_id`，O(log n + k·回表)；补尾列后为覆盖索引，O(log n + k)，k=命中行数。
- 版本：`20261225_facet_filter_cover_analyze`，静态 checksum `v1_facet_filter_cover_analyze`（`schema-migrations.ts:834-835`）；迁移体执行上述 DDL + `ANALYZE`，与建索引同事务记账。
- 增量统计：`driver.ts openDb` 在 `runVersionedMigrations(db)` 后调用 `raw.pragma("optimize")`，仅在变更量超阈值时重采样，避免统计再次过期。

### 1.2 3 条 DB-only 性能索引补登记（W967）
| 索引 | 定义 | 声明落点 | 对症 |
|---|---|---|---|
| `idx_categories_parent_sort` | `categories(parent_id, sort)` | `DDL_SQLITE` / `DDL_PG` + `schema.ts` + `DB_ONLY_PERFORMANCE_INDEX_DDL` | 分类子树按 sort 排序 |
| `idx_sites_cat_status` | `sites(category_id, status)` | 同上 | Q02/Q06 分类+状态复合过滤 |
| `idx_sites_browse_covering` | `sites(deleted_at, popularity_score DESC, sort ASC, trend_score DESC, id ASC)` | `schema.ts` + `DB_ONLY_PERFORMANCE_INDEX_DDL`（依赖新列，不能进 DDL 首段） | Q01 默认列表驱动 |

`migrateDbOnlyPerformanceIndexes(db)` 在 `openDb` 的 `migrateColumns` 之后对 SQLite/PG 两侧无条件幂等补建，覆盖新装库与存量库。

### 1.3 11 条冗余索引源码清理前置条件（W944，尚未实施）
| # | 候选 DROP | 必须同步清理的源码/守卫 | 副本 DROP 前→后 warm 中位(ms) |
|---|---|---|---|
| 1 | `tags_name_idx` | `migrate.ts:1179` + `packages/store/test/browse-index.test.ts:52` | 0.030→0.024 |
| 2 | `llm_usage_identity_idx` | `migrate.ts:1251` + 重出 `migration-source-manifest.json` | 0.096→0.090 |
| 3 | `categories_parent_idx` | `driver.ts:85/1049`、`schema.ts:39` | 0.096→0.094 |
| 4 | `events_identity_idx` | `driver.ts`、`migrate.ts:1124`、`events-replay.ts`、`schema.ts:475` | 0.072→0.089 |
| 5 | `events_kind_idx` | `driver.ts:358/1293`、`schema.ts:472` | 0.268→0.218 |
| 6 | `favorites_user_idx` | `driver.ts:456/1383`、`schema.ts:623` | 0.064→0.063 |
| 7 | `jobs_status_idx` | `jobs-schema.ts:26/43`、`schema.ts:519` | 0.418→0.098 |
| 8 | `search_history_user_idx` | `driver.ts:599/1526`、`schema.ts:664` | 0.060→0.053 |
| 9 | `site_tags_site_idx` | `driver.ts:167/1122`、`schema.ts:161` | 0.057→0.060 |
| 10 | `sites_category_idx` | `driver.ts:132/1096`、`schema.ts:112`（且须先保留 `idx_sites_cat_status`） | 0.117→0.076 |
| 11 | `watch_entries_user_idx` | `driver.ts:530/1457` | 0.012→0.022 |

唯一无需改源码可直接 DROP 的是 `idx_site_id_aliases_canonical`（`0.084→0.049ms`，行数 1=1；另建议清理 `scripts/dedupe-sites.mjs:760` 防重跑重建）。以上 12 条均须新增版本化迁移 `DROP INDEX IF EXISTS` 并按 1.4 回滚方案留原 DDL；**本手册不实施清理**。

## 2. 路径 A：新装库（Fresh DB）

### A1 基线复现（改前，W954）
```text
node %TEMP%\w954-repro.mjs   -> EXIT=0
FRESH_DB_INDEX_COUNT=264
FRESH_DB_HAS_idx_categories_parent_sort=false DDL_SQLITE=false DDL_PG=false
FRESH_DB_HAS_idx_sites_cat_status=false DDL_SQLITE=false DDL_PG=false
FRESH_DB_HAS_idx_sites_browse_covering=false DDL_SQLITE=false DDL_PG=false
```

### A2 补登记后预期与验证
应用 W908 + W967 后，新装库 `openDb` 应含 4 条新增索引（`site_facets_key_val_site_idx` + W967 三条），索引总数 264+4=268；W908 台账行 checksum=`v1_facet_filter_cover_analyze`。

```text
node scripts/typecheck.mjs                                     -> exit 0（6 包，36.7s）
node node_modules/vitest/vitest.mjs run \
  packages/store/test/db-only-performance-index.test.ts \
  packages/store/test/browse-index.test.ts \
  packages/store/test/facet-summary-index.test.ts \
  packages/store/test/schema-migrations.test.ts                -> 4 files / 42 passed (42), exit 0
node scripts/check-generated-consistency.mjs --source-only     -> exit 0（28 依赖 / 41 版本）
node scripts/check-schema-parity.mjs                           -> exit 0（97 表一致）
```

新守卫 `db-only-performance-index.test.ts` 钉住：双方言 DDL + Drizzle schema + 迁移常量三处声明、新装库齐备、`migrateDbOnlyPerformanceIndexes` 幂等、DROP 三条后补建使 Q01/Q06 重新选中对应索引。

## 3. 路径 B：存量库（Existing DB，含真实生产库升级前置）

### B1 升级前只读体检
```text
node -e '
const D=require("better-sqlite3");
const db=new D("data/navhub.db",{readonly:true,fileMustExist:true});
console.log("INDEXES",db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type=''index'' AND sql IS NOT NULL").get().n);
console.log("LEDGER",db.prepare("SELECT version,checksum FROM _schema_migrations WHERE version=''20261225_facet_filter_cover_analyze''").all());
console.log("STAT1",db.prepare("SELECT idx,stat FROM sqlite_stat1 WHERE tbl=''site_facets''").all());
console.log("INTEGRITY",db.pragma("integrity_check",{simple:true}));
'
```
真实库当前应为 `INDEXES 167 / LEDGER [] / INTEGRITY ok`。

### B2 在线备份（强制前置）
```text
node -e 'const D=require("better-sqlite3");const db=new D("data/navhub.db");db.backup("data/backups/navhub-pre-index-20261225.db").then(()=>console.log("BACKUP_OK"))'
```
备份后核验 `data/backups/` 仅保留最新 1–2 份每日全量/窗口备份（生产上传规范第 3 条）。

### B3 执行迁移（应用代码后由 `openDb` 自动触发）
`runVersionedMigrations(db)` 在锁+事务内执行 W908：
```sql
CREATE INDEX IF NOT EXISTS site_facets_key_val_site_idx ON site_facets(facet_key, facet_value, site_id);
ANALYZE;
-- 同事务 INSERT INTO _schema_migrations(version,name,applied_at,checksum)
-- VALUES('20261225_facet_filter_cover_analyze', '分面过滤覆盖索引 site_facets_key_val_site_idx 与 ANALYZE 统计刷新', <now>, 'v1_facet_filter_cover_analyze')
```
随后 `migrateDbOnlyPerformanceIndexes(db)` 幂等补建 W967 三条；`raw.pragma("optimize")` 做增量统计维护。

### B4 真实数字（W908 副本实测，`%TEMP%` backup，`integrity_check=ok`）
`sqlite_stat1` 中 `site_facets` 刷新：`9751` → `21112` 行（2.16× 过期消除），新增 `site_facets_key_val_site_idx = 21112 3016 960 1`。

| 查询 | 前计划 | 后计划 | 3 次 warm 中位(ms) | 行数 |
|---|---|---|---|---|
| Q14 `filterSiteIdsByFacets` | `INDEX site_facets_key_val_idx` | `COVERING INDEX site_facets_key_val_site_idx` | 11.615→7.023（W908 复测）/ 27.506→12.250（W986 演练） | 6353=6353 |
| Q02 `listSites(category+status)` | `idx_sites_browse_covering(deleted_at=?)` | `idx_sites_cat_status(category_id=? AND status=?)` | 6.395→0.373（W908 复测） | 10=10 |
| Q06 `categoryCounts` | `sites_enabled_status_idx` + `TEMP B-TREE FOR GROUP BY` | `idx_sites_cat_status`，无 GROUP BY 临时表 | 3.500→0.128（W908 复测）/ 3.408→0.219（W986 演练） | 3=3 |
| Q01 `listSites 默认` | `sites_default_browse_idx` | `idx_sites_browse_covering` | 1.729→1.674（W986 演练） | 100=100 |

## 4. 路径 C：回滚（含五阶段副本演练证据）

### C1 五阶段演练（W986，`node "$env:TEMP\w986-drill.cjs"` EXIT=0）
| 阶段 | 操作 | indexCount | W908 索引/台账 | W967 3 索引 | integrity |
|---|---|---|---|---|---|
| S0 真库基线 | readonly backup + ANALYZE | 167 | 无 / 无 | 全有 | ok |
| S1 迁移前 | 副本 DROP W908 + 3 索引、DELETE 台账、ANALYZE | 164 | 无 / 无 | 全无 | ok |
| S2 前向应用 | W908 DDL + ANALYZE + 台账 + W967 3 DDL + ANALYZE | 168 | 有 / `v1_facet_filter_cover_analyze` | 全有 | ok |
| S3 回滚 | DROP W908 + DELETE 台账 + DROP 3 索引 + ANALYZE | 164 | 无 / 无 | 全无 | ok |
| S4 重放恢复 | 同 S2 | 168 | 有 / `v1_facet_filter_cover_analyze` | 全有 | ok |

一致性：`S1_vs_S2 rowDiffs=0 planDiffs=7`、`S2_vs_S3 rowDiffs=0 planDiffs=7`、`S0_vs_S4 rowDiffs=0 planDiffs=2`；全阶段 `integrity_check=ok`。W908 纯索引+统计刷新、无数据行与约束变更，回滚无数据损失。

### C2 真实库回滚 SQL（须先在线备份 + 停写）
> SQLite 写库必须用 `prepare().run()` 绑定参数，禁止 `exec()` 占位符（W986 演练中曾因 `exec("DELETE ... WHERE version = ?")` 不绑定导致台账未删、S4 重放撞 UNIQUE；改用 `prepare().run()` 后 EXIT=0）。

```sql
BEGIN IMMEDIATE;
DROP INDEX IF EXISTS site_facets_key_val_site_idx;
DELETE FROM _schema_migrations WHERE version = '20261225_facet_filter_cover_analyze';
COMMIT;
ANALYZE;
```
11 条冗余索引回滚：按 W944 报告第二节表首列原 DDL 逐条 `CREATE INDEX IF EXISTS ...` 后 `ANALYZE`，并同步还原源码声明与守卫测试。

### C3 回滚后验证命令
```text
PRAGMA integrity_check;                      -- 必须 ok
SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name='site_facets_key_val_site_idx';  -- 必须 0
SELECT version, checksum FROM _schema_migrations WHERE version='20261225_facet_filter_cover_analyze'; -- 必须 0 行
EXPLAIN QUERY PLAN SELECT DISTINCT site_id FROM site_facets
  WHERE facet_key='access' AND facet_value IN (SELECT value FROM json_each('["cn_direct"]'));
-- 预期回到 SEARCH site_facets USING INDEX site_facets_key_val_idx + USE TEMP B-TREE FOR DISTINCT
```
重放恢复：下次启动 `openDb` 自动重跑未记账版本；W967 3 条由 `migrateDbOnlyPerformanceIndexes` 幂等补建。注意 `ANALYZE` 刷新的 `sqlite_stat1` 不可事务回滚，回滚窗口需显式 `ANALYZE` 对齐统计。

## 5. 路径 D：验证清单（每次变更必跑）

```text
# 1) 只读一致性（不改真实库）
node -e 'const D=require("better-sqlite3");const db=new D("data/navhub.db",{readonly:true,fileMustExist:true});db.pragma("query_only=ON");console.log(db.pragma("integrity_check",{simple:true}))'   -- ok

# 2) 副本 EXPLAIN / warm / 行数 / 五阶段演练
#    模板见 W986 自包含脚本；关键判据：23 条核心查询 rowDiffs=0、integrity_check=ok

# 3) 源码与迁移一致性（PR 阶段）
node scripts/check-generated-consistency.mjs --source-only   -- exit 0
node scripts/check-schema-parity.mjs                         -- exit 0
node scripts/typecheck.mjs                                   -- exit 0

# 4) 定向测试
node node_modules/vitest/vitest.mjs run \
  packages/store/test/db-only-performance-index.test.ts \
  packages/store/test/facet-filter-covering-index.test.ts \
  packages/store/test/facet-summary-index.test.ts \
  packages/store/test/browse-index.test.ts \
  packages/store/test/schema-migrations.test.ts \
  packages/store/test/migration-safety.test.ts               -- 绿

# 5) 推送门禁（不得 --no-verify / 强推）
git -c http.version=TLSv1.2 push -u github <命名分支>
```
若 pre-commit 唯一红灯是 main 基线 `docs/metrics.json` bffRoutes 69→71 漂移，按 `docs/CODE-REVIEW.md:212-228` 与 `deliverables/chief/W898-metrics生成物裁定-1225.md` 走 `NAVHUB_SKIP_PRECOMMIT=1` + 三行 footer；pre-push 必须全绿。若 `%TEMP%` 下前端 tsc 报 `TS5033 Access is denied`，把 `TMPDIR` 指到 worktree 内临时目录后重跑完整钩子，不跳钩子。

## 6. 红线与决策规则

1. **禁写真实库做实验**：一切 DROP/ANALYZE/迁移演练只在 `%TEMP%` 由 readonly `backup()` 生成的副本上跑，跑完删除。
2. **禁回退已修复迁移**：`schema-migrations.ts` v1 必须 `cleanTaxonomyAndDuplicates(db, { dryRun: false })`；不得改 W908 `20261225_facet_filter_cover_analyze`（静态 checksum 一旦发布即冻结，新改动拆新版本）。
3. **禁手改生成物**：`migration-source-manifest.json`、`docs/metrics.json` 只能由对应生成器重出；`--source-only` 漂移必须同步 manifest。
4. **先统计后删索引**：`sqlite_stat1` 过期会掩盖收益或诱发错选索引；ANALYZE 永远先于任何 DROP 决策。
5. **11 条冗余索引不可直接 DROP**：除 `idx_site_id_aliases_canonical` 外，其余 11 条均需在源码 DDL/迁移/守卫同步清理并新增版本化迁移后才可持久生效，否则重启重建或守卫红。
6. **禁合 main / 禁部署 / 禁 compress**：各分支处于「已推未合并/未部署」，须经审核流水线。

## 7. 附录：已推分支与未完事项

| 分支 | head SHA | PR | 状态 |
|---|---|---|---|
| `fix/dsh-sqlite-index-1225` | `a2fe6272e5175cd396888d6b6ce17e3b5279fe67` | — | 已推未合并/未部署 |
| `docs/dsh-sqlite-index-hygiene-1225` | `cd071af9d08f6a0f2b86113e4fc90a3913935c25` | — | 已推未合并/未部署 |
| `fix/dsh-sqlite-index-registry-1225` | `51da0166e3dd735ac2456f24626a6fc70a41f1f3` | #1621 | 已推未合并/未部署 |
| `docs/dsh-sqlite-migration-drill-1225` | `aade6dc1cf3e47cf2dbb8ab367482bf4086f93f0` | #1631 | 已推未合并/未部署 |

未完事项：① 11 条冗余索引源码清理另单；② 真 PG 未验证（无 `NAVHUB_TEST_DATABASE_URL`）；③ 上述分支与 PR 待审核/合并/部署；④ 真实 `data/navhub.db` 尚未应用 W908 迁移。
