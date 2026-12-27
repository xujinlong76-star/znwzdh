# CI Delta: HEAD 66be5ba39 vs MAIN fc9b51f4e
HEAD total=32, MAIN total=29

| Check Name | MAIN | HEAD | Delta |
| :--- | :--- | :--- | :--- |
| Analyze (actions) | success | success | SAME |
| Analyze (javascript-typescript) | success | success | SAME |
| CI 整体通过 (All Checks Passed) | N/A | failure | N/A->failure |
| CodeQL | N/A | success | N/A->success |
| E2E (desktop-chromium) | N/A | failure | N/A->failure |
| E2E (mobile-narrow) | N/A | success | N/A->success |
| MCP HTTP 生产入口冒烟（真进程 + /health） | queued | success | queued->success |
| harvest | failure | N/A | failure->N/A |
| label | N/A | success | N/A->success |
| links-pr | N/A | failure | N/A->failure |
| probe | failure | N/A | failure->N/A |
| 依赖审计 | queued | success | queued->success |
| 依赖缓存预热（hosted 官方源） | success | success | SAME |
| 前端门禁（Web typecheck / lint / build） | queued | failure | queued->failure |
| 变更面判定（docs-only 路径过滤） | success | success | SAME |
| 响应式布局验收（PR 档：390 + 1366） | queued | failure | queued->failure |
| 响应式矩阵全量（6 视口） | failure | N/A | failure->N/A |
| 测试（SQLite 默认方言，分片 1/3） | queued | failure | queued->failure |
| 测试（SQLite 默认方言，分片 2/3） | queued | failure | queued->failure |
| 测试（SQLite 默认方言，分片 3/3） | queued | failure | queued->failure |
| 浏览器 E2E 自动化测试（Playwright，分片 1/8） | queued | failure | queued->failure |
| 浏览器 E2E 自动化测试（Playwright，分片 2/8） | queued | failure | queued->failure |
| 浏览器 E2E 自动化测试（Playwright，分片 3/8） | queued | failure | queued->failure |
| 浏览器 E2E 自动化测试（Playwright，分片 4/8） | queued | failure | queued->failure |
| 浏览器 E2E 自动化测试（Playwright，分片 5/8） | queued | failure | queued->failure |
| 浏览器 E2E 自动化测试（Playwright，分片 6/8） | queued | failure | queued->failure |
| 浏览器 E2E 自动化测试（Playwright，分片 7/8） | queued | failure | queued->failure |
| 浏览器 E2E 自动化测试（Playwright，分片 8/8） | queued | failure | queued->failure |
| 线上 ISR 抽查（CI 内自建预览，PR 门禁） | queued | failure | queued->failure |
| 覆盖层与扩展规范性检查 | queued | success | queued->success |
| 覆盖率门禁（W1 ratchet · coverage-thresholds.json） | queued | failure | queued->failure |
| 跨方言测试（PostgreSQL） | queued | success | queued->success |
| 运行时线上检查（生产预览，非 PR 门禁） | skipped | skipped | SAME |
| 镜像构建与启动冒烟（api / web / migration） | queued | success | queued->success |
| 门禁接线（boundaries / 文档生成物） | queued | failure | queued->failure |

## Failure Annotations (HEAD)

### CI 整体通过 (All Checks Passed) (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160587715897)
- [failure] .github:88 |  | Process completed with exit code 1.
- [failure] .github:87 |  | CI 汇总拒绝：test-sqlite 期望 success，实际 failure

### 浏览器 E2E 自动化测试（Playwright，分片 8/8） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004662)
- [notice] .github:73 | CI 门禁撤防 | test-e2e 4 道门禁全部跑过（分片 8 不适用：quarantine-e2e、quarantine-list、quarantine-check）（其中 4 道判红，见那一步自己）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 3 个）
- [failure] .github:16 |  | Process completed with exit code 1.
- [failure] .github:12 |  | Process completed with exit code 1.
- [failure] .github:10 |  | Process completed with exit code 2.
- [failure] .github:61 |  | Process completed with exit code 1.
- [failure] .github:60 |  | 报错抽样：Error: Process from config.webServer was not able to start. Exit code: 1|
- [failure] .github:59 |  | E2E rc=1；失败用例：（未解析到，见下方抽样）

### 浏览器 E2E 自动化测试（Playwright，分片 7/8） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004602)
- [notice] .github:73 | CI 门禁撤防 | test-e2e 4 道门禁全部跑过（分片 7 不适用：quarantine-e2e、quarantine-list、quarantine-check）（其中 4 道判红，见那一步自己）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 3 个）
- [failure] .github:16 |  | Process completed with exit code 1.
- [failure] .github:12 |  | Process completed with exit code 1.
- [failure] .github:10 |  | Process completed with exit code 2.
- [failure] .github:61 |  | Process completed with exit code 1.
- [failure] .github:60 |  | 报错抽样：Error: Process from config.webServer was not able to start. Exit code: 1|
- [failure] .github:59 |  | E2E rc=1；失败用例：（未解析到，见下方抽样）

### 浏览器 E2E 自动化测试（Playwright，分片 2/8） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004505)
- [notice] .github:73 | CI 门禁撤防 | test-e2e 4 道门禁全部跑过（分片 2 不适用：quarantine-e2e、quarantine-list、quarantine-check）（其中 4 道判红，见那一步自己）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 3 个）
- [failure] .github:16 |  | Process completed with exit code 1.
- [failure] .github:12 |  | Process completed with exit code 1.
- [failure] .github:10 |  | Process completed with exit code 2.
- [failure] .github:61 |  | Process completed with exit code 1.
- [failure] .github:60 |  | 报错抽样：Error: Process from config.webServer was not able to start. Exit code: 1|
- [failure] .github:59 |  | E2E rc=1；失败用例：（未解析到，见下方抽样）

### 浏览器 E2E 自动化测试（Playwright，分片 6/8） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004503)
- [notice] .github:73 | CI 门禁撤防 | test-e2e 4 道门禁全部跑过（分片 6 不适用：quarantine-e2e、quarantine-list、quarantine-check）（其中 4 道判红，见那一步自己）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 3 个）
- [failure] .github:16 |  | Process completed with exit code 1.
- [failure] .github:12 |  | Process completed with exit code 1.
- [failure] .github:10 |  | Process completed with exit code 2.
- [failure] .github:60 |  | Process completed with exit code 1.
- [failure] .github:59 |  | 报错抽样：Error: Process from config.webServer was not able to start. Exit code: 1|
- [failure] .github:58 |  | E2E rc=1；失败用例：（未解析到，见下方抽样）

### 浏览器 E2E 自动化测试（Playwright，分片 1/8） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004502)
- [notice] .github:73 | CI 门禁撤防 | test-e2e 7 道门禁全部跑过（其中 4 道判红，见那一步自己）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 3 个）
- [failure] .github:17 |  | Error: No tests found
- [failure] .github:16 |  | Process completed with exit code 1.
- [failure] .github:12 |  | Process completed with exit code 1.
- [failure] .github:10 |  | Process completed with exit code 2.
- [failure] .github:60 |  | Process completed with exit code 1.
- [failure] .github:59 |  | 报错抽样：Error: Process from config.webServer was not able to start. Exit code: 1|
- [failure] .github:58 |  | E2E rc=1；失败用例：（未解析到，见下方抽样）

### 浏览器 E2E 自动化测试（Playwright，分片 4/8） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004481)
- [notice] .github:73 | CI 门禁撤防 | test-e2e 4 道门禁全部跑过（分片 4 不适用：quarantine-e2e、quarantine-list、quarantine-check）（其中 4 道判红，见那一步自己）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 3 个）
- [failure] .github:16 |  | Process completed with exit code 1.
- [failure] .github:12 |  | Process completed with exit code 1.
- [failure] .github:10 |  | Process completed with exit code 2.
- [failure] .github:61 |  | Process completed with exit code 1.
- [failure] .github:60 |  | 报错抽样：Error: Process from config.webServer was not able to start. Exit code: 1|
- [failure] .github:59 |  | E2E rc=1；失败用例：（未解析到，见下方抽样）

### 浏览器 E2E 自动化测试（Playwright，分片 5/8） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004328)
- [notice] .github:73 | CI 门禁撤防 | test-e2e 4 道门禁全部跑过（分片 5 不适用：quarantine-e2e、quarantine-list、quarantine-check）（其中 4 道判红，见那一步自己）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 3 个）
- [failure] .github:16 |  | Process completed with exit code 1.
- [failure] .github:12 |  | Process completed with exit code 1.
- [failure] .github:10 |  | Process completed with exit code 2.
- [failure] .github:60 |  | Process completed with exit code 1.
- [failure] .github:59 |  | 报错抽样：Error: Process from config.webServer was not able to start. Exit code: 1|
- [failure] .github:58 |  | E2E rc=1；失败用例：（未解析到，见下方抽样）

### 浏览器 E2E 自动化测试（Playwright，分片 3/8） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004319)
- [notice] .github:73 | CI 门禁撤防 | test-e2e 4 道门禁全部跑过（分片 3 不适用：quarantine-e2e、quarantine-list、quarantine-check）（其中 4 道判红，见那一步自己）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 3 个）
- [failure] .github:16 |  | Process completed with exit code 1.
- [failure] .github:12 |  | Process completed with exit code 1.
- [failure] .github:10 |  | Process completed with exit code 2.
- [failure] .github:60 |  | Process completed with exit code 1.
- [failure] .github:59 |  | 报错抽样：Error: Process from config.webServer was not able to start. Exit code: 1|
- [failure] .github:58 |  | E2E rc=1；失败用例：（未解析到，见下方抽样）

### 测试（SQLite 默认方言，分片 2/3） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004285)
- [notice] .github:42 | CI 门禁撤防 | test-sqlite 3 道门禁全部跑过（其中 1 道判红，见那一步自己）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 2 个）
- [failure] .github:13 |  | Process completed with exit code 1.
- [failure] apps/web/test/site-detail-404.test.ts:165 | 岛内把同分类站点渲染成站内 /site 链接，分类入口按 canLinkCategory 门控 | expected '\'use client\'\n\n/**\n * 站点详情客户端岛（Si…' to contain 'href={`/site/${encodeURIComponent(s.i…'
- [failure] apps/web/test/site-detail-404.test.ts:105 | 客户端岛承接交互，并由壳下发 id + 首屏 initialSite（SSR 直出 h1 与正文） | expected 'import type { Metadata } from \'next\…' to match /<SiteDetailView\s+key=\{safeId\}\s+id…/
- [failure] apps/web/test/brand-58q8-guard.test.ts:60 | 运行时代码/OG/alt/邮件/扩展无旧品牌词残留 | expected [ Array(1) ] to deeply equal []
- [failure] apps/web/test/fullscan-a8-visit-reporting.test.ts:358 | 每个出站锚点与程序化出站要么 handler 级上报、要么在 snippet 白名单内 | expected [ …(7) ] to deeply equal []
- [failure] apps/api/test/jobs-audit-atomicity.test.ts:129 | cancel：审计失败回滚状态，不触发 AbortSignal 或 SSE | expected 1 to be +0 // Object.is equality
- [failure] apps/web/test/list-degrade.test.ts:55 | 页面壳把 HotView 挂上 SSR（壳不能空挂） | expected 'import { Suspense } from \'react\'\ni…' to contain 'initialTrending={trending}'
- [failure] apps/api/test/copilot-grounding.test.ts:96 | 把 null description 归一化，避免前端渲染出 undefined 文本 | expected { siteId: 's1', slug: null, …(3) } to deeply equal { siteId: 's1', title: '示例', …(2) }
- [failure] apps/web/test/video-sitemap-honesty.test.ts:108 | route 无语义合并残留：origin 只认配置、空目录守卫在生成层 | Target cannot be null or undefined.
- [failure] apps/api/test/copilot-stream.test.ts:329 | 正文分块抵达，URL 被拆在两块里也能拼回候选；done 是改写后的终稿 | expected [ { …(5) } ] to deeply equal [ { …(4) } ]
- [failure] apps/web/test/field-names.test.ts:249 | 0 处没有可访问名的控件 | 这些控件没有可访问名（placeholder 不算），请补 aria-label 或与 <label> 关联：

### 测试（SQLite 默认方言，分片 3/3） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004281)
- [notice] .github:42 | CI 门禁撤防 | test-sqlite 3 道门禁全部跑过（其中 1 道判红，见那一步自己）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 2 个）
- [failure] .github:13 |  | Process completed with exit code 1.
- [failure] apps/web/test/knn-detail-link-guard.test.ts:44 | apps/web：KNN 卡含站内详情内链 | expected '\'use client\'\n\n/**\n * 站点详情客户端岛（Si…' to contain 'href={`/site/${encodeURIComponent(s.i…'
- [failure] apps/web-overlay/scripts/marketplace-filters.test.ts:45 | round-trips Chinese search terms and non-default filters | expected { kind: 'search-pack', …(4) } to deeply equal { kind: 'search-pack', …(3) }
- [failure] apps/web-overlay/scripts/marketplace-filters.test.ts:21 | accepts bundle kind deep links and falls back for unknown values | expected { kind: 'bundle', …(4) } to deeply equal { kind: 'bundle', q: '', …(2) }
- [failure] apps/web-overlay/scripts/marketplace-filters.test.ts:12 | parses search, kind and sort for unified-search deep links | expected { Object (kind, invalidKind, ...) } to deeply equal { kind: 'theme', q: '开发者', …(2) }
- [failure] apps/web/test/hot-retry-keeps-stale.test.ts:42 | 新品榜：失败一路不覆盖，setFresh 在 failed.fresh 守卫块内 | expected 'if (reloadToken === 0) return\n    le…' to contain 'setFresh(f)'
- [failure] apps/web/test/hot-retry-keeps-stale.test.ts:34 | 热度榜：失败一路不覆盖，setTrending 在 failed.trending 守卫块内 | expected 'if (reloadToken === 0) return\n    le…' to contain 'setTrending(t.sites)'
- [failure] apps/web/test/content-json-strict.test.ts:124 | changelog.json：无孤立代理转义，且 JSON.parse 通过 | changelog.json 存在 1 处会让 next build 失败的孤立代理：L1 短转义 "\\u" —— JSON.parse 能过，但 Turbopack 的 serde 会拒绝（unexpected end of hex escape）: expected [ { kind: '短转义', line: 1, …(1) } ] to deeply equal []
- [failure] apps/web/test/opaque-code-sandbox-guard.test.ts:278 | CSP 指令读取得到真值，取不到时如实为空而不是蒙混 | expected 'script-src \'self\' \'unsafe-inline\'…' to be 'script-src \'self\' \'unsafe-inline\'…' // Object.is equality
- [failure] apps/web/test/hot-recompute-stamp.test.ts:72 | 客户端重试刷新走 fetchTrendingMeta，时间戳随之更新 | expected '\'use client\'\n\n/**\n * 榜单页客户端岛：热度榜…' to contain 'setTrending(t.sites)'
- [failure] apps/web/test/hot-recompute-stamp.test.ts:34 | page.tsx：loadHot 取 trending 响应的 recomputedAt 并透传给 HotView | expected 'import { Suspense } from \'react\'\ni…' to contain '<HotView\n        initialTrending={tr…'

### 测试（SQLite 默认方言，分片 1/3） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004266)
- [notice] .github:42 | CI 门禁撤防 | test-sqlite 3 道门禁全部跑过（其中 1 道判红，见那一步自己）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 2 个）
- [failure] .github:13 |  | Process completed with exit code 1.
- [failure] apps/web/test/ask-page.test.ts:157 | 引用只渲染服务端引用表：角标 [n] + 站内站点页 + safeHref 外链，不渲染模型原文链接 | expected '\'use client\'\n\n/**\n * 问问我的收藏（/ask…' to contain 'href={`/site/${encodeURIComponent(car…'
- [failure] apps/web/test/fullscan-l-residuals.test.ts:2165 | G4/G5 通用写侧守卫（词法扫描）：变量键赋值默认命中，白名单外零命中 | expected [ …(6) ] to deeply equal []
- [failure] apps/web/test/og-metadata.test.ts:156 | MIGRATED 清单覆盖全部 pageShareMetadata 使用者，不许再漂移 | 这些文件已接入 pageShareMetadata 但未登记进 MIGRATED 守卫清单：en/page.tsx: expected [ 'en/page.tsx' ] to deeply equal []
- [failure] apps/web/test/og-metadata.test.ts:140 | 已迁移页面全部走 pageShareMetadata，不再裸写 openGraph 对象 | changelog/page.tsx 未接入 pageShareMetadata: expected 'import type { Metadata } from \'next\…' to contain 'pageShareMetadata({'
- [failure] apps/web/test/og-metadata.test.ts:131 | helper 始终带 type/siteName/locale/images，并输出大图卡 twitter | expected 'import { cacheLife, cacheTag } from \…' to contain 'locale: \'zh_CN\''
- [failure] apps/web/test/route-state-coverage.test.ts:334 | 没有路由的崩溃只剩全局兜底（踢出外壳）——逐目录检查 | expected [ 'en' ] to deeply equal []
- [failure] apps/web/test/route-state-coverage.test.ts:327 | 没有路由在慢网下白屏——逐目录检查，豁免必须在清单里 | expected [ 'en' ] to deeply equal []
- [failure] apps/web/test/hot-site-projection.test.ts:58 | 只保留消费面字段，冗余字段不保留 | expected [ 'categoryId', 'createdAt', …(11) ] to deeply equal [ 'categoryId', 'createdAt', …(10) ]
- [failure] apps/web/test/keyboard-activation.test.ts:299 | 每一处都必须在白名单里说明「键盘怎么做同一件事」 | 这些地方只有鼠标能点，且没有登记原因：
- [failure] apps/web/test/a11y-contrast.test.ts:408 | 搜索弹窗徽章与百度外链：R30/R31/R32；第二档 R29 纯图标亦已 -700（残留 rose-600 为 0） | expected '\'use client\'\n\n/**\n * SpotlightMo…' to contain 'text-xs px-2.5 py-1 rounded-lg bg-ros…'

### 覆盖率门禁（W1 ratchet · coverage-thresholds.json） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004227)
- [notice] .github:27 | CI 门禁撤防 | coverage 2 道门禁全部跑过（其中 1 道判红，见那一步自己）｜可信度：本作业不判整前端类型——它只重建/运行前端产物、不做整前端 tsc，全量判定只在 test-web 的 web-typecheck（在册准备步骤 1 个）
- [warning] .github:47 |  | [coverage] 近线预警：criticalFiles apps/api/src/routes/audit.ts lines 100.00% 距 floor 100.00% 仅 0.00pp
- [warning] .github:46 |  | [coverage] 近线预警：criticalFiles apps/api/src/routes/ai-find.ts functions 100.00% 距 floor 100.00% 仅 0.00pp
- [warning] .github:45 |  | [coverage] 近线预警：criticalFiles apps/api/src/routes/ai-chat.ts functions 100.00% 距 floor 100.00% 仅 0.00pp
- [warning] .github:44 |  | [coverage] 近线预警：criticalFiles apps/api/src/routes/aliases.ts functions 100.00% 距 floor 100.00% 仅 0.00pp
- [warning] .github:43 |  | [coverage] 近线预警：criticalFiles apps/api/src/config.ts functions 100.00% 距 floor 100.00% 仅 0.00pp
- [warning] .github:42 |  | [coverage] 近线预警：criticalFiles apps/api/src/auth.ts branches 92.86% 距 floor 92.85% 仅 0.01pp
- [warning] .github:41 |  | [coverage] 近线预警：criticalFiles apps/api/src/auth.ts functions 100.00% 距 floor 100.00% 仅 0.00pp
- [warning] .github:40 |  | [coverage] 近线预警：criticalFiles apps/api/src/auth.ts lines 100.00% 距 floor 100.00% 仅 0.00pp
- [warning] .github:39 |  | [coverage] 近线预警：criticalFiles apps/api/src/server.ts branches 86.82% 距 floor 86.33% 仅 0.49pp
- [warning] .github:38 |  | [coverage] 近线预警：criticalFiles apps/api/src/server.ts lines 96.26% 距 floor 95.56% 仅 0.70pp
- [failure] .github:37311 |  | Process completed with exit code 1.

### 响应式布局验收（PR 档：390 + 1366） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004210)
- [warning] .github:2 |  | Node.js 20 is deprecated. The following actions target Node.js 20 but are being forced to run on Node.js 24: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02. For more information see: https://github.blog/changelog/2025-09-19-deprecation-of-node-20-on-github-actions-runners/
- [failure] .github:5346 |  | Process completed with exit code 1.

### 线上 ISR 抽查（CI 内自建预览，PR 门禁） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004171)
- [warning] .github:83 | CI 门禁撤防 | check-isr-live 4 道门禁里 2 道没跑成；没跑成的步骤 id：isr-linkgraph、isr-rate-limit；根因：ISR 线上抽查 --live（三层契约 + sitemap 族下限）（id: isr-live）判红——默认条件下排在它后面的每一步都会被跳过
- [failure] .github:58 |  | Process completed with exit code 1.
- [failure] .github:50 |  | sitemap 120s 内没有 /site/* 条目（中枢失联或 seed 空），当前条目数 18

### 前端门禁（Web typecheck / lint / build） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160583004144)
- [warning] .github:85 | CI 门禁撤防 | test-web 12 道门禁里 2 道没跑成；没跑成的步骤 id：web-sites-budget、web-html-budget；根因：首屏预算硬门禁（id: web-budget）判红——默认条件下排在它后面的每一步都会被跳过
- [failure] .github:30 |  | Process completed with exit code 1.
- [failure] scripts/bundle-budget.json:48 | 首屏预算超限 /site/[id] | 实测 1081 KB > 预算 1064 KB（超 17 KB）。先优化再按真实产物重定基线：node scripts/check-bundle-budget.mjs --report
- [failure] scripts/bundle-budget.json:10 | 首屏预算超限 / | 实测 1550 KB > 预算 1545 KB（超 5 KB）。先优化再按真实产物重定基线：node scripts/check-bundle-budget.mjs --report
- [failure] scripts/bundle-budget.json:105 | 首屏预算超限 /vm/[mode] | 实测 1552 KB > 预算 1547 KB（超 5 KB）。先优化再按真实产物重定基线：node scripts/check-bundle-budget.mjs --report
- [warning] apps/web/src/components/bookmark-importer.tsx:19 |  | 'AlertCircle' is defined but never used. Allowed unused vars must match /^_/u                      
- [warning] apps/web/src/components/bookmark-importer.tsx:19 |  | 'CheckCircle' is defined but never used. Allowed unused vars must match /^_/u                      
- [warning] apps/web/src/components/bookmark-importer.tsx:19 |  | 'FileUp' is defined but never used. Allowed unused vars must match /^_/u                           
- [warning] apps/web/src/components/bookmark-importer-lock.tsx:19 |  | 'ImportResult' is defined but never used. Allowed unused vars must match /^_/u
- [warning] apps/web/src/app/me/data/page.tsx:80 |  | 'writeSessionRaw' is defined but never used. Allowed unused vars must match /^_/u
- [warning] apps/web/src/app/marketplace/page.tsx:15 |  | 'marketplaceKindLabel' is defined but never used. Allowed unused vars must match /^_/u
- [warning] apps/web/src/app/brief/page.tsx:58 |  | 'DESCRIPTION' is assigned a value but never used. Allowed unused vars must match /^_/u
- [warning] apps/web/src/app/api/navigation/reorder/route.ts:12 |  | 'NavigationData' is defined but never used. Allowed unused vars must match /^_/u          
- [warning] apps/web/src/app/api/navigation/reorder/route.ts:4 |  | 'getFileContentWithStatus' is defined but never used. Allowed unused vars must match /^_/u
- [warning] apps/web/src/app/api/navigation/export/route.ts:2 |  | 'NextResponse' is defined but never used. Allowed unused vars must match /^_/u

### 门禁接线（boundaries / 文档生成物） (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265346/job/160582686039)
- [warning] .github:55 | CI 门禁撤防 | verify-gates 8 道门禁里 3 道没跑成；没跑成的步骤 id：docs-metrics、file-index、docs-index；根因：文件行数棘轮（check-file-line-ratchet）（id: file-line-ratchet）判红——默认条件下排在它后面的每一步都会被跳过
- [failure] .github:32 |  | Process completed with exit code 1.

### E2E (desktop-chromium) (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265288/job/160582685233)
- [failure] .github:228 |  | Process completed with exit code 1.
- [notice] .github:224 | 🎭 Playwright Run Summary |   2 failed     [desktop-chromium] › e2e/diy-layout.spec.ts:835:3 › DIY 排版工坊 - Phase 1 › 1.2 跨分类拖拽精准落位（数量变化 + 指定索引插入） @desktop-only      [desktop-chromium] › e2e/diy-layout.spec.ts:1316:3 › DIY 排版工坊 - Phase 3 › 3.3 画布框选、批量拖拽叠层徽章与单次原子撤销 @desktop-only    12 passed (3.3m)
- [failure] e2e/diy-layout.spec.ts:1415 | [desktop-chromium] › e2e/diy-layout.spec.ts:1316:3 › DIY 排版工坊 - Phase 3 › 3.3 画布框选、批量拖拽叠层徽章与单次原子撤销 @desktop-only |   2) [desktop-chromium] › e2e/diy-layout.spec.ts:1316:3 › DIY 排版工坊 - Phase 3 › 3.3 画布框选、批量拖拽叠层徽章与单次原子撤销 @desktop-only       Retry #1 ───────────────────────────────────────────────────────────────────────────────────────     Error: expect(received).toBe(expected) // Object.is equality      Expected: 14     Received: 173        1413 |     const srcAfter = await getCardIdsInBlock(srcBlock);       1414 |     const dstAfter = await getCardIdsInBlock(dstBlock);     > 1415 |     expect(srcAfter.length).toBe(srcBefore.length - selectedIds.length);            |                             ^       1416 |     expect(dstAfter.length).toBe(dstBefore.length + selectedIds.length);       1417 |     for (const id of selectedIds) {       1418 |       expect(dstAfter).toContain(id);         at /home/runner/work/znwzdh/znwzdh/e2e/diy-layout.spec.ts:1415:29
- [failure] e2e/diy-layout.spec.ts:1415 | [desktop-chromium] › e2e/diy-layout.spec.ts:1316:3 › DIY 排版工坊 - Phase 3 › 3.3 画布框选、批量拖拽叠层徽章与单次原子撤销 @desktop-only |   2) [desktop-chromium] › e2e/diy-layout.spec.ts:1316:3 › DIY 排版工坊 - Phase 3 › 3.3 画布框选、批量拖拽叠层徽章与单次原子撤销 @desktop-only      Error: expect(received).toBe(expected) // Object.is equality      Expected: 14     Received: 173        1413 |     const srcAfter = await getCardIdsInBlock(srcBlock);       1414 |     const dstAfter = await getCardIdsInBlock(dstBlock);     > 1415 |     expect(srcAfter.length).toBe(srcBefore.length - selectedIds.length);            |                             ^       1416 |     expect(dstAfter.length).toBe(dstBefore.length + selectedIds.length);       1417 |     for (const id of selectedIds) {       1418 |       expect(dstAfter).toContain(id);         at /home/runner/work/znwzdh/znwzdh/e2e/diy-layout.spec.ts:1415:29
- [failure] e2e/diy-layout.spec.ts:865 | [desktop-chromium] › e2e/diy-layout.spec.ts:835:3 › DIY 排版工坊 - Phase 1 › 1.2 跨分类拖拽精准落位（数量变化 + 指定索引插入） @desktop-only |   1) [desktop-chromium] › e2e/diy-layout.spec.ts:835:3 › DIY 排版工坊 - Phase 1 › 1.2 跨分类拖拽精准落位（数量变化 + 指定索引插入） @desktop-only       Retry #1 ───────────────────────────────────────────────────────────────────────────────────────     Error: expect(received).toBe(expected) // Object.is equality      Expected: 15     Received: 174        863 |     const dstAfter = await getCardIdsInBlock(targetBlock);       864 |     > 865 |     expect(srcAfter.length).toBe(srcBefore.length - 1);           |                             ^       866 |     expect(srcAfter).not.toContain(draggedSiteId);       867 |     expect(dstAfter.length).toBe(dstBefore.length + 1);       868 |     expect(dstAfter.indexOf(draggedSiteId)).toBeLessThanOrEqual(1);         at /home/runner/work/znwzdh/znwzdh/e2e/diy-layout.spec.ts:865:29
- [failure] e2e/diy-layout.spec.ts:865 | [desktop-chromium] › e2e/diy-layout.spec.ts:835:3 › DIY 排版工坊 - Phase 1 › 1.2 跨分类拖拽精准落位（数量变化 + 指定索引插入） @desktop-only |   1) [desktop-chromium] › e2e/diy-layout.spec.ts:835:3 › DIY 排版工坊 - Phase 1 › 1.2 跨分类拖拽精准落位（数量变化 + 指定索引插入） @desktop-only      Error: expect(received).toBe(expected) // Object.is equality      Expected: 15     Received: 168        863 |     const dstAfter = await getCardIdsInBlock(targetBlock);       864 |     > 865 |     expect(srcAfter.length).toBe(srcBefore.length - 1);           |                             ^       866 |     expect(srcAfter).not.toContain(draggedSiteId);       867 |     expect(dstAfter.length).toBe(dstBefore.length + 1);       868 |     expect(dstAfter.indexOf(draggedSiteId)).toBeLessThanOrEqual(1);         at /home/runner/work/znwzdh/znwzdh/e2e/diy-layout.spec.ts:865:29

### links-pr (https://github.com/xujinlong76-star/znwzdh/actions/runs/51938265309/job/160582685184)
- [failure] .github:18 |  | Process completed with exit code 1.
- [failure] .github:17 |  | links-pr: 发现内部死链（lychee 退出码 2），阻塞合入。请修复 README.md / docs / wiki.md 里的失效站内链接或锚点。