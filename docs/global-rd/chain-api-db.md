# B线 功能清单与全链路（全球研发第一阶段认知工程）

> 基线：`origin/main` = `99f86ad48e16daab112792909302aabdb664d995`（2026-12-17 18:05 CST 复测，`git fetch` 后 `git rev-parse origin/main`）；打开 PR 33（直连 helper `ghapi.py GET /repos/xujinlong76-star/znwzdh/pulls?state=open&per_page=100` 实测）。
> 证据方式：本地克隆 `~/workspace/znwzdh-dev-20261217` 只读；`git ls-tree -r origin/main`（11974 文件）+ `git archive origin/main` 快照到 /tmp 后 grep/脚本抽取；线上 curl 只读实测（2026-12-17 18:0x CST）。未跑全量测试（内存约束），测试状态以仓内测试文件计数+既有报告为据，不冒充本轮实跑。
> 线上：`https://58q8.com/api/health` 返回 build `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f` v1.5.0。注意：b3c421dc **不是 main 祖先**——与 main 的 merge-base 为 ae7a1c69，线上分支独有 182 提交、main 独有 169 提交（`git rev-list --count` 双向实测）。即线上是分叉的 live-sync 线，不是"main 的旧版本"；重部署前必须先裁决 182 个线上独有提交的去留，否则会丢线上改动。**main 全部功能均未部署**，下文"已部署"只指线上旧线同名功能可达。

## API 总览

- 框架：Fastify（apps/api/src/server.ts 装配，业务路由按域拆 routes/*.ts，register 顺序即路由顺序）；Web 侧 Next BFF（apps/web-overlay/src/app/api/**）以 `/api/hub/[...path]` 代理到 API，裸 `/api/*` 在 web 源多无路由（扩展 README 明示）。
- 路由实测 **426** 条（正则抽取，77 文件）：GET 196 / POST 160 / DELETE 39 / PATCH 22 / PUT 9。scope 注册声明：public 193 / admin 100 / write 39 / read 39 / 未声明 55（含 1 条 app.route 形式）。
- 未声明 scope ≠ 无鉴权：server.ts R25 启动闸门——未声明且不在白名单（方法+路径精确匹配）拒绝启动；白名单 57 条为用户域路由，靠 handler 内 identityTrusted + userDomainWriteAllowed 双闸（收藏/历史/me/画像/金库等）。新增路由漏写 scope 启动即失败。
- scope 阶梯：read(1)=favorites(1) < write(2) < admin(3)（auth.ts scopeSatisfies）；未知 scope 注册时抛错。开放模式（NAVHUB_AUTH_REQUIRED=0）匿名 scope 已收窄为 []，但直连 :8787 仍不受 scope 门槛，启动有警告（R04/R25，2026-12-05 审计）。
- 横切：CORS、rate-limit、响应缓存（config.cache）、OpenAPI 由 onRoute hook 同源收集（/api/openapi.json、/api/docs 需 read scope，R28）、统一错误信封 error-envelope、zod 校验、写操作审计落库、traceparent、指标 hook、身份签名头 v1/v2/v3（BFF 派生 x-navhub-user-id，客户端同名头被剥离）。
- 域分布（前三段前缀计数）：/api/admin 81、/api/plugins 63、/api/me 46、/api/sites 36、/api/categories 13、collections 9、favorites 9、jobs 9、compare 8、tags 8、user 7、workspaces 7、account 6、newsletter 6、scenes 6、taxonomy 6、tokens 6，其余见下表。
- BFF 层另有约 60 个 route.ts（navigation/videos/auth/weather/hotlist/brief/history/cron 等），本轮未逐条抽取，列剩余队列。

## API 路由清单（方法+路径+scope+文件，脚本抽取）

scope 列 `?` = 注册未声明（白名单用户域，handler 内把关，见上）。路径为 API 直连口径；经 Web 访问多走 `/api/hub` 前缀代理。

### apps/api/src/routes/account.ts（6）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/account/email-status` | public |
| POST | `/api/account/forgot-password` | public |
| POST | `/api/account/register` | public |
| POST | `/api/account/resend-verification` | public |
| POST | `/api/account/reset-password` | public |
| POST | `/api/account/verify-email` | public |

### apps/api/src/routes/ai-chat.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/ai/chat` | public |

### apps/api/src/routes/ai-config.ts（15）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/admin/ai/config` | admin |
| PUT | `/api/admin/ai/config` | admin |
| POST | `/api/admin/ai/config/reset` | admin |
| POST | `/api/admin/ai/config/rotate-key` | admin |
| POST | `/api/admin/ai/config/test` | admin |
| GET | `/api/admin/ai/observability` | admin |
| GET | `/api/admin/ai/prices` | admin |
| PUT | `/api/admin/ai/prices` | admin |
| POST | `/api/user/ai/canvas/generate` | public |
| POST | `/api/user/ai/chat` | public |
| DELETE | `/api/user/ai/config` | public |
| GET | `/api/user/ai/config` | public |
| PUT | `/api/user/ai/config` | public |
| POST | `/api/user/ai/config/test` | public |
| POST | `/api/user/ai/plugin/generate` | public |

### apps/api/src/routes/ai-find.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/ai/find` | public |

### apps/api/src/routes/aliases.ts（4）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/brief` | public |
| GET | `/api/drama` | public |
| GET | `/api/hot` | public |
| GET | `/api/news` | public |

### apps/api/src/routes/archive.ts（2）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/sites/:id/archive` | public |
| POST | `/api/sites/:id/archive` | public |

### apps/api/src/routes/ask.ts（2）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/ask` | public |
| GET | `/api/ask/status` | public |

### apps/api/src/routes/assets.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/assets/icon` | public |

### apps/api/src/routes/audit.ts（2）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/admin/audit` | admin |
| GET | `/api/admin/audit/export` | admin |

### apps/api/src/routes/auth-better.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/auth-nh/session` | ?route |

### apps/api/src/routes/backup.ts（7）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/backup/export` | admin |
| POST | `/api/backup/restore` | admin |
| POST | `/api/backup/restore/async` | admin |
| GET | `/api/backup/restore/status/:jobId` | admin |
| POST | `/api/backup/rewrap` | admin |
| GET | `/api/export/backup.json` | admin |
| GET | `/api/export/bookmarks.html` | public |

### apps/api/src/routes/categories.ts（13）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/categories` | public |
| POST | `/api/categories` | write |
| DELETE | `/api/categories/:id` | admin |
| GET | `/api/categories/:id` | public |
| PATCH | `/api/categories/:id` | write |
| GET | `/api/categories/:id/impact` | public |
| POST | `/api/categories/:id/move` | write |
| GET | `/api/categories/:id/related` | public |
| GET | `/api/categories/by-slug/:slug` | public |
| GET | `/api/categories/counts` | public |
| POST | `/api/categories/merge` | write |
| GET | `/api/categories/page` | public |
| GET | `/api/categories/skos` | public |

### apps/api/src/routes/collections.ts（10）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/collections` | public |
| POST | `/api/collections` | write |
| DELETE | `/api/collections/:id` | write |
| PATCH | `/api/collections/:id` | write |
| POST | `/api/collections/:id/items` | write |
| DELETE | `/api/collections/:id/items/:siteId` | write |
| PATCH | `/api/collections/:id/items/:siteId` | write |
| GET | `/api/collections/:slug` | public |
| GET | `/api/collections/by-id/:id` | read |
| GET | `/api/sites/:id/collections` | public |

### apps/api/src/routes/compare-share.ts（4）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| DELETE | `/api/compare/shares/:slug` | public |
| GET | `/api/compare/shares/:slug` | public |
| PATCH | `/api/compare/shares/:slug` | public |
| POST | `/api/compare/snapshots/:id/publish` | public |

### apps/api/src/routes/compare-snapshots.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/compare/snapshots` | public |
| POST | `/api/compare/snapshots` | public |
| GET | `/api/compare/snapshots/:id/diff` | public |

### apps/api/src/routes/compare.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/compare` | public |

### apps/api/src/routes/copilot.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/copilot/chat` | public |

### apps/api/src/routes/crawl-operations.ts（25）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/admin/crawl-moderation/policy` | admin |
| PUT | `/api/admin/crawl-moderation/policy` | admin |
| GET | `/api/admin/crawl/candidates` | admin |
| POST | `/api/admin/crawl/candidates/:id/review` | admin |
| GET | `/api/admin/crawl/moderation-analytics` | admin |
| GET | `/api/admin/crawl/moderation-decisions` | admin |
| POST | `/api/admin/crawl/moderation-evaluate` | admin |
| GET | `/api/admin/crawl/moderation-gold-assignments/metrics` | admin |
| GET | `/api/admin/crawl/moderation-gold-cases` | admin |
| POST | `/api/admin/crawl/moderation-gold-cases` | admin |
| POST | `/api/admin/crawl/moderation-gold-cases/:id/adjudicate` | admin |
| GET | `/api/admin/crawl/moderation-gold-cases/:id/annotations` | admin |
| POST | `/api/admin/crawl/moderation-gold-cases/:id/annotations` | admin |
| POST | `/api/admin/crawl/moderation-gold-cases/:id/claim` | admin |
| POST | `/api/admin/crawl/moderation-gold-cases/claim` | admin |
| POST | `/api/admin/crawl/moderation-gold-cases/from-candidate/:id` | admin |
| POST | `/api/admin/crawl/moderation-gold-cases/sample-from-candidates` | admin |
| GET | `/api/admin/crawl/moderation-gold-export` | admin |
| GET | `/api/admin/crawl/moderation-gold-progress` | admin |
| GET | `/api/admin/crawl/moderation-model-evaluations` | admin |
| POST | `/api/admin/crawl/moderation-model-evaluations` | admin |
| POST | `/api/admin/crawl/moderation-model-evaluations/auto` | admin |
| GET | `/api/admin/crawl/moderation-model-evaluations/providers` | admin |
| POST | `/api/admin/crawl/moderation-run` | admin |
| GET | `/api/admin/crawl/overview` | admin |

### apps/api/src/routes/crawl-sources.ts（4）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/admin/crawl-sources` | admin |
| POST | `/api/admin/crawl-sources` | admin |
| DELETE | `/api/admin/crawl-sources/:id` | admin |
| PATCH | `/api/admin/crawl-sources/:id` | admin |

### apps/api/src/routes/crdt.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| DELETE | `/api/crdt/sync` | public |
| GET | `/api/crdt/sync` | public |
| POST | `/api/crdt/sync` | public |

### apps/api/src/routes/custom-sites.ts（5）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/me/custom-sites` | public |
| POST | `/api/me/custom-sites` | public |
| DELETE | `/api/me/custom-sites/:id` | public |
| PATCH | `/api/me/custom-sites/:id` | public |
| POST | `/api/me/custom-sites/reorder` | public |

### apps/api/src/routes/drama-calendar.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/drama/calendar` | public |

### apps/api/src/routes/drama-rankings.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/drama/rankings` | public |

### apps/api/src/routes/drama-unified.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/drama/unified` | public |

### apps/api/src/routes/enrich.ts（2）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/enrich` | write |
| POST | `/api/sites/auto` | write |

### apps/api/src/routes/errors.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| DELETE | `/api/admin/client-errors` | admin |
| GET | `/api/admin/client-errors` | admin |
| POST | `/api/errors` | public |

### apps/api/src/routes/facets.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/facets` | public |
| GET | `/api/sites/:id/facets` | public |
| PUT | `/api/sites/:id/facets` | write |

### apps/api/src/routes/favorites.ts（14）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| DELETE | `/api/favorites` | ? |
| GET | `/api/favorites` | ? |
| POST | `/api/favorites` | ? |
| DELETE | `/api/favorites/:siteId` | ? |
| PATCH | `/api/favorites/:siteId` | ? |
| POST | `/api/favorites/folders` | ? |
| DELETE | `/api/favorites/folders/:id` | ? |
| PATCH | `/api/favorites/folders/:id` | ? |
| GET | `/api/favorites/version` | ? |
| DELETE | `/api/me/favorites/trash` | public |
| GET | `/api/me/favorites/trash` | public |
| DELETE | `/api/me/favorites/trash/:siteId` | public |
| POST | `/api/me/favorites/trash/:siteId/restore` | public |
| POST | `/api/me/favorites/trash/restore-batch` | public |

### apps/api/src/routes/graph.ts（2）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/graph/mesh` | public |
| GET | `/api/sites/duplicates` | public |

### apps/api/src/routes/health-audit.ts（4）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/admin/audit/apply` | write |
| GET | `/api/admin/audit/report` | read |
| POST | `/api/admin/audit/scan` | write |
| POST | `/api/sites/:id/recommend-alternative` | read |

### apps/api/src/routes/health.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/health` | ? |
| GET | `/api/metrics` | read |
| GET | `/api/ready` | ? |

### apps/api/src/routes/history.ts（5）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| DELETE | `/api/search-history` | ? |
| GET | `/api/search-history` | ? |
| POST | `/api/search-history` | public |
| DELETE | `/api/search-history/:id` | ? |
| POST | `/api/search-history/batch-delete` | ? |

### apps/api/src/routes/hotlist.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/brief/history` | public |
| GET | `/api/brief/today` | public |
| GET | `/api/hotlist` | public |

### apps/api/src/routes/identity.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/users/sync` | ? |

### apps/api/src/routes/import-health.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/import/health-probe` | public |

### apps/api/src/routes/jobs.ts（12）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/admin/notifications` | admin |
| GET | `/api/admin/notifications/deliveries` | admin |
| POST | `/api/admin/notifications/read-all` | admin |
| GET | `/api/jobs` | read |
| POST | `/api/jobs` | write |
| GET | `/api/jobs/:id` | read |
| POST | `/api/jobs/:id/cancel` | write |
| GET | `/api/jobs/:id/events` | read |
| POST | `/api/jobs/:id/retry` | write |
| POST | `/api/jobs/prune` | admin |
| POST | `/api/jobs/retention/preview` | admin |
| GET | `/api/jobs/stream` | read |

### apps/api/src/routes/link-health.ts（2）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/admin/link-health` | admin |
| POST | `/api/admin/link-health/visibility` | admin |

### apps/api/src/routes/me-scenes.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/me/scene-favorites` | public |
| POST | `/api/me/scene-favorites` | public |
| DELETE | `/api/me/scene-favorites/:sceneId` | public |

### apps/api/src/routes/me.ts（30）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| DELETE | `/api/me` | ? |
| GET | `/api/me` | ? |
| GET | `/api/me/activity` | ? |
| POST | `/api/me/diagnostics` | ? |
| GET | `/api/me/drama-check-states` | public |
| GET | `/api/me/export` | ? |
| GET | `/api/me/export/bookmarks.html` | ? |
| POST | `/api/me/favorites/sync` | ? |
| POST | `/api/me/import` | ? |
| GET | `/api/me/llm-usage` | ? |
| POST | `/api/me/merge` | ? |
| GET | `/api/me/notifications` | ? |
| POST | `/api/me/notifications/:id/read` | ? |
| POST | `/api/me/notifications/read-all` | ? |
| GET | `/api/me/notifications/unread-count` | ? |
| POST | `/api/me/password` | public |
| GET | `/api/me/plugins` | ? |
| PATCH | `/api/me/profile` | ? |
| POST | `/api/me/prune` | ? |
| GET | `/api/me/safety` | public |
| GET | `/api/me/sessions` | ? |
| DELETE | `/api/me/sessions/:id` | ? |
| POST | `/api/me/sessions/check` | ? |
| GET | `/api/me/settings` | ? |
| PATCH | `/api/me/settings` | ? |
| GET | `/api/me/tokens` | ? |
| POST | `/api/me/tokens` | ? |
| DELETE | `/api/me/tokens/:id` | ? |
| GET | `/api/me/visits` | ? |
| POST | `/api/me/watchlist/sync` | public |

### apps/api/src/routes/navsphere.ts（6）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/site/asset` | admin |
| DELETE | `/api/storage` | admin |
| GET | `/api/storage` | read |
| PUT | `/api/storage` | admin |
| GET | `/api/storage/list` | admin |
| GET | `/api/storage/version` | read |

### apps/api/src/routes/newsletter.ts（6）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/newsletter/confirm` | public |
| POST | `/api/newsletter/confirm` | public |
| POST | `/api/newsletter/status` | public |
| POST | `/api/newsletter/subscribe` | public |
| GET | `/api/newsletter/unsubscribe` | public |
| POST | `/api/newsletter/unsubscribe` | public |

### apps/api/src/routes/plugin-audit-jobs.ts（4）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/plugins/url-health/jobs` | read |
| GET | `/api/plugins/url-health/jobs/:id` | read |
| POST | `/api/plugins/url-health/jobs/:id/cancel` | write |
| POST | `/api/plugins/url-health/jobs/:id/retry` | write |

### apps/api/src/routes/plugin-audit.ts（9）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/plugins/:slug/ai-heal` | read |
| POST | `/api/plugins/:slug/apply-health-fix` | admin |
| POST | `/api/plugins/:slug/audit` | write |
| GET | `/api/plugins/:slug/health` | read |
| POST | `/api/plugins/:slug/url-deep-diagnose` | read |
| GET | `/api/plugins/:slug/url-health` | public |
| GET | `/api/plugins/:slug/url-health/history` | read |
| GET | `/api/plugins/health` | read |
| GET | `/api/plugins/url-health/summary` | read |

### apps/api/src/routes/plugin-overlap.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/plugins/:slug/overlap` | public |

### apps/api/src/routes/plugins/p1-market-browse.ts（14）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/admin/plugin-reviews` | read |
| PATCH | `/api/admin/plugin-reviews/:id` | write |
| GET | `/api/admin/plugins` | read |
| GET | `/api/admin/plugins/funnel` | read |
| GET | `/api/admin/plugins/governance` | read |
| GET | `/api/admin/plugins/metrics` | read |
| GET | `/api/admin/plugins/seed-status` | admin |
| POST | `/api/admin/plugins/seed-sync` | admin |
| GET | `/api/admin/plugins/seed-sync/status/:jobId` | admin |
| GET | `/api/plugins` | public |
| PATCH | `/api/plugins/:slug/featured` | write |
| GET | `/api/plugins/author/:key` | public |
| GET | `/api/plugins/mine` | public |
| GET | `/api/plugins/search` | public |

### apps/api/src/routes/plugins/p2-detail-and-tools.ts（8）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/plugins/:slug` | public |
| GET | `/api/plugins/:slug/badge.svg` | public |
| GET | `/api/plugins/:slug/similar` | public |
| GET | `/api/plugins/:slug/trend` | public |
| POST | `/api/plugins/check-urls` | public |
| POST | `/api/plugins/diff` | public |
| GET | `/api/plugins/installed` | public |
| POST | `/api/plugins/validate` | public |

### apps/api/src/routes/plugins/p3-versions-and-reviews.ts（12）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/plugins` | public |
| POST | `/api/plugins/:slug/ai-audit` | public |
| GET | `/api/plugins/:slug/reviews` | public |
| POST | `/api/plugins/:slug/reviews` | public |
| DELETE | `/api/plugins/:slug/reviews/:id` | public |
| POST | `/api/plugins/:slug/reviews/:id/helpful` | public |
| POST | `/api/plugins/:slug/reviews/:id/reply` | public |
| POST | `/api/plugins/:slug/reviews/:id/report` | public |
| GET | `/api/plugins/:slug/versions` | public |
| GET | `/api/plugins/:slug/versions/:version` | public |
| POST | `/api/plugins/auto-fix` | public |
| POST | `/api/plugins/pre-audit` | public |

### apps/api/src/routes/plugins/p4-publish-and-engage.ts（16）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| PATCH | `/api/plugins/:slug` | admin |
| PUT | `/api/plugins/:slug` | admin |
| POST | `/api/plugins/:slug/disable` | public |
| POST | `/api/plugins/:slug/enable` | public |
| DELETE | `/api/plugins/:slug/install` | public |
| POST | `/api/plugins/:slug/install` | public |
| PATCH | `/api/plugins/:slug/review` | admin |
| POST | `/api/plugins/:slug/review` | admin |
| POST | `/api/plugins/:slug/review/undo-reject` | admin |
| POST | `/api/plugins/:slug/rollback` | public |
| DELETE | `/api/plugins/:slug/star` | public |
| POST | `/api/plugins/:slug/star` | public |
| POST | `/api/plugins/:slug/uninstall` | public |
| POST | `/api/plugins/:slug/versions` | public |
| POST | `/api/plugins/author/profile` | public |
| POST | `/api/plugins/import` | admin |

### apps/api/src/routes/plugins/p5-shortlinks-and-taps.ts（10）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/plugins/:slug/audit` | public |
| POST | `/api/plugins/:slug/report` | public |
| GET | `/api/plugins/taps` | admin |
| POST | `/api/plugins/taps` | admin |
| DELETE | `/api/plugins/taps/:id` | admin |
| POST | `/api/plugins/taps/:id/sync` | admin |
| GET | `/api/plugins/taps/public` | public |
| GET | `/api/plugins/taps/sync/status/:jobId` | admin |
| POST | `/api/shortlinks` | public |
| GET | `/api/shortlinks/:code` | public |

### apps/api/src/routes/profile.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| DELETE | `/api/profile` | ? |
| GET | `/api/profile` | ? |
| DELETE | `/api/profile/signals/:kind` | ? |

### apps/api/src/routes/public-pages.ts（5）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/public-pages` | public |
| POST | `/api/public-pages` | public |
| DELETE | `/api/public-pages/:slug` | public |
| GET | `/api/public-pages/:slug` | public |
| PATCH | `/api/public-pages/:slug` | public |

### apps/api/src/routes/rank.ts（4）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/rank/alternatives/:siteId` | public |
| GET | `/api/rank/new` | ? |
| GET | `/api/rank/similar/:siteId` | ? |
| GET | `/api/rank/trending` | ? |

### apps/api/src/routes/recipes.ts（12）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/comparisons` | public |
| GET | `/api/favicon/:id` | public |
| GET | `/api/graph/centrality` | public |
| GET | `/api/graph/compatibility` | public |
| GET | `/api/graph/path` | public |
| GET | `/api/intent/action` | public |
| GET | `/api/recipes` | public |
| POST | `/api/recipes/scaffold` | public |
| POST | `/api/sites/:id/heal` | write |
| GET | `/api/sites/:id/wayback` | public |
| POST | `/api/sites/:id/wayback/heal` | write |
| POST | `/api/sites/cluster` | public |

### apps/api/src/routes/relations.ts（4）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/relations/types` | public |
| GET | `/api/sites/:id/graph` | public |
| GET | `/api/sites/:id/relations` | public |
| PUT | `/api/sites/:id/relations` | write |

### apps/api/src/routes/scene-reviews.ts（2）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/admin/scene-submissions` | admin |
| PATCH | `/api/admin/scene-submissions/:id` | admin |

### apps/api/src/routes/scenes.ts（6）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/scenes` | public |
| GET | `/api/scenes/:id` | public |
| GET | `/api/scenes/g/:id` | public |
| POST | `/api/scenes/generate` | public |
| POST | `/api/scenes/submissions` | public |
| GET | `/api/scenes/submissions/mine` | ? |

### apps/api/src/routes/screenshots.ts（6）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/admin/screenshots/due` | admin |
| GET | `/api/admin/screenshots/stats` | admin |
| DELETE | `/api/admin/sites/:id/screenshot` | admin |
| POST | `/api/admin/sites/:id/screenshot` | admin |
| POST | `/api/admin/sites/:id/screenshot/failure` | admin |
| GET | `/api/assets/screenshots/:file` | public |

### apps/api/src/routes/search.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/search` | ? |
| POST | `/api/search` | ? |
| GET | `/api/search/hotwords` | ? |

### apps/api/src/routes/similar.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/similar/lookup` | public |
| GET | `/api/similar/suggestions` | public |
| GET | `/api/sites/:id/similar-insights` | public |

### apps/api/src/routes/site-prices.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| DELETE | `/api/sites/:id/price` | public |
| POST | `/api/sites/:id/price` | public |
| POST | `/api/sites/:id/price/scrape` | public |

### apps/api/src/routes/site-reports.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/admin/site-reports` | admin |
| PATCH | `/api/admin/site-reports/:id` | admin |
| POST | `/api/sites/:id/reports` | public |

### apps/api/src/routes/sites.ts（14）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/sites` | read |
| POST | `/api/sites` | write |
| DELETE | `/api/sites/:id` | admin |
| GET | `/api/sites/:id` | public |
| PATCH | `/api/sites/:id` | write |
| GET | `/api/sites/:id/decision` | public |
| GET | `/api/sites/:id/health-history` | public |
| GET | `/api/sites/:id/radar` | public |
| GET | `/api/sites/:id/similar` | public |
| POST | `/api/sites/:id/visual` | public |
| POST | `/api/sites/batch` | write |
| POST | `/api/sites/batch-classify` | public |
| POST | `/api/sites/bulk` | admin |
| POST | `/api/sites/decision-batch` | public |

### apps/api/src/routes/stats.ts（14）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/admin/copilot/events` | read |
| GET | `/api/admin/dashboard/overview` | read |
| GET | `/api/admin/dashboard/search-ai` | read |
| GET | `/api/admin/dashboard/security` | read |
| GET | `/api/admin/dashboard/stream` | read |
| GET | `/api/admin/health/trend` | admin |
| GET | `/api/admin/maintenance/backups` | admin |
| POST | `/api/admin/maintenance/backups/restore` | admin |
| POST | `/api/admin/maintenance/checkpoint` | admin |
| POST | `/api/admin/maintenance/optimize` | admin |
| GET | `/api/admin/maintenance/status` | admin |
| POST | `/api/admin/maintenance/vacuum` | admin |
| GET | `/api/admin/stats/trends` | read |
| GET | `/api/admin/user-center/metrics` | read |

### apps/api/src/routes/submissions.ts（5）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/submissions` | read |
| POST | `/api/submissions` | ? |
| PATCH | `/api/submissions/:number` | admin |
| GET | `/api/submissions/feedback` | public |
| POST | `/api/submissions/prefill` | public |

### apps/api/src/routes/tags.ts（8）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/tags` | public |
| DELETE | `/api/tags/:id` | write |
| PATCH | `/api/tags/:id` | write |
| POST | `/api/tags/:id/aliases` | write |
| DELETE | `/api/tags/:id/aliases/:alias` | write |
| GET | `/api/tags/:id/related` | public |
| POST | `/api/tags/merge` | write |
| GET | `/api/tags/resolve` | public |

### apps/api/src/routes/taxonomy.ts（6）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/taxonomy/audit` | write |
| GET | `/api/taxonomy/proposals` | read |
| POST | `/api/taxonomy/proposals/:id/apply` | write |
| POST | `/api/taxonomy/proposals/:id/dismiss` | write |
| POST | `/api/taxonomy/proposals/batch` | write |
| GET | `/api/taxonomy/tags/stats` | public |

### apps/api/src/routes/telemetry.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/events` | ? |
| GET | `/api/stats` | read |
| POST | `/api/vitals` | public |

### apps/api/src/routes/tokens.ts（6）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/tokens` | admin |
| POST | `/api/tokens` | admin |
| DELETE | `/api/tokens/:id` | admin |
| PATCH | `/api/tokens/:id` | admin |
| POST | `/api/tokens/:id/revoke` | admin |
| POST | `/api/tokens/:id/rotate` | admin |

### apps/api/src/routes/trash.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/trash` | read |
| DELETE | `/api/trash/:id` | admin |
| POST | `/api/trash/:id/restore` | write |

### apps/api/src/routes/vault.ts（5）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/vault/import-sync` | public |
| POST | `/api/vault/import-sync` | public |
| DELETE | `/api/vault/sync` | public |
| GET | `/api/vault/sync` | public |
| PUT | `/api/vault/sync` | public |

### apps/api/src/routes/verify.ts（2）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/sites/:id/verify` | public |
| POST | `/api/sites/:id/verify` | public |

### apps/api/src/routes/video-bili-summary.ts（1）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| POST | `/api/videos/bili-summary` | public |

### apps/api/src/routes/videos.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/videos` | read |
| GET | `/api/videos/:id` | read |
| POST | `/api/videos/copilot` | public |

### apps/api/src/routes/visual.ts（2）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/mcp` | public |
| POST | `/api/mcp` | public |

### apps/api/src/routes/wanted-searches.ts（3）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/me/wanted` | public |
| POST | `/api/me/wanted` | public |
| DELETE | `/api/me/wanted/:id` | public |

### apps/api/src/routes/workspaces.ts（7）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/workspaces` | public |
| POST | `/api/workspaces` | public |
| DELETE | `/api/workspaces/:id` | public |
| PATCH | `/api/workspaces/:id` | public |
| GET | `/api/workspaces/:id/members` | public |
| POST | `/api/workspaces/:id/members` | public |
| DELETE | `/api/workspaces/:id/members/:userId` | public |

### apps/api/src/server.ts（2）

| 方法 | 路径 | scope(注册声明) |
|---|---|---|
| GET | `/api/docs` | read |
| GET | `/api/openapi.json` | read |

## 数据库总览

- 双驱动单 schema：lite=better-sqlite3（SQLite），standard=node-postgres（PG）；另有 libsql 方言类型。schema.ts（1152 行）只用双方言共有列类型，drizzle 定义 **61** 表；向量/FTS 由适配器层虚拟表/扩展实现。
- 全仓 DDL 去重 **97** 表：61 drizzle + 36 子系统 DDL（driver.ts 幂等 DDL、migrate.ts 列迁移、jobs-schema、plugin-taps-schema、crawl/scene/hotlist/drama 等）。
- 迁移：driver CREATE TABLE IF NOT EXISTS（只建新表）+ migrate.ts 启动查列补列（幂等）+ migrations/schema-migrations.ts 版本化迁移（_schema_migrations 清单+checksum，P0-34-A 路径安全刚合入 #827）+ 专项迁移 15 文件（分类树重构、去重、事件幂等、插件 tap、场景三表、healing proposals、drop-useless 等）。索引/虚拟表语句 grep 约 330 处（含重复定义，不作精确计数）。
- FTS：SQLite FTS5（fts.ts 218 行，含 substring 索引）/ PG FTS（fts-pg.ts 153 行）；向量：sqlite-vec / pgvector / memory 三适配（vector/ 6 文件），embeddings 表存向量 blob+模型标识。
- 本机 PG 验证已补齐（2026-12-17，postgresql-16+pgvector，PG 套件实跑绿，见记忆）；生产库方言/规模仓内不可见，剩余队列。

## 表清单（97，按域分组；* = 非 drizzle、子系统 DDL）

- 目录核心：categories, sites, tags, tag_aliases, site_tags, site_facets, site_relations, collections, collection_items, public_pages, site_prices, comparison_snapshots, comparison_snapshot_shares, site_radar, site_id_aliases*, category_remaps*, taxonomy_proposals
- 用户/身份：users, sessions, user, session, account, verification（better-auth 四表与旧两表并存）, revoked_users, auth_tokens, api_tokens, identity_aliases, identity_merges, user_profiles, user_settings, user_custom_sites*, notifications, notification_outbox*, wanted_searches, watch_entries*
- 用户数据/同步：favorites, favorite_folders, search_history, user_vault_sync, user_import_vault_sync, user_import_vault_conflict_snapshots, user_workspace_blobs, user_sync_state*, events, query_site_ctr*
- 插件：plugins, plugin_versions, plugin_reviews, plugin_review_helpful_votes, plugin_review_reports*, plugin_stars, plugin_installs, plugin_reports, plugin_author_profiles*, plugin_embeddings, plugin_taps*, short_links
- AI/检索：embeddings, favorite_ask_embeddings, user_llm_configs, llm_usage, llm_model_prices, llm_quota_reservations
- 采集/治理：crawl_sources, crawl_tasks*, crawl_ai_moderation_decisions*, crawl_moderation_gold_cases*, crawl_moderation_gold_assignments*, crawl_moderation_gold_annotations*, crawl_moderation_model_evaluations*, site_discovery_candidates*, submission_owners*, submission_reviews*, site_reports*, site_healing_proposals*, site_archives
- 运营/任务：jobs, job_runner_lease*, idempotency, audit_logs, health_checks, screenshot_captures*, daily_briefs*, hotlist_sources*, hotlist_entries*, drama_check_states*, data_version, system_states, _schema_migrations*, migration_failures*, _better_auth_backfill_log*
- 视频：video_categories*, video_items*, video_replacements*
- 场景：scene_favorites*, scene_generated*, scene_submissions*

## 已知缺陷（DB/API）

- 双套用户/会话表并存，退役路径未完成。
- 36 表不在 drizzle schema，类型安全靠手写行收窄；check-schema-parity 脚本守漂移。
- fixall 入队：已吊销 token 轮换回死凭据（high）、个人令牌上限竞态（high）、插件计数非原子（low）、三处 admin 写无审计（medium）、POST /api/sites/:id/visual 恒 400 死面（low）——均 2026-12-17 台账，本轮未复验。
- 426 路由中 admin 100 条攻击面大；开放模式直连风险靠运维配置。

## 剩余队列

- BFF route.ts 逐条清单与 hub 代理白名单（route-policy）对照。
- 生产 DB 方言/行数/慢查询（需生产只读证据）。
- 每表列级字典（本轮只到表级+关键列）。
