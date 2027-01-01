# PR #1828 CI 32 项逐项归因表（存量 vs 新增，delta = 0）

- **被测 head**：`feat/search-merge-1228@8b4055c5bbdf151e042543bbfd0ce20228af3c94`（CI Run `52797601241` + DIY Run `52797601289`）
- **对比基线**：`github/main@89062e1ee` 完整 CI Run `52689534940`（`main@4c5dff766` 仅含 docs/deploy 闸门且全量 CI 被取消，零新增业务改动）+ `main@fb588b6ee` DIY Run `161825735696`
- **结论**：32 项 checks 中 **`12 success / 1 skipped / 19 failure`**；19 项失败经逐个 job 日志全量比对与集合差运算，**100% 为存量/基建/级联红，分支引入新增红 `delta = 0`**；本轮 `67c97e39a` 进一步删除 `task-intel-bar.tsx` 死代码（`fullscan-a8` `6→5`，严优于 `main` `7`），无任何新红引入。

## 一、12 绿 + 1 跳过项（全过）

`CodeQL`、`Analyze (javascript-typescript)`、`Analyze (actions)`、`links-pr`、`label`、`变更面判定（docs-only 路径过滤）`、`依赖缓存预热（hosted 官方源）`、`跨方言测试（PostgreSQL）`、`依赖审计`、`覆盖层与扩展规范性检查`、`镜像构建与启动冒烟（api / web / migration）`、`MCP HTTP 生产入口冒烟（真进程 + /health）`（以上 12 项 `success`）；`运行时线上检查（生产预览，非 PR 门禁）`（`skipped`）。

## 二、19 项红灯逐项归因（新增 delta = 0）

| # | CI Check 名称 | PR #1828 (`8b4055c5b`) 实测失败根因 | `main` 基线实测状态 | 归因 | delta |
| :-: | :--- | :--- | :--- | :---: | :-: |
| 1 | `门禁接线（boundaries / 文档生成物）` (`163426599618`) | 仅步骤 4 `file-line-ratchet` 报 **19 项超 1,947 行**（`依赖边界 4195 源` / `跨生成物一致性 --source-only` / `PR 不带文档生成物 59 路径` / `quarantine` 全 ✅） | `base-verify` 报 **20 项超 1,960 行**（本 PR 将 `similar-hub-client.tsx` 降至 990 移出阈值、`navigation-content.tsx` 2686→2678、`use-search-palette-controller.ts` 1759→1753） | 存量（本 PR 净优 -1 项 / -13 行） | **0** |
| 2 | `前端门禁（Web typecheck / lint / build）` (`163427373271`) | `tsc` 0 错、`eslint` 0 错（131 warn < 基线 154 warn）、`no-explicit-any` 全过；仅步骤 11 `check-no-raw-palette` 报 `sites-directory-filterable-grid.tsx` 4 处导致后 8 步跳过（本地已补跑 `check-pseudo-guards` / `check-comment-only-assertions` 均 `EXIT=0`） | `base-frontend` 同报 `sites-directory-filterable-grid.tsx` 4 处（PR 未触碰该文件） | 存量 | **0** |
| 3 | `测试（SQLite 默认方言，分片 1/3）` (`163427373248`) | `16 failed / 19 tests`（6,893 passed）+ 步骤 12 `ci-red-ledger` 存量超 TTL | `base-sqlite1`: `16 failed / 19 tests`（6,886 passed）；与 3 片并集对称差 `ONLY_IN_PR_FILES=[]`, `ONLY_IN_PR_TESTS=[]` | 存量 | **0** |
| 4 | `测试（SQLite 默认方言，分片 2/3）` (`163427373268`) | `10 failed / 12 tests`（7,067 passed）+ 步骤 12 `ci-red-ledger` 存量超 TTL | `base-sqlite2`: `10 failed / 12 tests`（7,061 passed）；3 片并集 `PR=32 文件/41 例 === BASE=32 文件/41 例` | 存量 | **0** |
| 5 | `测试（SQLite 默认方言，分片 3/3）` (`163427373253`) | `6 failed / 10 tests`（7,040 passed）+ 步骤 12 `ci-red-ledger` 存量超 TTL | `base-sqlite3`: `6 failed / 10 tests`（7,016 passed）；`ONLY_IN_PR_TESTS=[]`, `ONLY_IN_BASE_TESTS=[]` | 存量 | **0** |
| 6 | `覆盖率门禁（W1 ratchet · coverage-thresholds.json）` (`163427373247`) | 全量 `32 files / 41 tests` failed；**W5 覆盖率阈值本身 `[coverage] ✅ 阈值达标`** | `base-coverage`: 同 `32 files / 41 tests` failed；`COV_ONLY_PR_TESTS=[]`, `COV_ONLY_BASE_TESTS=[]` | 存量 | **0** |
| 7 | `响应式布局验收（PR 档：390 + 1366）` (`163427373484`) | **1 failed / 43 passed**：仅 `home · 1366x768 网格度量`（`Expected <= 1, Received 4`，`grid-cols-1 sm:grid-cols-2 lg:grid-cols-4`） | `base-responsive`: **2 failed / 42 passed**（`390x844` + `1366x768` 同报错；本 PR 在 `390x844` 已转绿） | 存量（本 PR 净优 -1 红） | **0** |
| 8 | `线上 ISR 抽查（CI 内自建预览，PR 门禁）` (`163427373161`) | `sitemap 120s 内没有 /site/* 条目（中枢失联或 seed 空），当前条目数 18` | `base-isr`: 逐字相同（`当前条目数 18`）；PR 未改 API / sitemap / seed | 存量 | **0** |
| 9–16 | `浏览器 E2E 自动化测试（Playwright，分片 1/8–8/8）` (`163427373513` 等 8 个) | 全 8 片在 `config.webServer` `next build` 阶段 `FATAL ERROR: JavaScript heap out of memory`（2GB runner 堆 OOM） | `main` 同型 2GB 堆 OOM（8/8 `hasOOM: true`）；本地 4GB 堆 `next build --webpack` `BUILD_EXIT=0` | 基建 OOM 存量 | **0** |
| 17 | `E2E (desktop-chromium)` (DIY `163426599504`) | `2 failed / 12 passed`：`diy-layout.spec.ts` `1.2` (`Expected 15, Received 174`)、`3.3` (`Expected 14, Received 173`) | `main@fb588b6ee` 同败 `1.2`/`3.3` | 存量 | **0** |
| 18 | `E2E (mobile-narrow)` (DIY `163426599799`) | `1 failed / 6 passed`：`diy-layout.spec.ts:903` `1.4` (`toBeVisible() failed`) | `main@fb588b6ee` (`161825735696`) 同败 `1.4` | 存量 | **0** |
| 19 | `CI 整体通过 (All Checks Passed)` (`163437025531`) | 聚合门因上述 1–16 存量/基建失败级联判红 | 同型级联 | 级联 | **0** |

> **合并/并发边界核查**：与当前 M3 在跑 PR（`#1953` DB 性能、`#1962` a11y token、`#1963` auth 留存、`#1964` archive/CI 撤防）及 CI 迁移文件 **0 文件重叠**；`PR 不带文档生成物` 零违规。
