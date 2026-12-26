# SQLite 与 PostgreSQL 索引/迁移声明差异只读核查（W1061，2026-12-25）

- 结论：**ISSUES**（`DDL_SQLITE` 与 `DDL_PG` 的索引名集合在 base/W908/W967 三棵树上**逐项 1:1 对齐**（95/96/97 条），Drizzle schema 声明 80→83 条；但存在 PG 运行时 GIN/trgm 索引、PG 特有列类型与字面量分支、以及 `ANALYZE` vs `PRAGMA optimize` 策略差异，**均不可在 SQLite 副本验证**。本报告为只读核查，未连 PG 真库、未改源码/真库/已推分支）
- 分支 / worktree：`docs/dsh-sqlite-pg-parity-audit-1225` @ `C:/Users/88/Desktop/web/wt-dsh-sqlite-pg-parity-audit-1225`，基线 `github/main 898b606c44315106f16eafa3007243bb60aba5d5`。
- 核查口径：以 `898b606c4`（base）、W908 `fix/dsh-sqlite-index-1225 @ a2fe6272e5175cd396888d6b6ce17e3b5279fe67`、W967 `fix/dsh-sqlite-index-registry-1225 @ 51da0166e3dd735ac2456f24626a6fc70a41f1f3` 三棵树逐行静态对照；W908 与 W967 修改 `driver.ts` 的区段互不重叠，合并后预期索引集合为两者并集。

## 一、证据文件与前置核查命令

| 证据 | 路径 / 分支 @ head | 字节 / 行数 | 用途 |
|---|---|---|---|
| W884 审计 | `deliverables/storage/SQLite慢查询与索引审计-1225.md`（旧树 `cf4852df`） | 20905B / 175 行 | 23 条核心查询、索引清单基线 |
| W908 迁移 | `fix/dsh-sqlite-index-1225` @ `a2fe6272e` | 6 文件 +184/−18 | 覆盖索引 + ANALYZE 迁移 |
| W944 复核 | `deliverables/storage/SQLite索引清理复核-1225.md` @ `cd071af9d` | 11937B / 84 行 | 12 条候选 DROP 与 17 条 DB-only |
| W967 补登记 | `fix/dsh-sqlite-index-registry-1225` @ `51da0166e`（PR #1621） | 5 文件 +134/−5 | 3 条 DB-only 索引双方言声明 |
| W986 演练 | `deliverables/storage/迁移一致性与回滚演练-1225.md` @ `aade6dc1c`（PR #1631） | 7877B / 94 行 | 五阶段副本演练与回滚 SQL |
| W1039 手册 | `deliverables/storage/SQLite索引与迁移治理操作手册-1225.md` @ `ed91c145c`（PR #1646） | 15839B / 212 行 | 四条治理路径操作指南 |

```text
node "$env:TEMP\w1061-names.cjs"   -> EXIT=0
  base DDL_SQLITE=95 DDL_PG=95 ONLY_SQLITE=[] ONLY_PG=[]
  W908 DDL_SQLITE=96 DDL_PG=96 ONLY_SQLITE=[] ONLY_PG=[]
  W967 DDL_SQLITE=97 DDL_PG=97 ONLY_SQLITE=[] ONLY_PG=[]

node scripts/check-schema-parity.mjs   -> EXIT=0
  [schema-parity] 解析基线：DDL_SQLITE 76 表 / DDL_PG 76 表 / COLUMN_ALTERS 85 条 /
    迁移建表 48 表 / Drizzle 建模 63 表 / 有效表 97 张
  [schema-parity] 通过：三源表/列集合一致（豁免 34 条均在生效）。

node scripts/check-generated-consistency.mjs --source-only（W967 分支） -> EXIT=0
  ✓ migration source manifest：28 个依赖文件 / 41 条迁移
```

## 二、DDL_SQLITE / DDL_PG 与 Drizzle schema 逐项行号对照

> `driver.ts` 中 `DDL_SQLITE` 起始行 66（三树一致），`DDL_PG` 起始行 base 1030 / W908 1032 / W967 1034。W908/W967 行号差来自各自新增注释与索引行，不冲突。

| 索引 | W908 `DDL_SQLITE` | W908 `DDL_PG` | W967 `DDL_SQLITE` | W967 `DDL_PG` | Drizzle `schema.ts`（W967） | 声明形态 |
|---|---|---|---|---|---|---|
| `site_facets_key_val_site_idx` | 177 | 1134 | —（W908 独有） | —（W908 独有） | **无** | 双 DDL + 迁移 `migrate.ts:1025`；Drizzle 未声明 |
| `site_facets_lower_key_val_site_idx` | 179 | 1136 | 181 | 1140 | **无** | 双 DDL + `migrate.ts:1003`；Drizzle 未声明（LOWER 表达式索引） |
| `idx_categories_parent_sort` | — | — | 87 | 1055 | `index()` :40 | 双 DDL + `DB_ONLY_PERFORMANCE_INDEX_DDL` + schema |
| `idx_sites_cat_status` | — | — | 136 | 1104 | `index()` :120 | 双 DDL + `DB_ONLY_PERFORMANCE_INDEX_DDL` + schema |
| `idx_sites_browse_covering` | — | — | —（含 DESC/ASC 迁移创建） | — | `index()` :121 | `DB_ONLY_PERFORMANCE_INDEX_DDL` + schema；两方言 DDL 首段不建（依赖新列） |

补充对照（非本轮新增，确认双方言对称）：`sites_url_uniq_v2` 在 `migrate.ts:1055`（W908）/ `1059`（W967）以 `CREATE UNIQUE INDEX ... WHERE deleted_at IS NULL` 双方言共用；`sites_browse_idx_v2` 在 `migrate.ts:1077`（W908）/ `1081`（W967）；`SITES_PATROL_INDEX_DDL` 在 `migrate.ts:962` 定义、`1092`（W908）/ `1096`（W967）引用；`SITE_FACETS_LOWER_INDEX_DDL` / `SITES_ELIG_COVER_INDEX_DDL` 在 `migrate.ts:1003` / `1005` 定义，由 `20261224_facet_summary_indexes` 调用。**Drizzle `schema.ts` 索引声明由 base 80 条增至 W967 83 条**（新增 3 条），共 63 张表建模、97 张有效表（34 条豁免）。

### 2.1 声明差异结论
1. **DDL 名称集合 0 差异**：三棵树 `ONLY_SQLITE=[] ONLY_PG=[]`，双方言索引名严格对称。
2. **Drizzle 覆盖缺口（ISSUES 项 1）**：`site_facets_key_val_site_idx` 与 `site_facets_lower_key_val_site_idx` 仅有双方言 DDL/迁移，无 `schema.ts` `index()` 声明；`sites_elig_cover_idx` 亦然。符合 `schema.ts:117` 既有惯例「部分索引/表达式索引不在此声明（drizzle 声明无 DDL 背书会误导）」，但需在审计台账中显式标注为「DDL-only」，防止误判为漏登记。
3. **部分索引谓词双方言一致**：`sites_url_uniq_v2`、`sites_url_key_uniq`、`categories_slug_idx` 等部分索引在 SQLite/PG 均使用相同 `WHERE` 文本（如 `WHERE deleted_at IS NULL`），无需方言分支。

## 三、PG 特有项（不可在 SQLite 副本验证）

| 项 | 代码位置（W967 / W908） | 内容 | SQLite 侧对应 | 为何 SQLite 副本不可验证 |
|---|---|---|---|---|
| `pg_trgm` 扩展 + 4 GIN 索引 | `driver.ts:2082`（W967）/ `2080`（W908） | `CREATE EXTENSION IF NOT EXISTS pg_trgm` + `sites_title_trgm_idx`、`sites_desc_trgm_idx`、`sites_title_lower_trgm_idx`、`sites_desc_lower_trgm_idx`（`USING gin (... gin_trgm_ops)`）；失败只告警降级 | `sites_substr_fts` FTS5 trigram 虚拟表（`fts.ts:132-143`，真库缺失，W884 实证） | `gin_trgm_ops` 与 `CREATE EXTENSION` 为 PG 专属；SQLite 无扩展模型 |
| `to_tsvector` GIN 全文 | `fts-pg.ts:57-58` | `sites_fts_idx`、`sites_fts_title_idx`（`to_tsvector('simple', coalesce(...))` + GIN） | `sites_fts` external-content FTS5（`fts.ts:62`，真库存在 6760 行） | 分词器、BM25 权重与 `tsquery` 语义完全不同 |
| 7 条 trigram GIN | `fts-pg.ts:69-75` | `sites_trgm_{title,url,desc,pinyin_full,pinyin_initials}_idx`、`tags_trgm_{name,slug}_idx` | 无 | 同上，仅 PG exact 通道 |
| 统计维护策略 | `driver.ts:2022`（W967）/ `2019`（W908）之后 + `raw.pragma("optimize")` at W908 `2021` | PG 侧仅由 `runVersionedMigrations` 内 `ANALYZE` + 迁移 `ANALYZE` 刷新；SQLite 侧 `PRAGMA optimize` 做增量维护 | `PRAGMA optimize` | `PRAGMA optimize` 无 PG 等价；PG autovacuum/analyze 由服务端策略决定 |
| 列类型与字面量分支 | `migrate.ts` `COLUMN_ALTERS` / `driver.ts` `DDL_PG` / `repository/health.ts:134` | `enabled BOOLEAN` vs `INTEGER`、`created_at BIGINT` vs `INTEGER`、`s.health_ok = false` vs `= 0`；`schema-migrations.ts:891` `$1` 绑定 vs `?` | SQLite INTEGER / `?` | 布尔字面量混入参数序列是历史事故（categories INSERT 位置错配），必须真 PG 才能暴露 |
| plpgsql 数据版本触发器 | `migrate.ts:1340-1376` | `CREATE OR REPLACE FUNCTION navhub_bump_data_version() ... LANGUAGE plpgsql` + `FOR EACH STATEMENT` | SQLite `nav_version_%` 触发器 | plpgsql 语法与语句级触发器仅 PG 支持 |
| 迁移锁与事务 | `schema-migrations.ts:215/252/283/306/891/1004` | `pg_advisory_xact_lock` / `client.query` 独占连接 / `$1` 占位符 | `withMigrationTransaction` 复用单连接 | 锁竞争、跨连接事务隔离仅真 PG 可证 |

## 四、不可在 SQLite 副本验证的项目清单（上线前必查）

1. PG 侧 `EXPLAIN` 对 Q02/Q06/Q14 是否真的选中 `idx_sites_cat_status` / `site_facets_key_val_site_idx`（PG 规划器与 SQLite 不同；按存储规范须 `SET enable_seqscan = off` 对比，查后 `RESET`，不接受 `Seq Scan`；旧索引能覆盖时允许任一合适 Index Scan，并断言新索引存在与唯一行为）。
2. `site_facets_key_val_site_idx` 在 PG 上对 `facet_value IN (SELECT value FROM json_each(?))` 的等价写法（PG 使用 `= ANY($1)`，见 `sql-in.ts:66`）是否走 Index Only Scan。
3. `idx_sites_browse_covering` 的 `DESC/ASC` 列序在 PG B-tree 上是否匹配默认列表 `ORDER BY`（SQLite 可双向扫，PG 需方向匹配或部分反向扫）。
4. `pg_trgm` 扩展是否可安装、4+7 条 GIN 索引是否建成；缺失时 `fts-pg.ts:80` 告警降级是否影响 exact 通道结果。
5. `20261225_facet_filter_cover_analyze` 迁移在 PG 上 `ANALYZE` 与 `_schema_migrations` 事务记账（`$1` 绑定）是否成功、checksum 是否为 `v1_facet_filter_cover_analyze`。
6. `migrateDbOnlyPerformanceIndexes` 在 PG 上 `CREATE INDEX IF NOT EXISTS` 三条是否幂等（无锁阻塞、无重复）。
7. 布尔/时间戳字面量与绑定参数是否全部正确（`health_ok = false`、`enabled BOOLEAN`、BIGINT epoch）。

## 五、PG 上线前置条件与验证命令（需 `NAVHUB_TEST_DATABASE_URL`，本单未执行）

```text
# 1) 静态门禁（本机已验证 EXIT=0，不连 PG）
node scripts/check-schema-parity.mjs                    -> 已实跑 EXIT=0（97 表一致）
node scripts/check-generated-consistency.mjs --source-only -> W967 分支已实跑 EXIT=0（28 依赖 / 41 版本）
node scripts/check-pg-suite.mjs                         -> 待跑（e2e 登记清单一致性）
node scripts/typecheck.mjs                              -> W967 分支已实跑 EXIT=0（6 包）

# 2) 真 PG 套件（需设置 NAVHUB_TEST_DATABASE_URL，指向一次性隔离 PG 实例）
pnpm test:pg:suite                                      -> 未验证（无连接串）

# 3) 真 PG 上逐项 EXPLAIN 验收（示例：Q14 / Q02 / Q06）
SET enable_seqscan = off;
EXPLAIN (ANALYZE, BUFFERS)
  SELECT DISTINCT site_id FROM site_facets
  WHERE facet_key = 'access' AND facet_value = ANY(ARRAY['cn_direct']);
-- 断言：Index Only Scan using site_facets_key_val_site_idx；行数与 SQLite 一致

EXPLAIN (ANALYZE, BUFFERS)
  SELECT id FROM sites WHERE deleted_at IS NULL AND category_id = 'reg-global-creation'
    AND status = 'active' ORDER BY popularity_score DESC, sort ASC, trend_score DESC, id ASC LIMIT 100;
-- 断言：Index Scan using idx_sites_cat_status（或更优覆盖索引），无 Seq Scan

EXPLAIN (ANALYZE, BUFFERS)
  SELECT category_id, COUNT(*) FROM sites
  WHERE category_id = ANY(ARRAY['reg-global-creation','reg-long-video','reg-media-toolkit'])
    AND deleted_at IS NULL AND status = 'active' AND enabled = TRUE
  GROUP BY category_id;
-- 断言：Index Scan using idx_sites_cat_status
RESET enable_seqscan;

# 4) 迁移台账与扩展核验
SELECT version, name, checksum FROM _schema_migrations
  WHERE version = '20261225_facet_filter_cover_analyze';
-- 期望 checksum = v1_facet_filter_cover_analyze
SELECT extname FROM pg_extension WHERE extname = 'pg_trgm';
SELECT indexname FROM pg_indexes WHERE indexname IN
  ('site_facets_key_val_site_idx','idx_categories_parent_sort','idx_sites_cat_status','idx_sites_browse_covering');
-- 期望 4 行齐全
```

## 六、边界与未验证声明

- 本单**未连接 PG 真库**（无 `NAVHUB_TEST_DATABASE_URL`），所有 PG 结论均为**静态源码对照**，不得表述为「PG 已验证」；`pnpm test:pg:suite` 与 `node scripts/check-pg-suite.mjs` 未执行。
- 未改任何源码、迁移、manifest、真实 `data/navhub.db` 或已推分支；仅新增本报告。
- SQLite 副本实证（W986 五阶段、23 条核心查询零行数差异、`integrity_check=ok`）**不能外推到 PG 规划器与扩展行为**。
