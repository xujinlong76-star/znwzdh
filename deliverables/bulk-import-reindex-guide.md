# 检索索引防御式重算入口（W285）

## 更正（实证，先于结论）

W277 发言假设「`insertSitesBulk({hydrate:false})` 跳过索引列」——**经源码与实测证伪**：
`packages/store/src/repository/sites.ts:716` 的 INSERT 已写入 `index.ftsTokens / pinyinFull / pinyinInitials`（由 `buildIndexFields` 算好）；`:759` 的 `hydrate:false` 早退只跳过**回读站点对象**，不跳过索引写入。实测：hydrate:false 导入后 `fts_tokens` 非空、搜索可命中。因此「+1242 导入会静默漏召回」的风险**不存在**，本单不再声称它存在。

## 防御入口（仍有价值，给所有批量写路径）

索引列可能因迁移遗漏、手工改库、跨进程异常等变成空值，导致**静默漏召回**（无报错、无空结果，本该命中的站点消失）。提供零参数幂等入口，任何批量写收尾可调用：

```ts
const fixed = await repo.reindexAllSiteSearch();  // 只修活跃空索引站点，幂等，第二遍返回 0
```

## 为什么是零参数入口

原有 `reindexSiteSearch(rows)`（sites.ts:866 / repository.ts:417）要求调用方传 `SiteSearchIndexInput[]`（id/title/description/url）。导入方只关心「导完了」，不该被要求再构造一遍这些字段。新增的 `reindexAllSiteSearch(limit=50000)`（sites.ts，门面 repository.ts:421）：
- 只扫 `deleted_at IS NULL AND enabled` 且三列任一为空的活跃站点，分片 500 行；
- 复用零回读批量 CASE UPDATE（reindexSiteSearch），不重写 title/description；
- **幂等**：第二遍筛不到空索引行，返回 0；
- 跳过软删/停用站点（它们的空索引不影响搜索）；
- 方言安全：`enabled = ?` 走绑定参数（SQLite 1 / PG true）。

## 验收（导入方跑完照此核）

```
node scripts/check-site-search-index.mjs
```
输出 `活跃站点缺检索索引列计数：0 / PASS 活跃站点检索索引列覆盖率 100%`，exit 0 即合格；`--json` 输出 `{"missingActiveSites":0}`。脚本只读，库复制到临时目录打开，不碰 `data/navhub.db` 本体。

## 当前实测基线（本机库）

```
$ node scripts/check-site-search-index.mjs
活跃站点缺检索索引列计数：0
 PASS 活跃站点检索索引列覆盖率 100%
=== CHECK_EXIT=0 ===
```

## 边界

本单不动任何导入方文件（apps/api/src/jobs.ts:2307、seed.ts、storage.ts 均在途或属他人目录）；只提供 store 侧防御入口 + 验收脚本 + 本说明。门禁化（并入 prepush/CI）需双签后另排，本单不接线、不改阈值。
