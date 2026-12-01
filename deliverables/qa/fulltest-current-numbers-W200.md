# 全量测试当前数字（W200 · 干净 HEAD 窗口重取）

## 取数前提（必须如实说明，影响"干净窗口"成立）
开跑瞬间 `git rev-parse --short HEAD` = `999ecaaf`（与任务书一致），但同一条命令里 `git status --porcelain` 计数已经是 **3**（我发回的字面输出）；测试跑完后复查为 **21 项改动**（10 M + 11 ??）。并发会话在开跑前后写入了 ci.yml / gates.json / ci-defused.mjs / telemetry.ts / search-results.tsx / schema-migrations.ts 等，以及新测试 `apps/api/test/telemetry-first-visit.test.ts`、`packages/store/test/event-null-site-idempotency.test.ts`、`pg-null-site-idempotency.e2e.test.ts`。
⇒ **这次全量实测的对象是 HEAD=999ecaaf + 并发在途改动，不是纯干净 HEAD**。这正好解释了下面绝大多数失败集中在 CI 门禁/契约/迁移这些被并发改动的面上。不能把这次数字当成"999ecaaf 单点的干净基线"。

## 命令原文 + exit code
```
cd C:\Users\88\Desktop\web\源码镜像
pnpm test > %TEMP%\w200-fulltest.log 2>&1
FULLTEST_EXIT=1
```
（pnpm test 实际执行 `vitest run --reporter=default --reporter=./scripts/vitest-github-reporter.mjs`）

## 统计行原文
```
Test Files  6 failed | 1247 passed | 2 skipped (1255)
Tests  17 failed | 15715 passed | 35 skipped | 4 todo (15771)
Start at  08:04:47
Duration  994.14s (tests 51%, import 46%, transform 3%, worker 1%)
```

## 失败清单（6 文件 / 17 条）与逐条定性
按文件分组（每条均有 FAIL 原文）：

1. `scripts/check-ci-gate.test.ts`（1 条）：「撤防账接线…9 个作业 / 35 道门禁」→ 实际输出 `37 道门禁`。**定性：真回归（并发改 gates.json/ci.yml 使撤防账从 35 涨到 37，测试硬编码期望未同步）**。隔离复跑 `LINT/CIGATE_EXIT=1`，`Tests 1 failed | 21 passed (22)` ⇒ 非 load flake。
2. `scripts/check-defused-thickness.test.ts`（3 条）：三档退出码 / --json / 消融。**定性：真回归（同 35→37 口径不一致）**。
3. `scripts/ci-defused-thickness.test.ts`（4 条）：齐账轮 / 厚账 / 消融 / 登记表合计 35。**定性：真回归（同口径）**。
4. `scripts/ci-defused.test.ts`（5 条）：全绿输入 / 留痕 notice / parseDefusedTrace 等。**定性：真回归（同口径）**。
5. `apps/api/test/backend-lint-gate.test.ts`（1 条）：`crawl-operations.ts:4,13` 六处 `@typescript-eslint/no-unused-vars`（evaluateSiteModerationGoldSet / moderateSiteWithAi / ChatMessage / LlmProvider / resolveLlm / llmProviderReady / LlmSource）。**定性：真回归（源码删用了这些 import 但没删 import；非我改、非 flake）**。隔离复跑 `LINT_EXIT=1`，`Tests 1 failed | 2 passed (3)`。
6. `apps/api/test/response-contracts.test.ts`（3 条）：契约基线不陈旧「基线里的读路由不存在了：GET /api/admin/crawl/moderation-gold-assignments/metrics」+ 读路由登记 + 写路由 allowlist。**定性：真回归（592004a2「孤儿端点删除」删了该路由，但 fixture 基线未同步）**。

**已知 flake 复查**：W159 的 `check-bundle-budget` 30s 超时（隔离跑 220s）这次**没有复现**——6 个失败文件里没有它。不再把它计入已知 flake。

**是否有"新引入"**：5、6 两类是昨夜 592004a2 等提交引入的确定性回归；1–4 类是并发在途改动引入的口径漂移。没有一条可以归为负载抖动，全部已用隔离复跑或错误原文确认。

## 与 W159 的对比（增量来源）
- W159：`Tests 1 failed | 15704 passed | 35 skipped | 4 todo (15744)`，1253 files，EXIT=1（当时 2 failed files）。
- W200：`Tests 17 failed | 15715 passed | 35 skipped | 4 todo (15771)`，1255 files，EXIT=1（6 failed files）。
- 总用例 +27（15744→15771），通过 +11（15704→15715）。文件 +2（1253→1255）。
- 增量来源（`git diff --stat d8bf8eaf..HEAD` 只读统计）：d8bf8eaf→999ecaaf 共 8 笔提交，测试面 30 个文件变动 +1652/−73 行；主要新增：`seo-index-loop.test.ts`(+197)、`site-peek-report.test.ts`(+186)、`metadata-refetch-task.test.ts`(+155)、`search-feedback-replay.test.ts`(+134)、`sessions-behavior.test.ts`(+134)、`auth-tokens-behavior.test.ts`(+126)、`fixture-safeparse-claims.test.ts`(+85)、`workspaces-api.test.ts`(+93)、`search-palette-syntax-hint.test.ts`(+70)、`site-card.test.ts`(+59)、`jobs-honesty.test.ts`(+61)、`tags-taxonomy.test.ts`(+27)。另有并发在途的 `telemetry-first-visit.test.ts` / `event-null-site-idempotency.test.ts` / `pg-null-site-idempotency.e2e.test.ts`（未入库，本次全量也把它们纳入了收集面）。
- 定性：通过数增量来自上述新增测试；失败数从 1→17 来自并发改动造成的门禁口径不一致 + 源码 lint/契约基线未同步，**不是测试本身变脆**。

## 结论（不放水）
- 「全量测试当前数字」本轮实测：**15715 passed / 17 failed / 35 skipped / 4 todo（15771 总数）**，EXIT=1。
- 放行门禁此项**未过**。17 条失败全部有确定性归因，不属于可接受抖动；其中 16 条是昨夜/并发提交的同步欠账（gates 35→37、孤儿端点删了但 fixture 未清、crawl-operations 未用 import），1 条 CI-gate 同口径。
- 建议：先在干净树上把 6 个失败文件对应的口径/基线同步（由总管派给对应所有权角色），再重跑一次 `pnpm test` 取真正干净 HEAD 的数字；本报告不把并发在途的数冒充放行依据。全程未 skip、未改断言、未改源码、未 commit/push。
