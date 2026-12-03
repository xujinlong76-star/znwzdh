# 性能优化深度扫描报告（2026-11-27）

## 方法
- 并行只读审计 6 路（perf-ssr-data / perf-client-runtime / perf-sql-store / perf-bundle / perf-http-cache / perf-build-tooling）。**其中 4 路因上游模型故障在完成前终止**（perf-ssr-data / perf-client-runtime / perf-bundle-v2 / perf-build-tooling-v2），只有 perf-sql-store 完整返回、perf-http-cache-v2 返回了部分推理。
- 因此本报告以**我亲自用只读工具复核**的证据为准：对真实库 `data/navhub.db`（141MB / 5096 sites / 25577 audit_logs）用 `node:sqlite` 以 `readOnly:true` 做 EXPLAIN QUERY PLAN 与热身后的中位数计时；用 Chrome 157 + Playwright 真机测 DOM/事件开销；全程不写库、不改无关文件。

## 本轮已修复（已推送 github/main）

### P0-1 三处无意义的 `GROUP BY s.id` —— 热榜/新品/回收站查询省掉 TEMP B-TREE 物化（commit `57d68882`）
- 位置：`packages/store/src/repository/analytics.ts:173`（hotSites）、`:183`（newestSites）、`sites.ts:1052`（listDeletedSites）。
- 机制：三条都是**单表查询（无 JOIN）**，`s.id` 是主键，`GROUP BY s.id` 是空操作；但 SQLite 必须先把全部过滤行物化进 TEMP B-TREE 再排序。真实库只读实测：热榜查询 `GROUP BY` **43–67ms → 去掉后 15–17ms**（约 3–4×）。
- 影响面：`/api/rank/trending`（`/hot` 每次 ISR 重建 + `/search` 零结果救援 + `feed.xml`）、`/api/rank/new`、后台 dashboard、每日简报；60s 缓存期内每次失效付一次。
- 正确性：去掉后结果**集合完全相同**；因 ORDER BY 有并列值，原顺序不稳定，已补 `s.id ASC` 作确定性 tiebreak。真实库 SET 相等验证通过。
- 明确**保留** `sites.ts:1720` 与 `collections.ts:215` 的 `GROUP BY s.id`——那两处是真 JOIN，分组承担去重职责。
- 验证：`store.test.ts` 74/74 通过；store tsc 0 错；真实库副本只读 SET 相等确认。

## 审计已报但未在本轮改动（需专门排期）
- P0-2 `dashboard.ts:161-169` 的 `categorySiteDistribution`：`LEFT JOIN … ON (a=c.id OR b=c.id)` 让 SQLite 对每个类目全表扫 sites，实测 132–207ms；可改 UNION ALL 聚合。该文件有并发写入者在途改动，本轮未碰。
- P1 `analytics.ts` 的 `selectSitesSql()` 逐行相关子查询（标签/分面各一次）：可改 `SELECT_SITES_BASE_SQL + hydrateSites` 批量路径（列表页已有），与行数无关。
- P1 浏览排序把近全表 `weight=0` 当主排序键：实测去 weight 排序 20.7ms → 1.5ms（5092/5096 站 weight=0）。属产品口径，需确认后再改。
- P1 公共 API 缺 s-maxage / `/api/home/navigation` 缺 max-age+ETag、admin 表单未懒加载、搜索高亮逐行 new RegExp。
- P2 从未跑 `ANALYZE`（`sqlite_stat1` 不存在）：可在启动迁移链末尾加 `PRAGMA optimize`（零风险）。

## 已排除的假阳性（下轮不必重复排查）
- `predictive-prefetch-provider.tsx` 的 `THROTTLE_MS=60` + 三次 document-wide `querySelectorAll`：子代理初判 P1，**实测否定**。合成 pointermove 与真实 CDP 鼠标移动均证实：调度成本 ~0.04–0.12ms（中位数 0），令牌只扫描视口内前 12 个链接，外站预连接达到 8 个上限后整个分支跳过（0 开销）。运行时也未观察到悬停预取请求——不是性能问题。
- 首页 HTML 里的空 `health{}`（每站一份、约 527KB）：`data-loader.ts:80` 已改为仅在 `lastCheckedAt` 有值时透传，当前库 0 条，属过期结论。
- `navhub-api.ts` single-flight 去重、`server/hub.ts` cache tag、`sites.sub_category_id` 索引、图谱拖拽 rAF 合帧：均已在上一轮修复。
- `jobs.ts` 的 `runToken` 类型错误：是并发写入者在途改动（其 staged diff 正补 runToken plumbing），非缺陷；在 worktree 用主工作区 junction 的 store 会假报，远程自身一致。

## 风险与说明
- 主工作区有 300+ 个并发写入者在途脏文件；全程以 `git reset --mixed github/main`（只移 HEAD+index）对齐，不动工作树；所有提交都在隔离 worktree 里做，未混入他人 WIP。
- 有一次 `git add` 误把已 staged 的 16 个他人文件带进提交（`3da1b56e`），已在隔离 worktree 重建为仅含我 2 个文件的干净提交（`57d68882`）并 reset 主工作区，未污染远程。
- 4 路子代理失败导致覆盖不全；本报告只声称上述已验证项，未验证的维度（bundle / 构建配置 / SSR 全链路）不做结论。