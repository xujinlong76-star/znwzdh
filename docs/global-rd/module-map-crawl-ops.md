# 模块地图 · 采集治理 + 工程运维

> 基线 main `99f86ad48e16daab112792909302aabdb664d995`，2026-12-17。证据：crawl 相关文件全量 grep 清单（41 件）、scripts 前缀计数、workflows 清单与 ci.yml jobs grep、docker/extension 清单、生成链脚本头。覆盖：采集链文件全量入册；scripts 381 分组盘点，逐个用途待滚动。

## 1. 采集治理（crawl）全链

链路：采集源登记 → 到期扫描 → URL 任务队列 → 抓取（robots/限速/SSRF）→ 解析 → AI 审核/候选队列 → 人工金标/运营面 → 入库或驳回。文件全量（41 件含测试）：

| 层 | 文件 | 职责 |
|---|---|---|
| 解析/合规 | apps/api/src/crawl/{crawl-parse,crawl-rate-limit,robots-rules}.ts、crawl-source-parser.ts | HTML/源解析、域名限速、robots 规则判定 |
| 审核策略 | apps/api/src/crawl-moderation-policy.ts、crawl-moderation-run.ts | AI 审核策略与执行（配合 ai/moderation 金标） |
| 任务 | apps/api/src/jobs/tasks/{crawl-sources,crawl-url-queue,crawl-fetch,crawl-moderate}.task.ts | 源到期扫描、URL 队列消费、抓取、审核四段流水 |
| API | apps/api/src/routes/{crawl-sources,crawl-operations,crawl-overview}.ts | 源 CRUD、运营操作、总览（admin scope） |
| 仓储 | packages/store/src/repository/{crawl-tasks,crawl-sources,crawl-ai-moderation,discovery-candidates}.ts + migrations/crawl-tasks-indexes.ts | URL 级任务队列、源到期/回写、AI 审核记录、候选队列与双人金标标注 |
| 表 | crawl_sources（schema.ts）、crawl_tasks、候选/金标表（迁移 20261124_crawl_sources、20261124_crawl_governance_tables、20261213_crawl_gold_source_candidate） | 见迁移台账 |
| 前端 | web-overlay/src/app/admin/crawl-ops/page.tsx | 采集运营面 |
| 测试 | api/test crawl-* 12 件（fetch-task/moderation-policy/run/operations/p12b/parse/robots/source-parser/sources-admin/sources-worker/url-queue）、store/test crawl-{ai-moderation,gold-claim,tasks}、web crawl-page-isr | 覆盖抓取/审核/队列/金标认领 |

安全边界：抓取是 SSRF 主战场——出站经 ai/ssrf + outbound-budget，robots 与限速是合规/礼貌边界（绕过即治理事故）；候选入库须过 AI 审核+人工金标双闸，自动 approve 阈值在 moderation policy；采集源 URL 本身是不可信输入（crawl-source-parser 校验）。数据治理相邻面：taxonomy 治理（core/store）、site-dedupe、data-retention 任务、submission/site-reports 路由、scripts 的 clean-*/db-* 数据脚本——改治理规则先看金标/候选存量影响。

已知：deliverables 有 crawl-reachability-governance-proposal 与 web-audit crawl 产物（历史提案，非现行实现，以代码为准）。

## 2. 工程运维（scripts 381 + CI + Docker + 扩展）

### 2.1 scripts/（381 文件，metrics 口径 340 文件/78,777 行）

构成：顶层 313、lib 37、fixtures 13、poc-measure 8、perf 5、test 3、guard-patches/windows 各 1。顶层前缀：check-* 104、gen-* 10、db-* 9、ci-* 7、build/generate/sync/test 各 6、curated 5、backup/clean/e2e/export/fix/seo 各 4。测试 120 件与守卫配对。

按职能分组：
- **生成/镜像链**：vendor-web、generate-web-mirror、sync-{core-mirrors,vendored,manifest-parity,overlay-drift,web-overlay}、apply-web-overlay、gen-{hub-route-policy,docs-metrics,docs-index,file-index,overlay-baseline,job-kind-matrix,indexnow-key,nav-baseline}、generate-{rest-contract-types,category-registry-snapshot,gatus-config}、check-{generated-all,generated-consistency,web-overlay,core-mirrors}（详见 overview §5）。
- **门禁/校验**：check-* 104 件覆盖 import-boundaries、schema-parity、ci-gate、coverage、bundle/html/page-payload 预算、env-surface、root-hygiene、large-files/file-line-ratchet、no-explicit-any/no-raw-palette、quarantine、source-truth、dead-modules、pseudo-guards 等；verify.mjs/verify-guard/verify-ui-acceptance 聚合；precommit/pre-push 钩子链（install-git-hooks、precommit-select、check-web-overlay --staged）。
- **CI 工具**：ci-status/ci-logs/explain-ci-failure/repro-ci/check-ci-gate、test-impact（受影响测试选择）、worker-budget、vitest-github-reporter、flaky/junit-summary。
- **数据/运维**：backup/db-backup-verify/db-rehearse（docs/BACKUP-RUNBOOK 现行）、data-retention、clean-taxonomy-and-duplicates、seed-loadtest/load-baseline、pg-check/run-pg-suite、doctor、self-healing-agent（site:heal）、dev-all/run（本地全栈拉起）、commit-safe/safe-commit/push-to-github-safety。
- **SEO/增长**：seo-audit、html-budget、indexnow(-submit)、search-eval.mts、perf/{api-bench,first-screen}、ui-sim、run-responsive/run-e2e-batches。

风险：scripts 是与 api 同量级的子系统且多为门禁本体——改 check-* 等于改门禁，须配对测试同批（既有约定）；check 脚本默认纯校验不自愈，自愈必须显式命令（防漂移被抹除）。TODO 标记 3 处。

### 2.2 CI/CD（.github/workflows 13）

ci.yml（15 jobs）：changes → test-sqlite/test-postgres/test-web/check-isr-live/check-web-overlay/docker-smoke/audit/seo-audit-prod/coverage/test-responsive-pr/mcp-http-smoke/verify-gates → ci-passed。专项：codeql、health-probe（线上探活）、indexnow、links-pr/links-weekly、responsive-nightly、seo-audit-weekly、video-harvest/video-health-sweep（cron 类，涉 CRON_SECRET 对齐）、diy-layout-e2e、bundle-diagnose、pr-labeler。分支保护/合并门禁见 docs/CI-BRANCH-PROTECTION（现行）；覆盖率门禁见 overview §8。已知运维面（记忆口径，非本轮实测）：自托管 runner offline 时 main CI queued、线上部署滞后于 main——地图引用 CI 结论时注明 runner 状态。

### 2.3 Docker/部署

根 Dockerfile + docker/{Dockerfile.api,Dockerfile.web,Dockerfile.web.slim,docker-compose.yml,docker-compose.standard.yml,entrypoint.sh,entrypoint-web.sh,entrypoint-web-standalone.sh} + 根 docker-compose.yml。api 8787 回环绑定 + /api/ready 健康检查；web 3000 经 NAVHUB_STORAGE_BASE_URL 直连 api；entrypoint 负责 seed-on-start 等启动收敛（与 api/main 启动自愈分工）。部署/回滚 docs/DEPLOYMENT-RUNBOOK、RELEASE（现行）。改 Dockerfile 依赖清单须同步 pnpm-workspace overrides（ERR_PNPM_LOCKFILE_CONFIG_MISMATCH 历史坑，workspace 注释有记）。

### 2.4 extension/（10）与 misc

浏览器扩展：manifest.json/background.js/popup/options/newtab（html+js）/shared.js/README。独立于 workspace，无构建链登记——改动靠手工验证（P2：无自动化测试）。types/ 1 文件、data/dist 3 文件、deliverables 325 历史产物（审计/验收证据，非运行时，勿引用为现行行为）。

## 3. 风险汇总

- high：crawl 出站/robots/审核闸门、check-* 门禁本体、CI verify-gates/coverage、Docker 依赖清单与 overrides 同步、backup/rehearse 脚本（数据安全）。
- P1：overrides 复核到期 2026-12-31 集中（overview §9）；scripts 逐个用途未全量登记，新人易重复造轮子（既有脚本头注释多有分工说明，新增前先 grep）。
- P2：extension 无测试；deliverables 与源码同仓膨胀克隆。

## 4. 剩余队列

scripts check-* 104 逐个门禁归属/触发点表 → crawl 四任务调度周期/限速参数实测 → workflows 13 逐个触发/密钥面 → docker 三镜像差异表 → extension 功能面。
