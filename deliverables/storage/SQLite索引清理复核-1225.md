# SQLite 索引清理复核（W918 / W929，2026-12-25）

- 结论：**ISSUES**（12 个候选索引在 `%TEMP%` 副本上 DROP 后无计划退化、行数一致、`PRAGMA integrity_check=ok`；但其中 **11 个在源码 DDL/迁移/守卫中被声明**，真实库单独 DROP 会在下次启动被 `CREATE INDEX IF NOT EXISTS` 重建或使守卫红，必须配套源码/守卫清理才能持久生效；仅 `idx_site_id_aliases_canonical` 可在不改源码的前提下直接 DROP，其创建脚本 `scripts/dedupe-sites.mjs:760` 若被手工重跑仍会重建。
- 边界：真实 `data/navhub.db` 只读（better-sqlite3 `readonly:true,fileMustExist:true` + `query_only=ON`），**未删任何真实索引、未改源码/迁移 manifest、未跑迁移**；全部 DROP 仅在 `%TEMP%` 副本执行并当场删除。
- 分支 / worktree：`docs/dsh-sqlite-index-hygiene-1225` @ `C:/Users/88/Desktop/web/wt-dsh-sqlite-index-hygiene-1225`，基线 `github/main 898b606c44315106f16eafa3007243bb60aba5d5`。
- 复核依据：W884《SQLite慢查询与索引审计-1225.md》报告 3 组精确重复 + 14 组前缀冗余（按**去重后 12 个短索引**复核）+ DB 有源码未声明 17 个。

## 一、方法、命令原文与 exit code

```text
node "$env:TEMP\w929-inspect.cjs"   # 真库只读：索引清单/sqlite_stat1/表行数
  -> DB_NAMED_INDEXES=167; tags=2692 site_id_aliases=135 llm_usage=265
     categories=257 events=7245 favorites=66 jobs=1054 search_history=250
     site_tags=7769 sites=6760 watch_entries=0
  -> EXIT=0

node "$env:TEMP\w929-refs.cjs"      # 源码/测试/脚本/文档引用闭包核查
  -> 34 个索引名的 DDL 与文件引用清单写入 %TEMP%\w929-refs.json ; EXIT=0

node "$env:TEMP\w929-drop.cjs"      # 副本逐条 DROP 前后 EXPLAIN + 3 次 warm
  -> INTEGRITY=ok DROPPED=12 ; EXIT=0

node "$env:TEMP\w929-regression.cjs"# 副本 DROP 全部 12 条后跑 W884 23 条核心查询回归
  -> CORE_QUERIES=23 PLAN_OR_ROW_DIFFS=0 INTEGRITY=ok ; EXIT=0
```

副本构建：`better-sqlite3` readonly 连接 `await ro.backup(tmp)`（包含 WAL 内容），随后 `ANALYZE` 统一统计口径，逐条 `DROP INDEX IF EXISTS "<name>"`，每个查询跑 3 次 warm 取中位数；跑完 `fs.rmSync(tmp)` 删除。

## 二、12 个候选索引：建表/引用核查 + 副本 DROP 前后证据

> 说明：11/12 个候选在 DROP 前规划器**本来就没有选中它们**（已被同表更长/唯一索引覆盖），因此 DROP 收益是减少写放大与索引体积，而非读提速；`events_kind_idx`、`sites_category_idx` 两条 DROP 后规划器切换到更优的覆盖/复合索引，耗时不升。

| # | 候选索引（DDL） | 建表/引用核查（源码位置） | 副本 DROP 前计划 / warm 中位(ms, 3 次) | 副本 DROP 后计划 / warm 中位(ms) | 行数一致 | 真库持久清理条件 |
|---|---|---|---|---|---|---|
| 1 | `tags_name_idx` `ON tags(name)` | 与 `tags_name_uniq`（UNIQUE, `migrate.ts`、`schema.ts`）精确重复；`migrate.ts:1179` 创建；**守卫 `packages/store/test/browse-index.test.ts:52` 断言其存在** | `SEARCH tags USING INDEX tags_name_uniq` / 0.030 (`[0.182,0.030,0.020]`) | 同计划 / 0.024 (`[0.069,0.024,0.020]`) | 1=1 | 需先删 `migrate.ts:1179` 并改守卫测试，否则重启重建/守卫红 |
| 2 | `idx_site_id_aliases_canonical` `ON site_id_aliases(canonical_site_id)` | 与 `site_id_aliases_canonical_idx`（`driver.ts:162/1160`）精确重复；仅 `scripts/dedupe-sites.mjs:760` 创建，DB-only | `SEARCH site_id_aliases USING INDEX site_id_aliases_canonical_idx` / 0.084 (`[0.178,0.084,0.070]`) | 同计划 / 0.049 (`[0.075,0.049,0.045]`) | 1=1 | **可直接 DROP**（唯一无需改源码的候选）；另建议清理 `dedupe-sites.mjs:760` |
| 3 | `llm_usage_identity_idx` `ON llm_usage(identity, created_at)` | 与 `llm_usage_identity_created_idx ON llm_usage(identity, created_at DESC)` 功能等价（SQLite 双向扫 B-tree）；`migrate.ts:1251` 创建 | `SEARCH llm_usage USING INDEX llm_usage_identity_created_idx` / 0.096 (`[0.248,0.096,0.069]`) | 同计划 / 0.090 (`[0.092,0.068,0.090]`) | 5=5 | 需删 `migrate.ts:1251` 并重出 `migration-source-manifest.json` |
| 4 | `categories_parent_idx` `ON categories(parent_id)` | 为 `idx_categories_parent_sort(parent_id, sort)` 前缀；`driver.ts:85/1049`、`schema.ts:39` 声明 | `SEARCH categories USING INDEX idx_categories_parent_sort` / 0.096 (`[0.307,0.096,0.082]`) | 同计划 / 0.094 (`[0.104,0.094,0.079]`) | 22=22 | 需同步清理 `driver.ts` 双方言 DDL + `schema.ts:39` + `docs/wiki/05-store.md` |
| 5 | `events_identity_idx` `ON events(identity)` | 为 `events_identity_created_idx(identity,created_at)` 与 `events_identity_query_site_idx(identity,query,site_id)` 前缀；`driver.ts`、`migrate.ts:1124`、`events-replay.ts`、`schema.ts:475` | `SEARCH events USING INDEX events_identity_created_idx` / 0.072 (`[0.191,0.072,0.064]`) | 同计划 / 0.089 (`[0.098,0.068,0.089]`) | 1=1 | 需同步清理 `driver.ts`/`migrate.ts:1124`/`events-replay.ts`/`schema.ts` |
| 6 | `events_kind_idx` `ON events(kind)` | 为 `events_search_idx(kind,created_at,query)` 前缀；`driver.ts:358/1293`、`schema.ts:472` | `SEARCH events USING COVERING INDEX events_kind_idx` / 0.268 (`[0.353,0.268,0.252]`) | `COVERING INDEX events_search_idx` / 0.218 (`[0.242,0.218,0.217]`) | 1=1 | 需同步清理 `driver.ts` 双方言 DDL + `schema.ts:472` |
| 7 | `favorites_user_idx` `ON favorites(user_id)` | 为 `favorites_user_site_idx`/`created`/`folder`/`updated` 4 个 `(user_id,...)` 前缀；`driver.ts:456/1383`、`schema.ts:623` | `SEARCH favorites USING INDEX favorites_user_updated_idx` / 0.064 (`[0.169,0.064,0.056]`) | 同计划 / 0.063 (`[0.070,0.061,0.063]`) | 1=1 | 需同步清理 `driver.ts` 双方言 DDL + `schema.ts:623` |
| 8 | `jobs_status_idx` `ON jobs(status)` | 为 `jobs_next_run_idx`/`jobs_status_created_idx` 前缀；`jobs-schema.ts:26/43`、`schema.ts:519` | `SEARCH jobs USING COVERING INDEX jobs_status_created_idx` / 0.418 (`[0.418,0.626,0.190]`) | 同计划 / 0.098 (`[0.098,0.174,0.081]`) | 20=20 | 需同步清理 `jobs-schema.ts` 双方言 DDL + `schema.ts:519` |
| 9 | `search_history_user_idx` `ON search_history(user_id)` | 为 `search_history_user_created_idx(user_id,created_at DESC,id DESC)` 前缀；`driver.ts:599/1526`、`schema.ts:664` | `SEARCH search_history USING COVERING INDEX search_history_user_created_idx` / 0.060 (`[0.102,0.060,0.058]`) | 同计划 / 0.053 (`[0.074,0.053,0.052]`) | 1=1 | 需同步清理 `driver.ts` 双方言 DDL + `schema.ts:664` |
| 10 | `site_tags_site_idx` `ON site_tags(site_id)` | 为 `site_tags_unique_idx(site_id,tag_id)` 前缀；`driver.ts:167/1122`、`schema.ts:161`，W884 Q04/Q17 实测已走后者 | `SEARCH site_tags USING COVERING INDEX site_tags_unique_idx` / 0.057 (`[0.201,0.057,0.047]`) | 同计划 / 0.060 (`[0.081,0.060,0.050]`) | 2=2 | 需同步清理 `driver.ts` 双方言 DDL + `schema.ts:161` |
| 11 | `sites_category_idx` `ON sites(category_id)` | 为 `idx_sites_cat_status(category_id,status)` 前缀；`driver.ts:132/1096`、`schema.ts:112` | `SEARCH sites USING INDEX sites_category_idx` / 0.117 (`[0.462,0.117,0.098]`) | `SEARCH sites USING INDEX idx_sites_cat_status` / 0.076 (`[0.132,0.076,0.068]`) | 10=10 | 需同步清理 `driver.ts` 双方言 DDL + `schema.ts:112`；同时须把 `idx_sites_cat_status` 补登记到源码（见第三节） |
| 12 | `watch_entries_user_idx` `ON watch_entries(user_id)` | 为 `watch_entries_user_key_idx(user_id,drama_key)` 前缀；`driver.ts:530/1457` | `SEARCH watch_entries USING COVERING INDEX watch_entries_user_key_idx` / 0.012 (`[0.031,0.012,0.010]`) | 同计划 / 0.022 (`[0.024,0.014,0.022]`) | 0=0 | 需同步清理 `driver.ts` 双方言 DDL |

注：`llm_usage_identity_created_idx` 的 `DESC` 与 `llm_usage_identity_idx` 的 `ASC` 在 SQLite 中同属可双向遍历的 B-tree，Q 顺序 `ORDER BY created_at DESC` 实测直接选中 `llm_usage_identity_created_idx`（行 3 证据）。

## 三、DB 有而源码未声明 17 个的逐项处置

`node "$env:TEMP\w929-refs.cjs"`（exit 0）逐名核对真库 `sqlite_master` 与工作树 `packages/`/`apps/`/`scripts/`/`docs/` 引用：

| 类别 | 索引 | 核查结论与处置 |
|---|---|---|
| 可 DROP（1） | `idx_site_id_aliases_canonical` | 与 `site_id_aliases_canonical_idx` 精确重复（上文 #2），唯一可单独 DROP |
| 必须保留并补登记（2） | `idx_categories_parent_sort (parent_id,sort)`、`idx_sites_cat_status (category_id,status)` | 均**无任何源码声明**（refs=0），但被规划器实际选中：前者服务 `categories` 排序（上文 #4），后者服务 W884/W896 Q02/Q06（warm 中位 6.395→0.373ms / 3.5→0.128ms）与上文 #11。禁 DROP，须补登记入 `schema.ts`/`driver.ts` 防止新库缺索引 |
| 已由版本化迁移创建（14） | `crawl_tasks_running_host_idx`、`events_event_id_null_site_uniq`、`events_identity_query_site_idx`、`jobs_dedupe_live_idx`、`plugin_taps_enabled_idx`、`scene_favorites_identity_idx`、`scene_generated_created_idx`、`scene_submissions_identity_idx`、`scene_submissions_scene_idx`、`site_healing_proposals_active_idx`、`site_healing_proposals_site_idx`、`site_healing_proposals_status_idx`、`sites_url_key_uniq`（及 `idx_sites_browse_covering` 见下） | 均在 `packages/store/src/migrations/*.ts` + `schema-migrations.ts` + `migration-source-manifest.json` 登记（其中 `events_identity_query_site_idx`、`sites_url_key_uniq` 也在 `driver.ts`），含唯一约束与性能索引，**全部保留**；DB-only 仅因 manifest 生成口径未把 `migrations/*.ts` 的索引计入 `schema.ts` 声明集合 |
| 共享规划索引（1） | `idx_sites_browse_covering (deleted_at, popularity_score DESC, sort ASC, trend_score DESC, id ASC)` | `docs/DIVERGENCE-INTEGRATION-PLAN-2026-12-17.md` 提及，W884 Q01/Q02/Q03 实测为默认列表驱动索引，**必须保留**，建议补登记到 `schema.ts` |

## 四、全量核心查询回归（副本 DROP 全部 12 条）

在 `%TEMP%\w929-reg-copy.db` 上先 `ANALYZE` 取基线，再依次 DROP 12 条候选，跑 W884 的 23 条核心查询（列表/搜索/分面/分类计数/详情/平替/健康）：

```text
node "$env:TEMP\w929-regression.cjs"
  -> CORE_QUERIES=23 PLAN_OR_ROW_DIFFS=0 INTEGRITY=ok
  -> EXIT=0
```

即 23 条查询的执行计划与返回行数**零差异**，副本库完整性 `ok`。

## 五、建议执行顺序与回滚（供后续独立工单实施，本单不执行）

1. **可直接执行（1 条）**：`DROP INDEX IF EXISTS idx_site_id_aliases_canonical;`（并清理 `scripts/dedupe-sites.mjs:760` 防脚本重跑）。
2. **配套源码清理后再 DROP（11 条）**：按第二节「真库持久清理条件」逐条删除 `driver.ts`（SQLite/PG 双侧）、`schema.ts`、`migrate.ts`、`jobs-schema.ts` 声明与 `browse-index.test.ts:52` 断言，新增版本化迁移执行 `DROP INDEX IF EXISTS`，重出 `migration-source-manifest.json`，全量 typecheck + 定向 vitest + pre-commit/pre-push 全绿后才升生产。
3. **补登记而非删除（3 条）**：`idx_sites_cat_status`、`idx_categories_parent_sort`、`idx_sites_browse_covering`。
4. **回滚方案**：每条 DROP 的原 DDL 已列在第二节表首列；回滚按版本化迁移新增 `CREATE INDEX IF EXISTS ...` 并 `ANALYZE` 即可，无数据损失（纯索引）。

## 六、边界与未验证项

- 真实 `data/navhub.db` 未被写入或删除任何索引；全部 DROP 与 `ANALYZE` 仅作用于 `%TEMP%` 副本并已删除（`w929-drop-copy.db`、`w929-reg-copy.db` 不存在）。
- 耗时为共享机器上 3 次 warm 实测中位数，毫秒级小值受调度抖动影响；结论以 EXPLAIN 计划结构与行数一致性为准。
- PG 真库未验证（无 `NAVHUB_TEST_DATABASE_URL`）；本报告仅覆盖 SQLite 真库副本实证与源码静态对照。
