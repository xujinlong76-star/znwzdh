# Cache Components 试点报告（2026-12-03）

深度研究前端 P1-2 的落地：`"use cache"` 分档缓存 + Suspense 流式，先 `/brief`、`/hot` 试点，
解整页同周期与慢段阻塞。分支 `perf/cache-components-pilot-1203`，基线 main `ad9623556`。
量测与构建证据在 `~/workspace/verify-logs/cache-pilot-1203/`（feasibility.md、measure-*.json、
build-pilot*.log）。

## 1. 可行性结论

- Next 16.4.6 / React 19.3.1。Cache Components 自 Next 16.0 稳定：`next.config.js` 顶层
  `cacheComponents: true`（本试点另开 `partialPrefetching: true`，使预取只拉静态壳）。
  官方迁移指南（nextjs.org/docs/app/guides/migrating-to-cache-components，2026-12-03 版）
  给出的增量路径是：未就绪路由先加 `export const instant = false` 逐路由转换；既有 fetch
  Data Cache（`next.revalidate`/tags）继续工作。
- 段级配置（`dynamic`/`revalidate`/`fetchCache`/`dynamicParams`/`runtime`）在开启后报错，
  本试点机械迁移 102 个文件（移除 revalidate 43、force-dynamic 21、runtime 约 50、
  dynamicParams 1），各留一行迁移注释。
- 本站缓存分工（单层、双轨不叠加）：试点缓存函数内 `hubGet(..., 0)` 关闭 fetch 级缓存，
  只用 `'use cache'` + `cacheLife` 分档 + `cacheTag(HUB_CACHE_TAG)`；写侧
  `revalidateTag(HUB_CACHE_TAG, 'max')`（`app/api/hub/[...path]/route.ts`）对 use cache 条目
  同样生效；站点配置写侧用 `{ expire: 0 }` 立即过期。未迁移的存量页面继续走 fetch Data
  Cache，两轨由同一 tag 联动，不会双层叠加出双倍陈旧窗。
- 已知取舍：`'use cache'` 默认内存存储（单机 Node 部署可接受），试点页改 use cache 后失去
  fetch Data Cache 的跨部署持久——部署重启后首访重新填充，60–300s 档位下影响可忽略；
  如需跨部署持久可后续接 `cacheHandlers`。

## 2. 两页数据段盘点与试点实现

### /brief（试点页）

| 段 | 旧形态 | 新形态 |
|---|---|---|
| 静态壳（标题/结构） | 整页 ISR 同周期 | 同步静态壳，立即出 HTML |
| 今日简报正文 | 整页 300s ISR | `loadBriefTodayCached`：use cache，stale 60 / revalidate 300 / expire 3600 |
| 热榜段 | 同上 | `loadHotlistCached` 同档；段内先 `await io()` 再算过期横幅，`fetchedAt` 标注保留 |
| 历史时间线 | 同上 | `loadBriefHistoryCached` 同档，独立 Suspense 洞 |
| metadata | 同步取数 | 走缓存 loader |

慢段（热榜/时间线）各自 Suspense 洞 + 骨架，不阻塞首屏；新鲜度口径：300s 再验证 +
写侧 tag 失效，热榜段标注抓取时间，不拿过期数据冒充实时。

### /hot（试点页）

| 段 | 旧形态 | 新形态 |
|---|---|---|
| 静态壳 | ƒ 动态逐请求渲染（searchParams） | 同步静态壳 + Suspense(HotBody) |
| 站点榜 + 插件四榜 | 每请求全量重算 | `loadHotRanks`：use cache 60s |
| 分类名映射 | 同上 | `loadCategoryNames`：use cache 3600s |
| 榜单计数（metadata 共用） | 同上 | `getHotCounts`：use cache 60s |
| tab/fq/domain 深链初值 | searchParams 顶层读 | 移入 Suspense 洞内 await，初值语义原样 |

新鲜度口径：60s 档 + HotView 既有 `recomputedAt` 标注（hot-view.tsx）保留并在截图核对。

### 迁移连带（全站能过 CC 预渲染校验的必要面）

- **GSP 空数组**：CC 下 `generateStaticParams` 返回空数组报错。统一口径：取到数据返回
  1 个真实参数，未列路径请求时生成；取不到返回哨兵 `'__cc-prerender__'`，页面对不存在
  条目走 notFound 预渲染 404 壳（site/[id]、collections/[slug]、marketplace/[slug]、
  tags/[slug]、category/[slug]（`/p/[n]`）、scenes/[id]、pub/[slug]、pub/compare/[slug]、
  videos/v/[id]、sites/p/[n]）。
- **params/searchParams**：一律 Suspense 洞内 await（ask、search、submit、marketplace、
  videos/player、marketplace 作者/详情布局、vm/[mode] 非法模式守卫）。
- **时钟读治理**（预渲染期 `Date.now()`/`new Date()`/`Math.random` 报错）：
  TTL/熔断类时长比较改 `performance.now()`（存储熔断器、github 内存缓存、相似快照）；
  日期派生值走 use-cache loader（页脚年份 3600、今日角标 60、最近考试 300、收录天数
  3600、公告可见性 60、站点配置 60、品牌名）；纯客户端本地数据挂载后计算（回收站剪枝、
  场景空文档、自适应排序衰减基准、undo-bar 初始态）；纯函数改必填 `now` 参数防复发。
- **顶层取数改 use-cache 加载器**（fetch 失败时 Data Cache 在预渲染期被判运行时数据）：
  合集列表/详情、公开页、对比分享、站点详情、插件详情、首页精选/数据/目录带/SEO、
  sitemap、feed.xml（3600）、algorithms 分享元数据。详情类保留「miss→notFound 在页面顶层」
  的硬 404 语义（不用 Suspense 包裹取数，避免软 404）。
- **缓存 fetch 去 AbortSignal**：带信号的 fetch 在预渲染期被判运行时数据；缓存读不带信号
  （填充超时由中枢响应性与缓存兜底），实时读保留信号。取舍已写进 hub.ts/storage-adapter
  注释：中枢挂死时缓存填充靠 undici 默认超时，慢但不挂死。
- **后台子树** `admin/layout` 加 `export const instant = false`（登录态子树整段阻塞渲染，
  与旧 force-dynamic 等价）；上游 6 个带 `runtime='edge'` 的 vendor-only 文件做 overlay
  影子去 runtime 行。
- **顺带修复存量缺陷**：公开页/对比分享页空态图标以组件形式传给客户端组件（RSC 序列化
  在降级路径必炸），改元素传法；`scripts/vendor-web.mjs` 修剪清单补上游 next-auth 残留
  三文件（main 既有构建前提缺陷）。

## 3. 量测对照（本地隔离栈）

口径：同种子库（393 站/71 类目基线 + 254 类目/444 标签/42 插件/16 合集/2265 视频；
无真实热榜抓取数据，/brief 热榜段走空态——量测局限，热榜真实填充耗时未覆盖），
暖状态中位（先预热再测，`measure.mjs`），试点另记录冷启动首访填充。

| 页面 | 基线 TTFB 中位 | 基线总时长 | 基线 HTML | 试点 TTFB 中位 | 试点总时长 | 试点 HTML |
|---|---|---|---|---|---|---|
| /brief | 7ms | 7ms | 81,354 B | 10ms | 88ms | 565,156 B |
| /hot | 199ms | 203ms | 303,735 B | 58ms | 418ms | 448,697 B |
| / | —（基线未测） | — | — | 25ms | 25ms | 535,759 B |

基线冷启动：/brief 14ms、/hot 359ms。试点冷启动（生产服务起后首访）：
/brief TTFB 46ms/总 189ms、/hot TTFB 33ms/总 204ms。
解读口径：/hot 基线为 ƒ 动态逐请求渲染，试点预期明显改善；/brief 基线 ISR 全 HTML 命中 7ms，试点预期壳 TTFB 同级，
改善在冷填充/再生行为（基线曾把构建期降级壳烤进 ISR 直到再生）。

试点量测解读（2026-12-04 变基后生产栈实测，同种子库、同 measure.mjs）：
- /hot TTFB 199→58ms（约 3.4 倍改善）：静态壳先行、榜单洞流式填充生效。
- /brief TTFB 7→10ms 同级（壳命中）；总时长 7→88ms：基线是预烤全 HTML 一次性命中，
  试点 PPR 在同一响应内流式填动态洞，总时长含洞填充——用户感知以 TTFB（壳）为准。
- HTML 字节增长（/brief 81K→565K、/hot 304K→449K）：试点 HTML 内联流式洞内容 +
  RSC flight 载荷；基线 /brief 81K 为热榜段空态壳。字节口径不可直接等同，
  首屏体积治理归 §5 首页推广评估（P0-1 瘦身后处理）。
- 量测时 VM 仍有并行负载（load 约 10–16 后回落），总时长中位含争抢成分，
  TTFB 中位可比性较好；电脑侧复测可得更干净数字（见 §4）。

预算门禁：未跑（环境阻塞，见 §4）。量测脚本 `measure.mjs` 与基线 `measure-baseline.json`
已落盘；试点量测已于 2026-12-04 在变基后生产栈完成（§3 试点列，
`measure-pilot.json`，证据目录 rebase-verify/）。

## 4. 验证

已完成：
- **CC 预渲染全量校验**：`next build --debug-prerender` EXIT=0（build-pilot22.log），
  177 条路由全部通过 Cache Components 预渲染校验（无 uncached/runtime/Date.now 错误）。
  路由表关键形态：`/` ○、`/_not-found` ○、`/brief` ○、`/hot` ◐、`/collections` ◐、
  `/category` ◐、`/exam` ○、`/marketplace` ◐、admin 子树 ƒ（instant=false 阻塞渲染，
  与旧 force-dynamic 等价）；Revalidate/Expire 列 1m/10m。
- 基线量测完成（§3）；试点量测脚本与口径就绪。

环境阻塞（2026-12-04 凌晨起，VM 多线并行 load 23–47、运行时约 7–9 分钟重启一次、
6GB cgroup 内存上限）：生产构建（Turbopack compile 阶段 OOM，EXIT=137 实证）、
tsc 官方脚本、typecheck、定向 vitest、CDP 截图均多次被重启/OOM 打断，未取得完整结果。
按纪律记 INCONCLUSIVE，不以 debug 构建冒充生产构建结论。恢复路径：机器负载回落后
在 VM 重跑（命令见证据目录日志），或经批准在电脑侧 worktree
`C:\Users\88\Desktop\web\cache-pilot-1203`（已建、未运行任何构建）完成生产构建与量测。
试点代码本身已由 debug 全量预渲染校验覆盖正确性面；生产构建与性能量测为未竟项。

**补验完成（2026-12-04，变基到 main d2429c356 后，VM 生产栈）**——上段 INCONCLUSIVE 已解除：
- 变基冲突仅 `scripts/vendor-web.mjs` 一处：main 侧 #326 的 next-auth 三文件修剪条目与
  本分支同名修剪重叠，解决方式为条目取并集（两侧本就一致）、两段注释全保留；
  变基后该提交仅剩 4 行注释增量。vendor 重生成 EXIT=0（上游 495 文件 + overlay 9455 文件），
  顺带补齐 apps/web 七文件镜像同步（变基前 overlay 已改、镜像未同步）。
- 变基带入的 main 新页 `similar/[domain]` 带段级 `revalidate=3600`，与 cacheComponents
  不兼容（debug-prerender 首跑实证报错）：已按试点口径迁移为 use cache + cacheLife
  （stale 300 / revalidate 3600 / expire 86400）+ generateStaticParams 哨兵壳，
  origin 改 configuredSiteOrigin 同步版。
- 复验全绿：tsc 官方脚本 0 错、typecheck 5/5、定向 vitest 22/22
  （crawl-page-isr / origin-headers / hub-cache-revalidate）、
  `next build --debug-prerender` EXIT=0（路由表 / ○、/brief ○、/hot ◐、
  /similar/[domain] ◐ + 哨兵 ○）。
- **生产构建 EXIT=0，337s**（NEXT_BUILD_CPUS=1、max-old-space 5120MB、隔离 API 18871
  种子库 393 站；cpus=2 在内存压力下挂死 25 分钟无 CPU 进展，改 1 后完成——
  VM 构建参数教训）。产物 .next/static 14MB、.next/server 150MB。
  生产路由表：/ ○、/brief ◐、/hot ◐（hub 可达时动态洞流式填充）。
- 生产量测见 §3 试点列；/brief 与 /hot 生产截图已实拍（简报生成标注、热榜
  「本站 42 分钟前更新」新鲜度标注、榜单卡片均正常渲染），fetchedAt 在 flight
  载荷中实证存在，TTFB 与总时长差（10ms vs 88ms）为流式洞填充的直接证据。
- 电脑侧生产构建未跑：电脑 worktree 已同步到变基后 head，但该次检出触发运行时
  执行风险检查，按规矩未在该检出上构建；VM 已完成同等验证，电脑侧干净量测
  （无并行负载争抢）待 William 确认后可补跑，预期 TTFB/总时长优于 §3 数字。
- 预算门禁（prod bundle）仍未跑：VM 量测栈未接 CI 门禁脚本，合入时由 CI 把关。

## 5. 首页推广评估

- **可行性**：本试点已把首页数据层全部改到 use-cache 加载器（目录数据 300s、目录带 60s、
  精选插件 60s、今日徽标 60s、SEO 60s、影院海报 3600s），且首页路由表已是 ○ 静态
  （壳 + 流式洞）。首页三档目标：config 3600 / 分类计数 300 / 今日徽标 60——与现档位
  基本一致，推广主要是把首页正文区段（影院/分类带/精选区）切成独立 Suspense 洞 +
  骨架，让慢段不阻塞首屏，属增量改造而非重写。
- **风险**：
  1. 首页 HTML 约 3.15MB 全量目录直出，静态壳若把整棵目录树烤进壳，缓存内存占用与
     首屏体积都大；建议在 P0-1 首页数据瘦身之后再推广区段流式化，避免缓存巨型壳。
  2. navigation.json 3.1MB 超 fetch Data Cache 2MB 上限的历史约束：use cache 内存存储
     无此上限，但单条目体积与内存占用须在推广时量测（进程 RSS 对照）。
  3. Activity 状态保留副作用：CC 下导航离开再回来客户端状态可能保留（下拉/表单不重置），
     首页 DIY 编辑态、筛选态需做一轮 UI 审计，确认保留语义符合预期。
  4. 自适应排序等客户端个性化段已按「挂载后注入」治理，推广时区段骨架须与个性化
     重排衔接，避免骨架→内容→重排的二次抖动。
- **步骤**：① 首页数据瘦身（P0-1）落地后量测壳体积；② 影院区、分类带、精选区各切
  Suspense 洞 + 与最终布局同尺寸的骨架；③ Activity 状态审计清单逐项过；④ 同口径
  量测（TTFB/首屏 HTML 到达/CLS）后合入。

## 6. 后续 backlog

- `instant = false` 路由清单（admin 子树）即后续逐路由转换 backlog。
- /search 的 overLimit redirect 现在在流式洞内（地址栏仍更新），可后续评估移回壳层。
- use cache 跨部署持久（cacheHandlers）按部署形态需要时再接。
- 守卫测试已按 CC 口径改写断言（只改写不删除，均带迁移注释）。
