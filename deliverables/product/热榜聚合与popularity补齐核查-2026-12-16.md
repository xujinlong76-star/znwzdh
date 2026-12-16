# 两项核查：热榜聚合同型全表查询 + popularity 44 站无条目补齐算法 · 2026-12-16

> 产出：产品经理（只读核查，不改 packages/store driver/migrate，不碰生产库，未提交未推送）。
> 基线：本地 HEAD=59d2fa08b；PR#796 方向分支 remotes/github/fix/search-analytics-cache-1216（75479638c 覆盖索引+60s 缓存、e9e97f9b7 行数压缩）**尚未合入 HEAD**。

## 一、PR#796 方向核查：还有没有同型「全表/全窗口聚合打满 API」的查询

### 1.1 已确认问题（PR#796 本身）
- 事故根因：`search.ts:325`（零结果分支）与 `search.ts:118-119`（/api/search/hotwords）调 `suggestableTopQueries(180,30)` + `zeroResultQueries(180,30)` 两条全窗口 GROUP BY + `COUNT(DISTINCT identity)`。
- 本地 EXPLAIN：suggestable 走 events_search_idx 但 **USE TEMP B-TREE FOR GROUP BY / count(DISTINCT) / ORDER BY**；缺 identity 列 → 每行回表；zeroResult 虽 COVERING 但同样 TEMP B-TREE。
- 这些路由的 `cache: { maxAge: 20/60 }` 只是**响应头**（server.ts:692-755），不在 API 进程内缓存 → 每个请求仍执行全窗口 SQL。这就是 PR#796 要加进程内 60s 缓存的原因（75479638c 引入 analyticsCache，before 历史快照绕过）。
- 同型风险（`repo.topQueries(days,20)`）：`analytics.ts:10-16` 同样全窗口 GROUP BY，调用点 `stats.ts:72`（/api/admin/dashboard/search-ai，scope read）和 `stats.ts:241`（/api/admin/stats/trends，scope read、**无 route cache 声明**）。开放模式下匿名可调 read 路由（server.ts:827-840 开放模式 scopes 赋 admin），管理接口也能成为放大面。

### 1.2 其余全窗口/全表事件聚合排查（本轮全部实读 + EXPLAIN）

| 查询 | 位置 | 窗口/索引 | 调用路由/缓存 | 同型风险 |
|---|---|---|---|---|
| `getPluginFunnel(days)` `SELECT date(created_at/1000) d,kind,COUNT(*) FROM events WHERE kind IN (5种) AND created_at>=? GROUP BY d,kind` | `plugins.ts:2857-2864` | 最多 90 天；events_search_idx(kind,created_at,query) 不含 date 表达式 → TEMP B-TREE | `/api/admin/plugins/funnel` scope admin、cache maxAge 0 → **无缓存，每次真算**；`/api/admin/plugins` 页面可能轮询 | **高：同型**，公开（开放模式）可达；建议同款 60s 进程内缓存或独立日聚合 |
| `clickCountsSince` / `favoriteCountsSince` | `behavior.ts:60,71` | 7 天窗口 GROUP BY site_id；favorites 走 SCAN favorites_site_idx | `rank-recompute.task.ts:39-40` 每小时任务调用 | 中：后台任务非请求路径；events 无 created_at+kind+site_id 联合索引 → 扫 7 天 |
| `dashboardOverview` events 聚合 `WHERE created_at>=24h GROUP BY kind` | `dashboard.ts:93` | 24h + 已有 cachedDashboardOverview 30s 缓存（stats-cache.ts） | `/api/admin/dashboard/overview` scope read | 低：已缓存 |
| `lastRecomputeRankAt` `MAX(created_at) WHERE kind='recompute_rank'` | `analytics.ts:165-167` | EXPLAIN 走 COVERING events_search_idx (kind=?) | `rank.ts:77`（/api/rank 公共）每次请求；`main.ts:158` 启动 | **中**：COVERING 扫 kind 全部索引行取 MAX，随事件增长变慢；无缓存。建议覆盖索引 `(kind, created_at)` 或短缓存 |
| `copilotEventSummary` / `sceneEventSummary` | `events.ts:452-461,673-682` | 24h/90d，LIMIT CAP 截断 | `/api/admin/dashboard/...` scope read，cache 10s 仅响应头 | 中低：有 LIMIT CAP 上限，但无进程内缓存 |
| `plugin telemetry` `events WHERE kind IN(plugin_*) GROUP BY d` | `plugins.ts:2932-2935` | 时间窗按 meta LIKE 过滤 | `/api/admin/plugins/metrics` admin，无 cache 声明 | 中：同型按天聚合，无缓存 |
| `userCenterMetrics` DAU 7d + favorites 分布 | `dashboard.ts:172-191` | 7 天 GROUP BY day_bucket；favorites 全表 GROUP BY user_id | dashboardOverview 内 → 30s 缓存 | 低：已缓存 |
| `taxonomy-governance` zeroResultQueries(30,50) + sites 全量 title/en 读取 | `taxonomy-governance.ts:424-430` | 30 天；sites 全表读 | admin 治理任务 | 低：后台、非请求路径 |
| `search-ctr.ts`、`identity.ts`、`user-data.ts` 的 events 查询 | 见 grep | 带 identity 等值/limit | 身份域/导出 | 低：按 identity 索引或 LIMIT |

### 1.3 建议（按性价比，供架构/存储评估；不改 driver/migrate）
1. **先合 PR#796**（已有覆盖索引+60s 缓存），它同时修 suggestableTopQueries/zeroResultQueries 两条——但注意：PR 分支未进 HEAD，且 e9e97f9b7 压缩基线改动了 driver.ts/migrate.ts（与本次「不碰 driver/migrate」约束冲突，需存储算法师合入时审）。
2. **同型补缓存**：给 `getPluginFunnel`、`getPluginTelemetry`、`lastRecomputeRankAt`、`topQueries`/`zeroResultQueries` 管理调用加同一套 WeakMap TTL 缓存（60s），键含 days/limit；`/api/admin/stats/trends` 补 route cache `maxAge: 60` 至少挡浏览器/CDN。
3. **索引**：`lastRecomputeRankAt` 可走 `events_search_idx(kind,created_at)` 已有列但依赖索引键顺序；若要彻底 COVERING 可在迁移里加 `(kind, created_at)` 或复用 PR 的 `events_suggest_cover_idx(kind,created_at,query,identity)`（它对 kind='recompute_rank' 的 MAX 也覆盖 created_at 第 2 列？需 architect 核 SQLite 索引列顺序）。
4. **防放大面**：`/api/admin/*` 在开放模式下匿名可调（server.ts 开放模式给 admin scopes）——管理重查询加缓存+限流；生产应开 authRequired 或在 nginx 层限制 /api/admin。

## 二、popularity 44 站无条目（非 www 形态差）的数据补齐算法

### 2.1 口径与实跑
- 事实源：`apps/api/src/popularity-data.json`（6689 entries，由 scripts/build-popularity-data.mjs 从 tranco/majestic/umbrella/crux/cc 生成）。
- 匹配：`repository/popularity.ts:70-120` `applyPopularityScores` 用 `id` 优先、`canonicalizeUrl`（types.ts:510-560）次之。
- 本地实跑（navigation.json 1636 条，按 id→canonicalUrl 匹配）：matchedById 1161、matchedByUrl 426、**unmatched 49**（与分支提交 748069726 的 49 一致）。
- 分支 `fix/popularity-loose-match-1216` 的 748069726 已加第三级「宽松键」（剥 www、scheme 不敏感）救回 5 站（微博/Midjourney/PromptBase/36氪/XMind），**剩 44 站无条目**。
- 本轮分类 49 站：sameHost（同域不同路径，domain 有条目）18、subOrParent（子域/父域，如 gitlab→about.gitlab.com、58→bj.58.com、caiyunapp→h5）4、none（数据文件完全无该域）27。

### 2.2 44 站无条目怎么补——分级算法（只用现有数据源，不改生产库）
1. **L0 已有数据补全（零新数据）**：
   - 18 站 sameHost：数据文件里同 host 已有条目（如 deepL.com/write 分数 55.08、midjourney.com/ 56.92、xmind.cn 29.95）——**按 host 取该域条目分数作为站点评分**，不要让 canonicalizeUrl 路径精确匹配卡死。需声明：这是「域知名度」不是「页面知名度」，来源标记 `popularity_source = 'host-match:<原source>'`，score 上限不因此抬到 100（沿用原域分）。
   - 4 站 subOrParent：取父域条目（gitlab.com 59.55、58.com 43.84、superhuman.com 39.84、caiyunapp.com 28.84）；同样标 `parent-domain` 来源，歧义（多父域）跳过不猜。
   - 这 49 站按本轮明细拆为 sameHost 18 + subOrParent 4 + none 27。其中 5 站（微博/Midjourney/PromptBase/36氪/XMind）已被分支宽松键（www/scheme）救回（属 sameHost 子集），救回后剩 44 = sameHost 13 + subOrParent 4 + none 27。可立即由「host 回退 / 父域回退」补齐的是 17 站（13+4）；27 站 none 才是数据文件完全无条目、需另定策略。与分支提交日志「44 站无条目」口径一致：49 - 5 = 44。
2. **L1 数据文件缺口 27 站（域名从未进任何榜单）**：
   - 现状数据源 tranco/majestic/umbrella/crux/cc 是「全网域名榜」；这 27 站（如 Copymatic、Seedance、Quest AI、Booth.ai、Hour One、VoxCraft、Artssy、ChatArt、NextCut、PagePop、Prodia、Tavafa、bubbleloop、GemDesign、Magic Design、Pimento、jiansheji、Excelly-AI、DramaBox、阿里云盘、探探、SourceHut、Fairies/domains.atom.com、telehire 等；露出的每个名字均来自本轮 unmatched 实跑明细）多为新站/小众 AI 工具或已换域（阿里云盘已并入阿里云盘/夸克？），traffic 榜天然覆盖不到。
   - **补法 A（推荐，低成本）**：降级「无条目→不强行给分」，在 UI/排序上按 `popularity_score=0` 处理（已有契约：0 且 source 空 = 未评估），不要用假的分数塞满；仅在站点详情标注「暂无公开热度数据」诚实呈现。
   - **补法 B（若要补分）**：用站内自有信号做「内部知名度」——`events` 的 click/favorite（7日/30日）、`visit_count`、`site_facets`、`search_ctr` 表已有；按 `popularity_backfill` 同样幂等写回，但 `popularity_source='internal:<窗口>'` 与外部榜单分区分开，且 score 归一化到同一量纲（例如按站内 click 分位的 0–100），不混用外部 tranco 分。
   - **补法 C（新增数据源）**：从 `scripts/build-popularity-data.mjs` 数据源里补 `Similarweb/Cloudflare top 1M` 中可能含新 AI 站的榜（如 Cloudflare Radar 域名榜、Baidu 权重），但这会增加数据文件体积与构建成本，需内容运营/存储评估是否值得。
3. **合并算法建议（写进回填层，不动 driver/migrate）**：
   - 匹配优先级：`id` → `canonicalizeUrl`（精确）→ `looseKey`（剥 www/scheme，同键多站跳过）→ `hostOnly`（同 host 唯一条目才采用；多条目取最高分并标注「取该域最高条目」）→ `parentDomain`（仅当唯一父域条目）。
   - 每一级命中写 `matchedBy*` 计数到 PopularityApplyResult；每站写 `popularity_source` 前缀标明匹配级别，便于回溯与回滚（现有 rollback 快照机制不变）。
   - 幂等：值一致不写；重放 changed=0。
   - 不猜：多条目歧义/父域多候选/平台子页（github.com/cline、huggingface.co/spaces/...）**跳过**，不把平台总分错算成工具分——平台页应单独走 `platform-host` 规则（平台域分≠具体项目分，宁可不给分）。
   - 对 27 站无任何外部条目：不写 popularity_score（保持 0/未评估），避免用假分污染排序；若要站内热度，走补法 B 单独字段/来源。

### 2.3 风险
- 同 host 多域名条目分值不同（如 huggingface.co/datasets 53.71 与 /spaces 35.78）—— hostOnly 取最高分会**抬高**特定项目；建议取该 host 的**中位数或主域分**，且标注来源级别；平台托管页（github/huggingface/aistudio/docs.*）不套 hostOnly。
- parentDomain 回退（about.gitlab.com→gitlab.com）语义上是「品牌分」，需在 UI 不写成站点分；排序中作为低权重决胜项（trend/visit 优先已有）。
- 数据文件里 18 个 entries 不在 active sites（软删站）属正常，不反向补站。

## 三、本轮约束与证据
- 只读代码与数据：未改 packages/store 的 driver.ts/migrate.ts，未碰生产库，未提交未推送。
- 证据：`EXPLAIN QUERY PLAN` 实跑（本地 data/navhub.db）；`node` 脚本匹配 navigation.json 1636 vs popularity.json 6689 → matchedById 1161 / matchedByUrl 426 / unmatched 49（sameHost 18 / subOrParent 4 / none 27）；PR#796 提交 75479638c/e9e97f9b7 与宽松键 748069726 均在 remotes/github 分支未合 HEAD（git merge-base --is-ancestor 已验 NO）。