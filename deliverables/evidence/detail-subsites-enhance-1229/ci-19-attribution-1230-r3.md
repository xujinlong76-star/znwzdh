# PR #1829（head `ce56bf804`）CI 19 红逐项归因清单（2026-12-30 复核）

- 被审 PR：[#1829](https://github.com/xujinlong76-star/znwzdh/pull/1829)（`feat/detail-subsites-enhance-1229@ce56bf804ccf149affb9bb5556af246d3f41b7ba`，base `main@fb588b6ee`）
- `ce56bf804` check-runs 总计 **32**：**19 failure / 12 success / 1 skipped**
- 对比基线：前 head `b934e92dd`（18 红 / 13 绿 / 1 跳过）+ 同日无关 PR Run `52569228840`（`fix/repeat-query-param-1229`）+ `52563108150`（`DIY Layout`）+ 治理 PR [#1854](https://github.com/xujinlong76-star/znwzdh/pull/1854)（`head=c8489e1bb`，当前 **`open / merged=false`**，其 `门禁接线` 中 `跨生成物一致性` 与 `PR 不带文档生成物` 均已 **`success`**）

## 结论摘要

- **覆盖率全量 41 条失败断言**：对比 `b934e92dd` **`NEW_IN_CE56 = []` / `FIXED_FROM_B934 = []`**；对比无关 PR `52569228840` **`ONLY_IN_OURS_TESTS = []`**（0 条本分支引入）。
- **新增第 19 红 `E2E (mobile-narrow)` (`162746633203`)**：实为 **`e2e/diy-layout.spec.ts:903:3 › DIY 排版工坊 - Phase 1 › 1.4 悬停胶囊隐藏卡片至回收站并支持原位还原`**（`expect(hideBtn).toBeVisible() failed`，1 failed / 6 passed）。同用例在无关对照 Run `52563108150` 亦曾首轮失败（`main` 基线不稳定/flaky 用例，PR #1829 零修改 DIY 排版文件）。
- **唯一分支引入红（1 子步）**：`门禁接线 · PR 不带文档生成物`（`docs/docs-index.json`、`docs/metrics.json`）。因 **PR #1854 仍为 `open / merged=false`**，共享 `.git/hooks/pre-commit`（`main@fb588b6ee`）仍强制校验 `gen-docs-index/metrics --check`；按「不跳门禁、不合并 `#1854`、不越界夹带 `#1854` 改动」原则，暂无法在本轮提交中无跳过移除这两份文件——待 `#1854` 合入 `main` 并重装共享钩子后，单条移除提交即可清零该红。

## 19 项失败 Check-Run 逐项表

| # | Check-Run（Job ID） | 失败步骤 | 归因 | 证据摘要 |
|---|---|---|---|---|
| 1 | `门禁接线（boundaries / 文档生成物）` (`162746633000`) | ① `文件行数棘轮` ② `PR 不带文档生成物` | 混合：①存量 / **②分支引入（待 `#1854` 合入）** | ① 19 项违规合计超 1945 行，不含本 PR 文件（`site-detail-view.tsx` 本轮再降至 `1756 ≤ 1769`）；② `docs/docs-index.json`、`docs/metrics.json`（`--source-only` PASS）。 |
| 2 | `前端门禁（Web typecheck / lint / build）` (`162747190085`) | `check-no-raw-palette.mjs` | 存量 | `sites-directory-filterable-grid.tsx` 4 处 raw palette（本 PR 未改）。 |
| 3 | `测试（SQLite 默认方言，分片 1/3）` (`162747190204`) | 单元/接口测试 + 红灯台账 | 存量 | `16 failed \| 595 passed \| 1 skipped (612)`（同 `b934e92dd` 与 `52569228840`）。 |
| 4 | `测试（SQLite 默认方言，分片 2/3）` (`162747190207`) | 单元/接口测试 + 红灯台账 | 存量 | `10 failed \| 598 passed \| 3 skipped (611)`。 |
| 5 | `测试（SQLite 默认方言，分片 3/3）` (`162747190292`) | 单元/接口测试 + 红灯台账 | 存量 | `6 failed \| 603 passed \| 2 skipped (611)`。 |
| 6 | `覆盖率门禁（W1 ratchet · coverage-thresholds.json）` (`162747190927`) | 全量测试（含覆盖率插桩） | 存量 | `32 failed \| 1796 passed \| 6 skipped (1834)`、`41 failed \| 20959 passed`；阈值 PASS；`NEW_IN_CE56=[]`、`ONLY_IN_OURS_TESTS=[]`。 |
| 7 | `线上 ISR 抽查（CI 内自建预览，PR 门禁）` (`162747189975`) | `ISR 线上抽查` | 存量 | `sitemap 120s 内没有 /site/* 条目（当前条目数 18）`。 |
| 8 | `响应式布局验收（PR 档：390 + 1366）` (`162747190270`) | `执行响应式矩阵（PR 档）` | 存量 | `Route "/": Next.js encountered URL data in generateViewport()`。 |
| 9–16 | `浏览器 E2E 自动化测试（Playwright，分片 1/8 ~ 8/8）` | `执行 Playwright E2E 测试` | 基础设施（OOM） | 全 8 片 `[WebServer] FATAL ERROR: ... heap out of memory`。 |
| 17 | `E2E (desktop-chromium)` (`162746632641`) | `Run DIY Layout Playwright tests` | 存量 | `diy-layout.spec.ts:835`、`1316`（2 failed / 12 passed）。 |
| 18 | `E2E (mobile-narrow)` (`162746633203`) | `Run DIY Layout Playwright tests` | **存量 flaky（非本 PR 引入）** | `diy-layout.spec.ts:903`（`hideBtn` 超时 10s，1 failed / 6 passed）；无关 PR Run `52563108150` 同用例首轮亦失败。 |
| 19 | `CI 整体通过 (All Checks Passed)` (`162755437723`) | `评估检查结果` | 聚合门 | 汇总上述红项。 |

## 通过 / 跳过项（12 绿 + 1 跳过）

- 绿（12）：`覆盖层与扩展规范性检查`、`跨方言测试（PostgreSQL）`、`MCP HTTP 生产入口冒烟（真进程 + /health）`、`依赖审计`、`CodeQL`、`镜像构建与启动冒烟（api / web / migration）`、`依赖缓存预热（hosted 官方源）`、`变更面判定（docs-only 路径过滤）`、`Analyze (javascript-typescript)`、`Analyze (actions)`、`links-pr`、`label`
- 跳过（1）：`运行时线上检查（生产预览，非 PR 门禁）`
