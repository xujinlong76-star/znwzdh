# 模块地图 · 前端（web-overlay 事实源）

> 基线 main `99f86ad48e16daab112792909302aabdb664d995`，2026-12-17。证据：ls-tree 分组计数 + 深读 `lib/server/hub.ts`、`lib/hub-route-policy.ts`、`app/api/[[...path]]/route.ts`、`lib/data-loader.ts` 头、navhub-api/server/seo 目录清单、vitest.config 镜像口径。覆盖：src 1,278 文件分组全覆盖，逐文件深读为入口级；lib 根目录 326 文件待滚动拆分（见末尾队列）。

## 0. 定位与铁律

Next.js 16.5.1 / React 19.3.1（metrics/file-index 注记），`apps/web-overlay` 为唯一事实源、非 workspace 包；`apps/web` 为生成镜像（机制见 overview §4）。改前端 = 改 overlay + `pnpm mirror:web` 同步 + `pnpm check:overlay` 复查；测试写在 overlay/test、跑在 web/test 镜像。规模：src 1,278 文件（metrics 口径 1,252 文件/314,922 行，全仓最大区）；test 814；public 7,527（品牌图标 png 6,519/svg 961，非代码）；scripts 13。

目录构成（ls-tree 实测）：`src/lib` 473、`src/components` 388、`src/app` 337、`src/registry` 31、`src/hooks` 26、`src/navsphere` 7、`src/types` 6、`src/styles` 4、`src/config` 2、`src/contexts` 1、`src/services` 1、根 2。

## 1. src/app（337）— 路由与页面

页面 105（metrics）。分组（文件数）：admin 66、api 61、me 32、marketplace 28、auth 11、favorites 11、brief 9、videos 9、category 7、collections 7、tags 6、pub 5、scenes 5、ask/compare/drama/hot/pack/search/similar/site/sites/weather 各 4、about/custom/graph/import/offline/privacy/submit/terms/vm 各 3、根 9（layout/manifest/feed.xml/indexnow-key 等）。

| 域 | 入口 | 职责 | 数据/安全边界 | 风险 |
|---|---|---|---|---|
| 首页/发现 | app/page（根）、category/[slug]、tags、search、hot、brief、scenes、pack、compare、similar、site/sites、collections、pub | 目录呈现、场景包、对比、详情 SEO 页（opengraph-image、ISR） | 服务端 lib/server/hub 直连中枢；降级壳 noindex 风险（hub.ts 注释） | 高：战略面（首页仍网址大全呈现是已知缺口）；ISR 缓存降级页是真实事故模式 |
| 工作台/个人 | me 32、favorites 11、custom、import、graph、vm、offline | 用户中心、收藏、DIY 布局、导入、关系图 | /api/me 代理 + hub 策略；vault E2EE 客户端侧 | 高：BOLA/归属校验在中枢，前端勿缓存他人数据 |
| 插件市场 | marketplace 28（[slug]/categories/import/installed/mine/publish） | 插件浏览/详情/发布/安装 | plugin-manifest 镜像（生成链 6）；发布走中枢审核 | 中高：清单漂移、发布面 XSS（sanitize 唯一入口） |
| 管理后台 | admin 66（sitelist/ai/audit/categories/collections/crawl-ops/data/facets/jobs/navigation/plugin-health/plugins/resources/site-reports/site/stats/submissions/tags/taxonomy/tokens/trash/videos） | 全运营面 | admin scope；tokens 页涉凭据签发 | 高：权限边界，改动须 admin 路由 scope 复核 |
| 账号 | auth 11（signin/signup/forgot/reset/verify） | better-auth 前端（ADR-0012 迁移中，api/auth/[...nextauth] 残留目录并存） | 会话 cookie、CSRF token 路由 | 高：双 auth 栈并存期，勿新增长期依赖旧栈 |
| 内容垂直 | videos 9、drama 4、weather 4、ask 4（AI 问答） | 视频/短剧/天气/AI 入口 | videos BFF 含 bili 解析与 harvest cron | 中：第三方凭据/出站（BILI 预算文档） |
| BFF api | app/api 61 文件 | 见 overview §7 通道 1/3：hub 代理、me 代理、navigation CRUD、sites/search/videos、favicon/resource/media proxy、weather、rss、csrf/csp-report/revalidate、404 兜底 | hub 策略表 deny-by-default；proxy 类路由是 SSRF 面（ssrf-guard） | 高：新增 BFF 路由须评估是否应直走 hub 策略 |

约定：每路由 loading/error 接线（docs/ROUTE-STATE-CONVENTIONS.md，现行）；SEO 元数据走 lib/seo；页面 payload/首屏预算有 check 脚本门禁（html-budget、first-screen baseline）。

## 2. src/lib（473）— 逻辑层

分组：根目录 326、modular 61、plugins 27、seo 19、server 18、navhub-api 16、display-mode 3、admin/p2p/search 各 1。

| 模块 | 入口/核心 | 职责 | 依赖/DB/API | 安全/风险 |
|---|---|---|---|---|
| navhub-api/（16） | core.ts（BASE=/api/hub）+ catalog/search/favorites/plugins/ai/vault/workspaces/governance/health/history/collections/ecosystem/similar/admin-ai/types | 浏览器侧中枢客户端，按域拆分 | fetch /api/hub/*；类型对齐 rest-contracts.generated | 改端点须同步生成契约；勿在此附 internal-token |
| server/（18） | hub.ts（直连+超时+internal-token）、hub-cache、hub-session-check、categories/search/scenes/sites-catalog/site-decision/site-relations/similar-fallback(+helpers)/brief/me-overview/plugin-author/plugin-detail/cinema-media/html-metadata/route-params | RSC/Route Handler 取数层 | 直连中枢 8787；identity-signature 头 | 仅服务端可用（import 到客户端即泄密/报错）；降级与 ISR 交互高风险 |
| seo/（19） | metadata/json-ld/og-card/og-text/sitemap-entries/category-*/tag-*/scene-meta/site-description/feed/origin/thresholds | SEO 元数据、结构化数据、sitemap、OG 图 | 读中枢目录数据 | 阈值文件决定收录面，改动影响索引；tag-taxonomy.json 为数据文件 |
| modular/（61） | DIY/Bento 布局状态机（use-home-diy 等，overview 记 1,212 行级大文件） | 首页自由排版、模块注册、布局同步 | core/diy-layout 镜像、layout-sync | 状态机复杂、e2e diy-* 专项覆盖；改动跑 diy e2e |
| plugins/（27） | plugin-manifest.ts（生成镜像）、运行时加载/沙箱相关 | 插件前端运行时 | core/plugin-manifest 为源 | 代码执行隔离（docs/CODE-EXECUTION-ISOLATION，现行）；勿绕 manifest |
| 根目录（326） | data-loader.ts（导航数据规范化，AGENTS.md 点名：改字段集同批更新守卫测试）、hub-route-policy(.generated).ts、rest-contracts.generated.ts（4,480 行）、sanitize.ts（HTML 净化唯一入口，isomorphic-dompurify+CSP）、ssrf-guard.ts（web 层独立实现，与 ai/ssrf 分离）、hub-proxy、identity-signature、telemetry-contract、site-settings、video-platform-registry 等 | 数据装载、网关策略、契约、安全工具、各类领域逻辑 | core 镜像副本多在此层 | **最高风险区**：sanitize/hub-policy/ssrf-guard/data-loader 任一改动须守卫测试同批；生成文件勿手改 |

已知大文件（file-index 行数）：favorites/page.tsx 3,199 行；navsphere/content/videos.json 67,469 行、navigation.json 22,286 行（数据文件，非逻辑）；algorithm-lab、admin/sitelist、navigation-content、home-diy-toolbar 为 overview 记录的维护成本集中点（行数为旧快照，以 file-index 现值为准）。

## 3. src/components（388）/ hooks（26）/ registry（31）/ types（6）

components 分组：根 183、plugins 33、user-center 33、modular 28、ui 20（shadcn/radix 基础件）、diy 16、search 16、ai 12、admin 9、display-mode 8、home-windows 7、scenes 7、overview 4、favorites/workspace 各 3、crdt/graph/p2p/reader/theme/tools 各 1。hooks 26 全在根目录。registry/new-york 31 为 shadcn registry 产物。types 6（navigation/site 等，data-loader 字段缺省语义注释在此维护，AGENTS.md 要求）。

风险：ui/ 与 registry/ 属上游/shadcn 衍生，改动易被 vendor 覆盖或与 overlay 漂移——改前确认 owned 判定（sync-web-overlay）；根目录 183 组件未分组是导航成本，滚动队列拆分。设计系统约束 docs/DESIGN-SYSTEM.md（现行），check-no-raw-palette 等守卫在 scripts。

## 4. 测试与覆盖

overlay/test 814 文件（镜像执行）；apps/web/test git 内 7 个为骨架期登记（favorites-triage/home-flight-shard/html-metadata-context/me-data-prune/navhub-api-barrel-zero/navigation-home-api/starter-preset-packs）。e2e 58 spec 中前端面占大半（diy 8、plugin-market 7、first-visit 5、user-center 3、admin 8 等）。覆盖率 web 区域 floor lines 32.49%、零覆盖 662 文件（12-03 基线）——本册最大欠账，补测优先首页/场景/搜索/收藏战略路径与 lib 安全件。

## 5. 已知问题 / 修改风险汇总

- P1：覆盖欠账（上）；lib 根目录 326 + components 根 183 未分组，新人导航靠 grep；auth 双栈并存（better-auth 迁移 ADR-0012）；favorites/page 3,199 行单文件。
- 铁律复述：overlay 为源、镜像同步、生成文件不手改、sanitize 唯一入口、data-loader 改字段配守卫、internal-token 不进浏览器代理、hub 新路由先登记策略表。
- TODO/FIXME 标记实测仅 4 处（git grep origin/main -- apps/web-overlay/src），问题主要以守卫测试/文档台账形式存在而非代码标记。

## 6. 剩余队列

lib 根目录 326 逐文件主题归类 → components 根 183 归类 → admin 66 页面逐页数据面 → BFF 61 路由逐条 SSRF/鉴权标注 → hooks 26 清单。
