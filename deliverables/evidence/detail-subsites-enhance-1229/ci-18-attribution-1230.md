# PR #1829（head `b934e92dd`）CI 18 红逐项归因清单（2026-12-30）

- 被审 PR：[#1829](https://github.com/xujinlong76-star/znwzdh/pull/1829)（`feat/detail-subsites-enhance-1229@b934e92dd85010f055b6ed4f7c870b0e71701f3f`，base `main@fb588b6ee`）
- `b934e92dd` check-runs 总计 **32**：**18 failure / 13 success / 1 skipped**
- 对照基线（同日无关 PR）：Run [`52569228840`](https://github.com/xujinlong76-star/znwzdh/actions/runs/52569228840)（`fix/repeat-query-param-1229@20943fb45`，17 failure / 7 success / 1 skipped）与 Run `52563108150`（`DIY Layout Playwright E2E`）

## 汇总结论

- **分支引入红：1 项（子步级）**
  - `门禁接线（boundaries / 文档生成物）` 内的 **`PR 不带文档生成物` (`scripts/check-generated-not-in-pr.mjs`)**：`4ca2b6cd8` 为通过本地 `pre-commit`（`scripts/install-git-hooks.mjs:196` 无条件对 `^(docs/|...|\.(test|spec)\.(ts|tsx|mjs)$)` 执行 `gen-docs-index.mjs --check` 与 `gen-docs-metrics.mjs --check`），带入了 `docs/docs-index.json` 与 `docs/metrics.json`。
  - **规则互斥死锁说明（与 PR #1828 `58q8-开发进度总表.md:309` 同源）**：若不带这 2 份文件，本地 `pre-commit`（第 55–58 行）必红、无法在不跳钩子（`NAVHUB_SKIP_PRECOMMIT=1`）的情况下提交；若带这 2 份文件，CI `pr-generated-artifacts` 必红。因本单明确要求「不跳门禁」，暂维持现状不绕过钩子，待独立治理 PR 修复 `scripts/install-git-hooks.mjs:196` 后一并从 PR 移除这 2 份生成物。
- **存量 / 基础设施红：17 项（外加 `门禁接线` 的 `file-line-ratchet` 子步）**——全部在无关对照 PR `52569228840` / `52563108150` 复现，且 **覆盖率全量 41 条失败断言 `ONLY_IN_OURS_TESTS: []`（0 条本分支独有）**。
- **本分支相比基线已修复项**：
  1. `跨生成物一致性 (--source-only)`：PR #1829 PASS（对照 PR `52569228840` 红于 migration manifest 漂移）；
  2. `file-line-ratchet` 的 `site-detail-view.tsx`：基线 `1769 → 1784 (+15)` 违规 → PR #1829 降至 `1768`（20 项 → 19 项）；
  3. `apps/web/test/mock-hygiene.test.ts`：PR #1829 通过（对照 PR `52569228840` 红）。

## 18 项失败 Check-Run 逐项明细

| # | Check-Run 名（Job ID） | 失败步骤 | 归因 | 一手证据 |
|---|---|---|---|---|
| 1 | `门禁接线（boundaries / 文档生成物）` (`162565166127`) | ① `文件行数棘轮` ② `PR 不带文档生成物` | **混合：②分支引入（钩子死锁） / ①存量** | ① 19 项违规合计超 1945 行，**不含本分支任何文件**（`site-detail-view.tsx` 已降至 1768 ≤ 1769）；② `check-generated-not-in-pr.mjs` 报 `docs/docs-index.json`、`docs/metrics.json`（见上方死锁说明）。注：`boundaries` / `generated-consistency --source-only` / `quarantine-ledger` 均 PASS。 |
| 2 | `前端门禁（Web typecheck / lint / build）` (`162565740711`) | `check-no-raw-palette.mjs` | **存量** | `tsc`、`eslint`（0 error）、`check-no-explicit-any` 均 PASS；仅 `sites-directory-filterable-grid.tsx` 4 处 raw palette（本分支未改，对照 PR `52569228840` 逐字同红）。 |
| 3 | `测试（SQLite 默认方言，分片 1/3）` (`162565741027`) | 单元/接口测试 + 红灯台账 | **存量** | 16 个失败文件（全数落于对照 PR `52569228840` 失败集）。其中 `fullscan-l-residuals` 两边均 6 项、`keyboard-activation` 两边均 1 项 `sl-backdrop`（`fb588b6ee` 第 489 行 → 本分支第 552 行位移，非新增）。 |
| 4 | `测试（SQLite 默认方言，分片 2/3）` (`162565741035`) | 单元/接口测试 + 红灯台账 | **存量** | 10 个失败文件 / 12 失败用例（全数落于对照 PR `52569228840` 失败集，含 `site-detail-404`、`brand-58q8-guard`、`field-names` 等）。 |
| 5 | `测试（SQLite 默认方言，分片 3/3）` (`162565740972`) | 单元/接口测试 + 红灯台账 | **存量** | 6 个失败文件 / 10 失败用例（全数落于对照 PR `52569228840` 失败集，含 `knn-detail-link-guard`、`content-json-strict` 等）。 |
| 6 | `覆盖率门禁（W1 ratchet · coverage-thresholds.json）` (`162565741090`) | 全量测试（含覆盖率插桩） | **存量** | `32 failed | 1796 passed | 6 skipped (1834)`、`41 failed | 20959 passed`；**`check-coverage.mjs` 阈值本身已达标通过**；与对照 PR `52569228840`（33 文件 / 42 用例）逐条比对：`ONLY_IN_PR1829 = []`，`ONLY_IN_OTHER_PR = [mock-hygiene.test.ts]`。 |
| 7 | `线上 ISR 抽查（CI 内自建预览，PR 门禁）` (`162565741067`) | `ISR 线上抽查` | **存量** | `sitemap 120s 内没有 /site/* 条目（当前条目数 18）`（对照 PR `52569228840` 逐字同红）。 |
| 8 | `响应式布局验收（PR 档：390 + 1366）` (`162565741222`) | `执行响应式矩阵（PR 档）` | **存量** | `Route "/": Next.js encountered URL data in generateViewport()` + `390x844 首屏完整可见卡片仅 0 张`（2 failed / 42 passed；对照 PR `52569228840` 逐字同红）。 |
| 9–16 | `浏览器 E2E 自动化测试（Playwright，分片 1/8 ~ 8/8）` | `执行 Playwright E2E 测试` | **基础设施（OOM）** | 全 8 片 `[WebServer] FATAL ERROR: Ineffective mark-compacts near heap limit Allocation failed - JavaScript heap out of memory`（~2040MB），`[e2e-prod] 生产构建失败`（对照 PR `52569228840` 8/8 同死）。 |
| 17 | `E2E (desktop-chromium)` (`162565164442`) | `Run DIY Layout Playwright tests` | **存量** | `e2e/diy-layout.spec.ts:835`、`e2e/diy-layout.spec.ts:1316`（2 failed / 12 passed；与本 PR 零交集，对照 Run `52563108150` 亦有 DIY 失败）。 |
| 18 | `CI 整体通过 (All Checks Passed)` (`162575007470`) | `评估检查结果` | **聚合门** | 汇总上述 `test-sqlite`/`test-web`/`check-isr-live`/`test-e2e`/`test-responsive-pr`/`coverage`/`verify-gates`。 |

## 通过 / 跳过项（13 绿 + 1 跳过）

- 绿（13）：`覆盖层与扩展规范性检查`、`跨方言测试（PostgreSQL）`、`MCP HTTP 生产入口冒烟（真进程 + /health）`、`依赖审计`、`CodeQL`、`镜像构建与启动冒烟（api / web / migration）`、`依赖缓存预热（hosted 官方源）`、`变更面判定（docs-only 路径过滤）`、`E2E (mobile-narrow)`、`Analyze (javascript-typescript)`、`links-pr`、`Analyze (actions)`、`label`
- 跳过（1）：`运行时线上检查（生产预览，非 PR 门禁）`
