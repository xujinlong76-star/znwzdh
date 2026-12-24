# W318 · 8b310179 CI 四类红分诊（本地复现）

> HEAD=8b310179（本地工作树 1253 项在途），三 commit：13e885fe 后端 brief-history、a6eeb73c 分类 hero、8b310179 时间线前端。
> 只改了测试文件 `apps/web-overlay/test/displayed-counts-truth.test.ts`（+镜像）；未改业务源码、未降阈值、未 commit/push。

## 0. 复现方法（prepush W308 物化）
`node w318-materialize.cjs`：`git worktree add --detach <tmp> 8b310179` + 链接 9 处 node_modules + `generate-web-mirror.mjs`（写入 2297 文件）。WT_HEAD=8b310179。

## 1. 四类红逐条归属

### ① 测试分片红（SQLite 1/3、2/3；3/3 绿）
命令：`pnpm test --shard=N/3` 在物化树，退出码与统计：
- shard1 EXIT=1：`Test Files 49 failed | 375 passed (424)` / `Tests 80 failed | 4581 passed | 311 skipped (4974)`
- shard2 EXIT=1：`Test Files 48 failed | 374 passed | 2 skipped (424)` / `Tests 66 failed | 5045 passed | 462 skipped (5575)`
- shard3 EXIT=1：`Test Files 42 failed | 381 passed | 1 skipped (424)` / `Tests 48 failed | 5076 passed | 290 skipped (5414)`

**关键判定：这些本地红绝大部分不是本批三 commit 引入，也不是 CI 四红的可靠复现。** 证据：
- 本批 3 个新测试文件在物化树**全绿**：`node vitest run apps/api/test/brief-history-api.test.ts apps/web/test/category-hero.test.ts apps/web/test/brief-timeline.test.ts` → `Test Files 3 passed (3) / Tests 25 passed (25)`，EXIT=0。
- 失败面是 MCP tool-contract / submissions / plugins / seed 等与本批无关的存量测试，典型断言 `expected 500 to be 201`——同一文件 `url-protocol-whitelist.test.ts` 在主工作区同 HEAD 跑 **8 passed**，物化树红 2 条 ⇒ **物化环境缺 CI 的夹具/env**，本地分片红不能直接对应 CI 红。
- **例外（真·本域红，已修）**：`apps/web/test/displayed-counts-truth.test.ts` 在 HEAD 上确实红——W292 把 `page.tsx` 取数源改成 `sumCategoryCounts(rawCounts)` 与 `descendantSiteCounts(categories ?? [], rawCounts)`，而我的守卫还钉旧字面 `rawCounts.reduce` / `descendantSiteCounts(categories, rawCounts)`（在我的工作树 HEAD 上直接复现：`1 failed | 3 passed`）。归属＝**旧测试钉旧实现（我域内直修）**。
  - 修法（去字面量、钉语义）：`:82` 改 `/const totalCollected = \w+\(rawCounts\)/`（接受任何聚合 helper），`:108` 改 `/descendantSiteCounts\(categories \?\? \[\], rawCounts\)/`（含 W292 空值兜底）。
  - 修后：`Test Files 1 passed (1) / Tests 4 passed (4)` EXIT=0（mirror 同步后）。
  - 变异自检：把两处正则改成 WRONG helper 名（overlay+mirror 两侧同改）→ `RED_EXIT=1`，`Tests 1 failed | 3 passed`；两侧 sha 逐字节还原 IDENTICAL=true。

### ② 前端门禁红（typecheck/lint/build）
物化树实跑：`node scripts/check-frontend-typecheck.mjs` → EXIT=0（`✅ 前端 tsc 通过：错误 0 个`）；`node scripts/typecheck.mjs` → EXIT=0（5 包 19.9s）；`pnpm run lint:backend` → EXIT=0。
**判定：本地无法复现前端门禁红**——CI 的 Web build 红可能是 CI 环境（vendor-web 产物/缓存）或本次尚未推全的分叉态所致。不属测试域，报总管：若 CI 仍红需拿 GitHub 匿名限流外的 job log 定位，本地三个前端门禁均绿。

### ③ 覆盖率门禁红（W1 ratchet）
物化树 `node scripts/check-coverage.mjs --thresholds coverage-thresholds.json --max-age 60` → EXIT=2（`找不到覆盖率产物`，因为没跑 `--coverage`）。本批新增测试文件 3 个（brief-history-api / category-hero / brief-timeline），它们已有行为级断言（25 passed），不存在「新文件无测试」的覆盖率缺口。**判定需要 CI 的 coverage-summary.json 才能定**——本地无法取得（跑全量插桩约 27 分钟且物化环境红会干扰）。处置建议（不自行改）：若 CI 确认某新源文件覆盖率不足，补对应行为级单测，**不动 coverage-thresholds.json**。

### ④ E2E desktop-chromium + mobile-narrow 红
W244 已定案：12-01 用户拍板等并行团队 `fix/diy-e2e-1130` PR 合入后再收，属**已知残余**。本次三 commit（brief-history / hero / brief-timeline）没有改 `e2e/diy-layout.spec.ts` 或 DIY 组件（git show --stat 三 commit 无此类文件）。**判定：无新增破坏证据，归为已知残余**，与总管 12-01 定案一致；不重复跑 E2E（且匿名 API 限流拿不到本轮 CI annotations 用例名）。

## 2. 本次唯一实际改动
- `apps/web-overlay/test/displayed-counts-truth.test.ts`：2 处断言去字面量化（:82 / :108），适配 W292 取数源；镜像已同步（generate-web-mirror EXIT=0）。
- 变异证明：改坏正则 → `RED_EXIT=1` / `Tests 1 failed | 3 passed`；两侧 sha `f4e4bcdd…` 前后 IDENTICAL=true。
- 未动业务源码、未降阈值、未 skip、未提交。

## 3. 结论与上报
- ①测试分片：本批新测试全绿；唯一真红是我的守卫钉旧实现，已修并变异证明。其余本地红是物化环境缺夹具（同文件主工作区绿），不是 CI 四红可靠复现——**建议总管以 CI junit annotations 为准，不要用这批本地红派单**。
- ②前端门禁：本地三门禁全绿，CI 红原因本地不可复现，需 job log。
- ③覆盖率：需 CI coverage-summary 定具体文件，补测试不降阈值。
- ④E2E：归 12-01 已知残余（fix/diy-e2e-1130 PR 未合），非新增。
