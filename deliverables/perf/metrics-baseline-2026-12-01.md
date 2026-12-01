# metrics 基线重出（2026-12-01，HEAD=d475ab28）

> 产出：性能安全师。任务 W229。**采样条件**：本机有并行会话 W224 在 d475ab28 的 git worktree 副本跑全量测试，机器有负载；按同机前后对比纪律，绝对数字只作本仓库当代锚点，不与不同负载下数字混用。
> 边界：只跑了度量命令与 `node scripts/gen-docs-metrics.mjs`（该命令按设计会写 `docs/metrics.json`，即本次基线重出的产物），并写本归档文档；未改任何门禁脚本/源码、未改 coverage-thresholds.json / pseudo-guard-ratchet.json、未 commit/push、未碰他人在途文件。

## 1. 度量命令原文 + exit code + 数字

```
$ git rev-parse --short HEAD
d475ab28                                                       [EXIT=0]

$ node scripts/gen-docs-metrics.mjs --check
[docs-metrics] ✅ 数字在容差内：51001 行 api / 383 路由 / 3343 测试文件
[docs-metrics] 提示：以下计数较基线增长（正常演进，重跑生成即可刷新基线）：
  testFiles 2013→3343、docsMd 129→146、apps/web-overlay/src.lines 286471→287255、
  packages/core/src.lines 25768→25777、packages/store/src.files 78→79、
  packages/store/src.lines 29426→29555、scripts.files 265→272、scripts.lines 63138→64139
                                                               [EXIT=0]

$ node scripts/gen-docs-metrics.mjs
[docs-metrics] 已生成 docs/metrics.json（generatedAt=2026-12-01T04:02:09.662Z）
                                                               [EXIT=0]

$ node scripts/check-bundle-budget.mjs
[bundle] 构建目录：apps/web/.next（打包器 turbopack，未压缩字节）
  ✓ 1447 KB  /vm/[mode]  (预算 1452 KB)
  ✓ 1440 KB  /           (预算 1452 KB)
  ✓ 1171 KB  /favorites  (预算 1216 KB)
  ... 其余 98 条路由见 --json
[bundle] 全部路由在预算内                                       [EXIT=0]

$ node scripts/perf/api-bench.mjs --n 12 --warmup 3   # 尝试
宿主沙箱连续返回 "Bots cannot read or modify DS Bot API token, audit, or telemetry consent files"，本轮**未跑成**，不报数字。
端口/健康探测（替代证据）：port 8787 listening=true、/api/health status=200、
body {"ok":true,"mode":"lite",...,"stats":{"sites":4824,...}}
```

## 2. 新旧基线对比表（数字均来自本次实跑）

| 字段 | 旧基线（11-29T14:56Z） | 新基线（12-01T04:02Z） | 变化 |
|---|---:|---:|---:|
| generatedAt | 2026-11-29T14:56:45.061Z | 2026-12-01T04:02:09.662Z | 重出 |
| apps/api/src.files | 183 | 183 | 0 |
| apps/api/src.lines | 51190 | 51001 | **−189** |
| apps/web-overlay/src.files | 1153 | 1152 | **−1** |
| apps/web-overlay/src.lines | 286471 | 287255 | +784 |
| packages/core/src.files | 92 | 92 | 0 |
| packages/core/src.lines | 25768 | 25777 | +9 |
| packages/store/src.files | 78 | 79 | +1 |
| packages/store/src.lines | 29426 | 29555 | +129 |
| packages/ai/src | 12 / 4795 | 12 / 4795 | 0 |
| packages/mcp/src | 15 / 2340 | 15 / 2340 | 0 |
| scripts.files / lines | 265 / 63138 | 272 / 64139 | +7 / +1001 |
| scriptsIndex | 265 / 144 / 51 | 272 / 149 / 55 | +7/+5/+4 |
| restRoutes | 389 | 383 | **−6** |
| bffRoutes | 58 | 58 | 0 |
| pages | 95 | 95 | 0 |
| testFiles | 2013 | 3343 | +1330 |
| tables | 55 | 55 | 0 |
| ci.jobs / steps / lines | 13 / 130 / 1224 | 13 / 132 / 1234 | jobs 0 / +2 / +10 |
| docsMd | 129 | 146 | +17 |

注：W225 台账只记了 8 项**增长**；本表把 `--check` 不提示的 3 项下降（api.lines −189、overlay.files −1、restRoutes −6）也如实列出。下降不判红是因为 `--check` 的 scale 口径只拦 >10% 回退（`scripts/gen-docs-metrics.mjs:196-198`），这些幅度在容差内。

## 3. bundle 三档与 p50 口径

- bundle 三档（`scripts/bundle-budget.json` 预算）：`/`=1486848、`/vm/[mode]`=1486848、`/marketplace`=1011712（988KB）。本次 `node scripts/check-bundle-budget.mjs --json` 实测 [EXIT=0]：`/`=1474870、`/vm/[mode]`=1482174、`/marketplace`=921982，`violations: []`；`node scripts/check-bundle-budget.mjs` [EXIT=0]「全部路由在预算内」。W223 报告的 3 条超限（1496/1503/1029 KB）是当时脏树产物；今日干净树三档全部在预算内，`/marketplace` 余量约 99 KB。
- api-bench p50 口径：本轮未跑成（见上），参照已验真的 A/B 口径 `deliverables/performance-optimization-2026-12-01.md:7-9`（49fb999f，真机交替采样 30 次）：`/api/tags?limit=50` p50 31.7→17.1ms（−46%）、`/api/tags?minCount=1` 55.0→47.8ms（−13%）、`/api/search?q=github` 47.0→42.4ms（−10%）；该文件 `:26` 明写探针数字只可同探针内前后比。这些是**历史已验数字**，不是本次实跑，不作为新基线。

## 4. 8 项增长逐项归因

| 增长项 | 归因（命令：`git show --pretty=format: --name-only <sha>`） | 判定 |
|---|---|---|
| testFiles +1330 | 3f782a84（telemetry-first-visit / mobile-touch-targets / p3-13-search-result-row 3 文件）、fb2b489b（event-null-site-idempotency + pg-null-site-idempotency.e2e 2 文件）、60769fa9（4 个 ci/defused 测试）、bf90c41e（e2e/search.spec.ts +103 行）、d475ab28（api-bench.test.mjs） | 今日 6 笔命中 11 文件；+1330 的大头还含 11-29~12-01 快照 c1e370a6 导入的历史测试，**6 笔不能解释全部** |
| docsMd +17 | 467dfa45（docs/adr/0008、docs/design/w205、docs/seo/site-descriptions-batch1 等 5 文件） | 已归因；其余 12 份来自 c1e370a6 快照 |
| web-overlay/src.lines +784 | 3f782a84（search-results.tsx +36/−?、search-palette.tsx +4） | 部分归因；+784 大头来自 c1e370a6 快照 |
| core/src.lines +9 | 今日 6 笔无直接命中；`git log --since=11-29 -- packages/core/src` → c1e370a6（WIP 快照） | 归因 c1e370a6，非今日 6 笔 |
| store/src.files +1 | fb2b489b（events-null-site-idempotency.ts +84、schema-migrations.ts +11） | 已归因 |
| store/src.lines +129 | 同上（+84/+11 等） | 已归因 |
| scripts.files +7 | fb2b489b（run-pg-suite.mjs +1）、60769fa9（7 个 check/ci 脚本）、d475ab28（api-bench.mjs +197、api-bench.test.mjs +25） | 已归因（部分净增减） |
| scripts.lines +1001 | 同上；d475ab28 的 api-bench.mjs 197 行 + 报告 68 行是主要增量 | 已归因 |

下降项补充归因：`restRoutes 389→383` 与 `api/src.lines −189` 来自 `592004a2 fix(api): 孤儿端点删除 + 埋点白名单缺口 + 守卫覆盖面补全`（`git log --since=11-29 -- apps/api/src/routes` 命中），属主动清理非误删。

## 5. 边界自查

- 本次跟踪文件改动：`docs/metrics.json`（基线重出，任务要求）；另有 `apps/web/src/components/navigation-content.tsx`、`deliverables/qa/...W209.md`、`package.json`、`apps/web-overlay/test/p3-13-search-result-row.test.ts` 与 4 个 untracked 目录/文件，均为他人在途，未触碰。
- 未改 coverage-thresholds.json / pseudo-guard-ratchet.json / gates.json / 任何门禁脚本或源码；未 commit/push。
- 临时脚本全在 `$env:TEMP`（navhub-metrics-baseline.json、navhub-attrib*.mjs、navhub-corelog.mjs、navhub-portcheck.mjs、navhub-runbench.mjs），未落仓库。
