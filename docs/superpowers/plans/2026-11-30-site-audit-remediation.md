# 网站扫描整改实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 把扫描确认的首访、收藏、SEO、健康巡检和工程门禁问题变成可验证、可回滚的交付批次。

**Architecture:** 以 `apps/web-overlay` 为前端唯一事实源，`apps/web` 通过 `pnpm mirror:web` 生成。首访事件复用现有 telemetry 端点和 events 表，存储层为无 siteId 事件补齐同日 eventId 幂等。健康队列只改变候选排序，不改变探测写入与 broken 判定。

**Tech Stack:** Next.js/React Server Components、Fastify、SQLite/PostgreSQL 双方言仓储、Vitest、Playwright、GitHub Actions。

**Spec:** `docs/specs/SPEC-网站扫描整改执行-2026-11-30.md`

## Global Constraints

- 只编辑本分支拥有并逐项验证的文件；不使用 `git add -A`。
- 前端业务文件只改 `apps/web-overlay`，镜像通过 `pnpm mirror:web`。
- 新增行为先写测试并确认失败，再写最小实现。
- 不改 `/ask` 的 noindex/follow 与 sitemap 排除口径。
- 首访事件只使用 `first_visit_navigation`、`outcome` 和 `sessionId`，不引入 `navigated`。

---

### Task 1: 首批前端可达性与 `/drama` metadata

**Files:**
- Modify: `apps/web-overlay/src/app/search/search-results.tsx`
- Modify: `apps/web-overlay/src/app/favorites/page.tsx`
- Modify: `apps/web-overlay/src/app/me/me-view.tsx`
- Modify: `apps/web-overlay/src/app/drama/page.tsx`
- Test: `apps/web-overlay/test/p3-13-search-result-row.test.ts`
- Test: `apps/web-overlay/test/drama-metadata.test.ts`
- Test: `e2e/search-favorite.spec.ts`

- [x] 写结果行收藏和两处 `/ask` 入口的行为测试，先运行确认缺口失败。
- [x] 在 `ResultRow` 操作区挂载现成 `FavoriteButton`，不让搜索结果文件变成 client component。
- [x] 在收藏页和用户中心加真实 `Link href="/ask"`，保持入口常显。
- [x] 让 `/drama` 使用 `pageShareMetadata({ url: '/drama', title, description })`，补 canonical/og:url 共享字段。
- [x] 镜像到 `apps/web`，运行针对性 Vitest、overlay/generated 检查。

### Task 2: 首访导航遥测与幂等

**Files:**
- Modify: `apps/api/src/routes/telemetry.ts`
- Modify: `packages/store/src/repository/events.ts`
- Modify: `packages/store/src/migrations/schema-migrations.ts`
- Create: `apps/web-overlay/src/lib/visit-session.ts`
- Modify: `apps/web-overlay/src/lib/navhub-api.ts`
- Test: `apps/api/test/telemetry-first-visit.test.ts`
- Test: `packages/store/test/event-idempotency.test.ts`、`packages/store/test/schema-migrations.test.ts`
- Test: `apps/web-overlay/test/visit-session.test.ts`
- Test: `apps/web-overlay/test/first-visit-delivery.test.ts`

- [x] 写 API 白名单、sessionId meta、重复 eventId 与漏斗聚合测试，确认当前失败。
- [x] 写 sessionStorage 会话 ID 的浏览器安全降级测试。
- [x] 实现单 kind `first_visit_navigation`；此 kind 强制 sessionId/eventId/合法阶段，未知 kind 仍 400。
- [x] 将无 siteId 的 eventId/day 纳入应用预筛，并增加只针对首访 kind 的部分唯一索引迁移。
- [x] 添加客户端事件类型和惰性会话 ID helper；不在本任务改搜索算法。
- [x] 运行 SQLite 测试；未配置 `NAVHUB_TEST_DATABASE_URL`，PostgreSQL 运行时未验证，不能把跳过计为通过。

### Task 3: 健康巡检选择顺序

**Files:**
- Modify: `apps/api/src/jobs.ts`
- Modify: `packages/store/src/repository/sites.ts`
- Test: `apps/api/test/health-coverage-patrol.test.ts`

- [x] 先增加候选选择的排序测试：可见/热门、类目未探测、逾期、broken 复核分别可进入预算。
- [x] 在 SQL 查询中加入稳定的优先级字段和显式 tie-breaker，避免随机顺序。
- [x] 保持 backfill/refresh 配额、超时协作和 broken 连续失败阈值不变。
- [x] 运行健康巡检相关测试与只读 coverage 检查，记录实际统计；不变量通过，覆盖/新鲜度 SLO 仍欠账。
- [x] 统一 SEO/健康数据过滤与指标命名，重新生成内容标签、描述及过期草稿的质量清单；不编造内容或引用旧统计。

### Task 4: SEO 与工程门禁

**Files:**
- Modify: `.github/workflows/ci.yml`
- Modify: lint warning 对应的 overlay 源文件
- Test: 现有 SEO/lint/gate tests

- [x] 先为 CI SEO 命令写配置级可执行测试或复用现有 workflow gate 检查。
- [x] 把 PR SEO 检查接入既有 check-isr-live 构建后的真实 HTTP 门禁，不把 `/ask` 放入 sitemap；新增 nightly/成功生产部署只读审计。
- [x] 逐条修复本轮实测六条 lint warning（历史扫描七条），只删除确认未使用的符号。
- [x] 运行 lint、typecheck、generated checks 和 SEO 脚本；生产启动受环境策略拒绝，HTTP 实测仅开发服务，未声称生产验证。

### Task 5: 新构建性能验证与交付

**Files:**
- Modify only if fresh evidence justifies it: `scripts/bundle-budget.json` or lazy-load source files
- Test: bundle budget/perf scripts and relevant E2E

- [x] 在隔离 dist 目录 `.next-audit-ready` 做最终构建（exit 0、207/207），运行 bundle report（violations=[]）与四档 first-screen probe。
- [ ] 按新构建产物定位最大同步 chunk，优化首页至相对现有预算约 10% 余量并补行为回归。
- [x] 不改变预算；安全拆分后首页余量仍不足 10%，原始差额与限制写入 `docs/reports/site-audit-2026-11-30.md`，该性能目标保留未完成。
- [x] 浏览器发现既有首次聚焦时 Tooltip 挂载重建链接的问题：独立回归 RED 后固定组件层级，GREEN 保留原节点、焦点和 Space 速览；MobileNav 水合修复后四档矩阵连同收藏/焦点最终 11 passed。
- [x] 最终构建发现全局导航带入完整模式注册表；先以独立打包测试 RED，再抽离轻量模式 ID 事实源，定向 48 passed；重新构建消除 `/pack` 超预算，不提高预算。
- [x] 复核工作树只包含本批 55 个文件，最终全量 1249 files /15653 passed（PG 跳过不计覆盖），逐文件 stage、正常钩子 commit；实现 `54490523` 已以 TLS 配置 push 到 `github/feat/site-audit-1130`，ls-remote 核对远端与本地 SHA 一致；不合并、不部署。
