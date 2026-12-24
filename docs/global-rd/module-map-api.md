# 模块地图 · API（apps/api 中枢）

> 基线 main `99f86ad48e16daab112792909302aabdb664d995`，2026-12-17。证据：ls-tree 全量清单（src 233 = 根 83 + routes 83 + jobs 31 + seed-data 21 + drama 9 + crawl 3 + hotlist 2 + brief 1）+ 深读 main/index/server 注册段/context/config/auth 导出 + jobs/tasks 清单。覆盖：文件名全量入册，逐路由端点表待滚动（可由 hub-route-policy.generated 半自动生成）。

## 0. 定位

`@navhub/api` Fastify 中枢：REST 426 路由（metrics）、任务 Runner、种子、OpenAPI。依赖 ai/core/store/fastify/better-auth。入口 `src/main.ts`（导入即启动，避主模块判断坑）：loadEnvFile(仓库根 .env) → loadConfig → createContext → buildServer → registerCompression（须早于 listen）→ JobRunner（NAVHUB_JOBS_ENABLED 可关，单实例锁）→ 启动期自愈一族（审计队列迁移、plugin_taps Blob 迁移、video catalog 对账、导航分片预热、分类树收敛；均失败不阻断启动、留日志）。`src/index.ts` 为可复用出口（config/context/llm-config/server/storage/auth/index-site/index-plugin/plugins-search），MCP 共用同一装配保证行为一致。构建：tsc 或 esbuild bundle dist/main.mjs（better-sqlite3/sqlite-vec external）。

## 1. 装配与横切（根目录核心件）

| 模块 | 核心导出/职责 | 依赖/DB | 安全边界/风险 |
|---|---|---|---|
| config.ts | loadConfig/AppConfig/NavHubMode(lite\|standard)/assertSecurityConstraints；.env.example 680 行环境面源头 | 环境变量 | **criticalFiles**；生产安全约束在此断言，改默认=改全部署 |
| context.ts | createContext/AppContext/Capabilities：装配 repo、search、embedding、llm 等 | store/ai/core | 能力开关决定 lite/standard 行为差，测试须双模式 |
| server.ts | buildServer：cors/rate-limit 注册、openapi.json/docs、71 路由插件注册（行 1181–1253）、错误包络、scope 钩子 | 全部 routes | **criticalFiles**；注册顺序/钩子链敏感；新路由在此登记 + 重跑 hub 策略/契约生成 |
| auth.ts | ApiScope(read/favorites/write/admin)、RouteScope(+public)、hashToken/generateToken/parseScopes/scopeSatisfies/secureEqual/bearerOf、OPEN_MODE_SCOPES、ANONYMOUS_IDENTITY | store tokens/users | **criticalFiles**；开放模式匿名 admin 是 lite 单机语义，公网部署靠端口回环+网关（ADR-0013 open-mode scope grant） |
| auth-better.ts + routes/auth-better.ts | better-auth 接线（ADR-0012，NextAuth→better-auth 迁移） | store better-auth 表 | 双栈并存期；会话/账号生命周期高风险 |
| error-envelope.ts / idempotency.ts / trace-context.ts / http-compression.ts / internal-traffic.ts / identity-signature.ts | 统一错误包络、幂等键、追踪、压缩、内部流量识别、web↔hub 身份签名 | — | internal-traffic 误判=限流豁免滥用；签名与 web lib/identity-signature 必须同口径 |
| metrics.ts/metrics-counters.ts/probe-metrics-buffer.ts/user-center-metrics.ts | Prometheus 指标（docs/OBSERVABILITY 现行） | store events | 指标基数/标签膨胀风险 |
| storage.ts/navigation-shards.ts/video-shards.ts | 导航分片生成/预热/自愈、视频分片 | store + 文件 | 分片陈旧=首页旧数据；ensureNavigationShardsFresh 启动预热 |
| seed.ts/seed-main.ts/admin-seed.ts/seed-plugins.ts/seed-retirements.ts + seed-data/21 + 三个大 json（seed-data/popularity-data 46,870 行/category-align-data 13,079 行） | 种子与数据收敛（分类注册表、143 站、插件种子同步） | store 全表 | 必须仓库根 CWD；seed 是数据治理动作，生产慎跑 |
| migrate.ts | CLI 迁移入口（pnpm --filter @navhub/api migrate） | store migrate | 见 core-store 册迁移体系，high 路径 |

## 2. routes/（83 文件，71 插件注册）

按域分组（文件）：

- **目录核心**：sites、categories、tags、facets、aliases、relations、taxonomy、collections、recipes、similar、rank、graph、public-pages、custom-sites、site-prices、site-reports、submissions、trash、assets、screenshots、visual、verify。写路径经 repo + index-site 向量化；sites/favorites 归属越界映射 400（FavoriteFolderNotOwnedError）。
- **搜索/AI**：search、ask、ai-find、ai-chat、copilot、ai-config、enrich、compare(+snapshots/share)、wanted-searches、history、profile、me、me-scenes、scenes、scene-reviews。LLM 额度/用量闸门（llm-quota/llm-usage/llm-prices/llm-config 根件）在此层拦截流式响应；ai-chat 路由 criticalFiles floor 96.29%。
- **用户/账号**：account、identity、tokens、vault（E2EE）、crdt、workspaces、favorites、newsletter、auth-better。vault 服务端只存密文（core/vault 契约）；tokens 签发 admin 面。
- **插件**：plugins.ts + plugins/ 子目录 p1-market-browse/p2-detail-and-tools/p3-versions-and-reviews/p4-publish-and-engage/p5-shortlinks-and-taps/plugin-job-status + plugin-audit(-jobs)/plugin-overlap/plugin-presentation/plugin-idempotency。发布审核链（ai-plugin-auditor 根件 + 静态审计）是代码执行/供应链边界。
- **采集治理**：crawl-sources、crawl-operations、crawl-overview（详见 crawl-ops 册）。
- **内容垂直**：videos、video-bili-summary、drama-calendar/rankings/unified、hotlist、navsphere（上游兼容面）。
- **运维**：health、health-audit、link-health、import-health、audit、stats、jobs、backup、archive（快照 sanitizeSnapshotHtml 第一层清洗）、telemetry、errors（client-errors）、shared（路由共享件）、import-privacy-gate。

每路由声明 scope（public/read/write/admin）→ 生成 hub 策略表 + OpenAPI + REST 契约三件套；coverage criticalFiles 覆盖全部路由文件逐文件 floor（scene-reviews 仅 30% 为已知欠账）。新增路由流程：routes 建文件 → server 注册 → gen-hub-route-policy → gen-rest-contracts → check:generated → 补 criticalFiles 登记。

## 3. jobs/（31）+ jobs.ts（2,789 行）

JobRunner（jobs.ts 根件）：单实例锁、重试（MAX_JOB_ATTEMPTS）、告警 webhook（重试耗尽才发、store 去重）、审计队列。jobs/ 子目录：index/schedules/cron/task-registry/active-runner + tasks/ 26 个任务：health-check、metadata-refetch、rank-recompute、search-ctr-aggregate、hotlist-refresh、daily-brief、data-retention、scheduled-backup、purge-trash、screenshot-capture、site-self-healing、token-audit、audit-scrub、mcp-audit-reconciliation、plugin-seed-sync/plugin-tap-sync/plugin-url-health、crawl-fetch/crawl-moderate/crawl-sources/crawl-url-queue、drama-calendar/check/rankings/unified、favorite-ask-backfill。job kind 矩阵有生成台账（gen-job-kind-matrix）；payload 契约在 core/job-payloads。ADR-0006 单写者收敛。风险：任务与在线写共享 DB 写闸门（store/db-access 快照进 /api/metrics）；改调度先看 schedules + 任务幂等性。

## 4. AI/领域根件（与 ai-mcp 册交叉）

ai-chat.ts/ai-finder.ts/ask.ts/ask-retrieval.ts/copilot-grounding.ts/site-decision.ts/scene-generate/resolve/submissions/favorites/generated/enrich-fields/facet-backfill/profile-service/candidate-probe/site-probe/probe-cache/healing-proposals/screenshot-capture/screenshots/newsletter/notifications/alerts/alert-dedupe/audit-queue-service/tap-sync-service/plugin-seed-sync/plugin-audit/index-site/index-plugin/plugins-search/video-catalog(-boot/-main)/popularity-backfill-main/baseline/security-readiness/fs-file-store/outbound-budget/model-json。职责：把 packages/ai 能力编排成产品行为（找站、问答接地、场景生成、探活、自愈提案）。出站预算 outbound-budget 与 ai/ssrf 共同构成出站边界；screenshot/probe 类是 SSRF 高危面。

## 5. drama/（9）/ hotlist/（2）/ brief/（1）/ crawl/（3）

内容垂直与采集解析子模块，crawl 三件（crawl-parse/crawl-rate-limit/robots-rules）见 crawl-ops 册。drama 与 data/dist/dramas.unified.json、video-catalog 影子表对账相关。

## 6. 测试

apps/api/test 383 文件：全链路集成、路由契约（error/response/search-*-contract/vault-telemetry）、metrics、crawl 12 件、backend-lint-gate（与 CI lint:backend 配对，check-ci-gate 守）。覆盖 floor lines 82.25%（12-03 基线）。e2e admin/auth/copilot 相关 spec 在根 e2e。

## 7. 风险汇总

- high 路径：auth/config/server、vault、tokens、backup/archive、plugin 发布审核、crawl 出站、llm 额度闸门。
- 已知：scene-reviews 覆盖 30% 欠账；jobs.ts 2,789 行单文件 Runner；seed 大 json 入仓；双 auth 栈。
- TODO 标记实测 0 处。

## 8. 剩余队列

83 路由逐文件端点/scope/仓储表 → jobs 26 任务逐个调度/幂等/写表 → 根件 83 逐文件导出索引 → seed-data 21 清单。
