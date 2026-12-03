# 爬取库可达性治理契约提案（W303 · 双签前，不实施）

- 状态：**提案**，先契约后编码，架构师+总管双签后才实施；本单未改任何代码/索引/数据。
- 基线：HEAD `e73b243d`；实算对象 `data/navhub.db` 的**临时只读副本**（复制到 `%TEMP%`，不碰本体）。
- 已达口径（总管定版）：在架=`deleted_at IS NULL AND enabled=1`；活跃=在架且 `status='active'`。

## 1. 现状实算（每个数字带命令）

取数方式：临时脚本 `C:\Users\88\AppData\Local\Temp\w303-probe.mjs`（仓库外），`better-sqlite3` 只读打开副本，逐条 `db.prepare(sql).get/all()`。以下为命令原文与实际输出。

| 指标 | SQL（脚本内原样） | 实测 |
|---|---|---|
| sites 总数 | `SELECT COUNT(*) AS total FROM sites` | **6312** |
| 墓碑（deleted_at 非空） | `SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NOT NULL` | **272** |
| 在架 | `SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL AND enabled = 1` | **6040** |
| 活跃（在架且 status=active） | `SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL AND enabled = 1 AND status = 'active'` | **6024** |
| 停用（enabled=0 且未删） | `SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL AND enabled = 0` | **0** |
| 墓碑 status 分布 | `SELECT status, COUNT(*) AS n FROM sites WHERE deleted_at IS NOT NULL GROUP BY status ORDER BY n DESC` | active **267** / broken **5** |
| 墓碑 enabled 分布 | `SELECT enabled, COUNT(*) AS n FROM sites WHERE deleted_at IS NOT NULL GROUP BY enabled` | 全为 **1**（下架靠 deleted_at，不靠 enabled） |
| 墓碑巡检分布 | `SELECT CASE WHEN last_checked_at IS NULL THEN 'unchecked' ELSE 'checked' END AS probe, COUNT(*) AS n FROM sites WHERE deleted_at IS NOT NULL GROUP BY probe` | checked **200** / unchecked **72** |
| sites_fts 行数 | `SELECT COUNT(*) AS n FROM sites_fts` | **6312**（与全表同数，含墓碑） |
| sites_fts_docsize 行数 | `SELECT COUNT(*) AS n FROM sites_fts_docsize` | **6312** |
| fts_tokens 非空 | `SELECT COUNT(*) AS n FROM sites WHERE fts_tokens IS NOT NULL AND fts_tokens <> ''` | **6312** |
| 其中墓碑且 fts_tokens 非空 | `SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NOT NULL AND fts_tokens IS NOT NULL AND fts_tokens <> ''` | **272**（墓碑全带索引词） |

脚本执行：`node C:\Users\88\AppData\Local\Temp\w303-probe.mjs` → 上表全部输出，**EXIT=0**。

### 墓碑在搜索里是否可召回（实测，明确答案）

- 样本：墓碑站点 `id=154502e4-…`，title=`LangGraph`，`deleted_at=1793985144610`，fts_tokens 非空。
- 索引层：`sites_fts MATCH '"LangGraph"'` 命中 **4 行 rowid**（80/166/3423/4968），回表后：
  - `5d4772e7-…` deleted_at=null（**在架**）
  - `154502e4-…` deleted_at=1793985144610（**墓碑**）
  - `133ee371-…` deleted_at=1793985144610（**墓碑**）
  - `55f9c02d-…` deleted_at=1795177784783（**墓碑**）
- **答案：FTS 索引层墓碑会被 MATCH 命中（4 行里 3 行是墓碑）；但生产搜索路径在 SQL 里过滤**——`fts.ts:207-208` `AND sites.deleted_at IS NULL AND sites.enabled = 1`，exact/pinyin 通道同样带 `deleted_at IS NULL AND enabled`（`search.ts:1279/1372`）。**所以用户可见结果不含墓碑；墓碑只占索引体积与 MATCH 候选，不泄漏到 UI。**

## 2. 四态语义与转换条件（待双签）

| 态 | 定义（SQL 谓词） | 当前数量 | 含义 | 允许转换 |
|---|---|---|---|---|
| 墓碑（tombstone） | `deleted_at IS NOT NULL` | 272 | 已下架，保留行与 id 作历史/别名承接 | → 不可自动复活；人工显式 `deleted_at=NULL` 才回在架，且须重算索引 |
| 在架（listed） | `deleted_at IS NULL AND enabled = 1` | 6040 | 对用户可见的候选集 | → 活跃（status=active）/ 停用（status 非 active，如 broken）；→ 墓碑（下架写 deleted_at） |
| 活跃（active） | 在架且 `status='active'` | 6024 | 在架且健康可推荐，参与排序加权 | → 降级为在架非活跃（巡检失败写 status=broken）；→ 墓碑 |
| 可达（reachable） | **本提案待定义**：建议=活跃且最近一次巡检可用（`health_ok=1` 或 `http_status=2xx`），不单看 status | 待定义 | 真正可访问、可推荐的站点 | 由巡检状态驱动，非人工写 |

**口径要点**：墓碑 272 中 267 仍 `status='active'`、全部 `enabled=1`——「下架」只由 `deleted_at` 表达，status/enabled 与墓碑正交。这正是必须把「可达性」单独定义、不能复用 status/enabled 的原因。

## 3. 方案对比（≥2，含基线；不预设结论）

**方案 0（基线：什么都不改）**
- 保持墓碑在 sites_fts 与 fts_tokens 中，靠查询层 `deleted_at IS NULL AND enabled=1` 过滤。
- 收益：零改动、零迁移风险；功能上墓碑不泄漏 UI。
- 代价：索引含 272/6312≈4.3% 墓碑行；MATCH 候选被墓碑占用（样本 4 命中 3 墓碑），规模越大浪费越多；「下架是否还该被索引」没有明示契约，下一个人可能误删过滤条件。
- 回滚位：无（未改）。

**方案 1（墓碑出索引：写路径 + 一次性清理）**
- 下架时同步从 `sites_fts` 删除对应行 / 清空 `fts_tokens`；一次性迁移把现有 272 墓碑的索引词清掉；查询层过滤保留作双保险。
- 收益：索引只含在架站点，MATCH 候选干净；「墓碑不召回」从查询层约定升级为数据层事实。
- 代价：中改——下架路径（deleteSite）与批量恢复路径都要同步维护索引；需双方言迁移 + 272 行回填；复活站点要重算索引（已有 `reindexSiteSearch`，W208 防御入口可复用）。
- 回滚位：回填备份 `deleted_at/fts_tokens` 原值表；索引可重建（`SqliteFtsStore.rebuild()` / PG `rebuild()` 空实现，PG 侧需另建表达式索引）；清空 fts_tokens 的 272 行可由 `reindexAllSiteSearch` 恢复。

**方案 2（归档表：墓碑移出 sites）**
- 新建 `sites_archive`，下架时把整行搬过去，sites 只留在架；FTS 外部内容表自然不含墓碑。
- 收益：主表/索引彻底干净，归档可独立保留历史；语义最清晰。
- 代价：大改——所有按 site_id 的关联表（events/favorites/site_tags/…）都要决定级联或保留墓碑 id；查询跨表要 union 才看得到历史；迁移与回归面远超本问题。
- 回滚位：归档表 DROP + 数据回灌 sites（需事务 + 全量回归）。

## 4. 推荐（对比后给出，非预设）

**推荐方案 1，但拆成两步走**：
1. 先契约化「墓碑不进 FTS」的语义并在查询层加一条守卫测试（钉住 fts.ts:207-208 过滤不被误删）——小改、零迁移；
2. 再评估是否值得一次性清 272 墓碑索引词（方案 1 的数据层部分）——收益仅 4.3% 索引体积，等规模到千级墓碑再做更划算。

**不建议方案 2**：现有 272 墓碑里 267 仍 status=active，说明「下架」可能是批量操作而非终态，移出主表的不可逆成本高。

## 5. 风险与未决

- **索引与查询层双口径**：当前墓碑在索引、不在结果——若有人只看 sites_fts 计数（6312=全表）会误判「索引全绿」，需把「墓碑占比」纳入健康指标（本提案不改门禁）。
- **复检周期未定**：墓碑中 72 条从未巡检（unchecked），是否对墓碑再爬/复检、周期多少，契约未定——本提案只列问题，不替运营决策。
- **PG 侧未知**：本机无 NAVHUB_TEST_DATABASE_URL，PG 下 sites_fts 等价物（tsvector GIN 表达式索引）对墓碑的行为**未验证 PG 真库**；方案 1 的 PG 实施需真库复验。
- **双签前不动代码**：本单只读实算，实施等架构师+总管签字。

## 6. 边界确认

未改 packages/store 代码/索引实现、未改数据、未 commit/push；临时脚本在仓库外 `%TEMP%`，已按只读副本取数，结束清理。
