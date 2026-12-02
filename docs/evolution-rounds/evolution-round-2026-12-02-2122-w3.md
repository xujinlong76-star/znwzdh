# 进化轮 2026-12-02 21:22 — W3 main/CI 核实

核实时间：2026-12-02 21:25 CST（13:25 UTC）
核实方式：只读 — `git ls-remote` + `gh api` / `gh run` / `gh pr`；未改任何代码、未碰 znwzdh-evolve / znwzdh-deploy，未占 :3000/:8787。

## 1. main 尖端 — 未变

- 尖端：`ca028e8e857f4232a1824cecd460af1c0237f313`（与 21:22 核实值一致）
- 提交时间：2026-12-02 11:22:46Z（19:22:46 CST）
- 提交信息：`test(api): make-drama 场景 dump flake 确定化 + CI 分诊归档（W332/W328/W329）`
- `git ls-remote` HEAD 与 refs/heads/main 均为该 hash；自 21:22 以来无新提交合入 main。

## 2. main CI — 红（最近一次 main CI，run 46872718800）

- Run：CI · 46872718800，push 触发于 ca028e8e8，2026-12-02 11:35:31Z 启动，结论 **failure**，16 个 job、18 个 check-run。
- 失败 job（3 个，另 1 个为汇总 job）：
  1. **前端门禁（Web typecheck / lint / build）— failure**：唯一失败步骤 `node scripts/check-bundle-budget.mjs`，注解：**实测 1455 KB > 预算 1452 KB（超 3 KB）**，提示“先优化再按真实产物重定基线”。其余步骤全绿（tsc --noEmit、eslint、build、check-no-raw-palette、check-pseudo-guards 等均过）。
  2. **浏览器 E2E 自动化测试（Playwright，分片 1/2）— cancelled**：运行 30m17s 后取消，步骤“执行 Playwright E2E 测试”被取消，未见失败断言（超时取消）。
  3. **浏览器 E2E 自动化测试（Playwright，分片 2/2）— cancelled**：同上，30m17s 后取消。
  4. **CI 整体通过 (All Checks Passed) — failure**：汇总 job，因上述失败而红。
- 通过的 job：测试（SQLite 分片 1/3、2/3、3/3）、跨方言测试（PostgreSQL）、覆盖率门禁、依赖审计、镜像构建与启动冒烟、MCP HTTP 生产入口冒烟、线上 ISR 抽查、响应式布局验收、覆盖层与扩展规范性检查；CodeQL（Analyze actions / javascript-typescript）success；运行时线上检查 skipped（非 PR 门禁）。
- 对比上一轮 main CI（run 46857337116，W326 提交）：同样 failure，且当时 DIY Layout E2E 也失败；本轮真正失败只剩 bundle 预算超 3 KB 一项，E2E 为取消而非断言失败。

## 3. 自 ca028e8e8 以来新增的 PR（以创建时间 > 11:22:46Z 计，共 3 个，全部 OPEN、无合入）

| 编号 | 标题 | 状态 | 分支 | 创建时间 |
|---|---|---|---|---|
| #295 | fix(ci): 修三项 main 基线失败——/vm 预算、搜索决胜键、palette 基线收紧 | OPEN | fix/ci-baseline-1202 → main | 2026-12-02 11:34:07Z |
| #296 | feat(sites): 扩站二轮 263 站——金融/游戏深挖与薄弱叶补强（popularity .7） | OPEN | feat/site-expand2-1202 → feat/site-expand-1202（非 main） | 2026-12-02 11:39:28Z |
| #297 | fix(categories): 分类准确性深审——547 处错归纠正（SEKO 计量泵定性纠正） | OPEN | fix/category-audit-1202 → main | 2026-12-02 12:10:08Z |

- #295 自身 CI：前端门禁 SUCCESS（其分支上 bundle 预算已过），但 E2E 两分片 cancelled、links-pr FAILURE、CI 整体通过 FAILURE。
- #296：基分支不是 main，暂无 check 记录返回。
- #297 自身 CI：红 — 前端门禁 FAILURE、覆盖率门禁 FAILURE、测试分片 3/3 FAILURE、links-pr FAILURE、E2E 两分片 cancelled、CI 整体通过 FAILURE。
- 无 PR 在此时段内合入 main（与尖端未变一致）；#294 及更早的 PR 均在 ca028e8e8 提交时间之前创建，不计入本轮新增。

## 结论

- main 尖端未变（仍为 ca028e8e8），无新合入。
- main CI 仍红，但收敛到 1 个真失败：bundle 预算超 3 KB（1455 vs 1452 KB）；E2E 两分片为 30 分钟超时取消，非断言失败。
- #295（修三项 main 基线失败）已开且其分支上前端门禁已绿，是本轮红 CI 的直接对应修复候选；#297 自身 CI 多项红，合入前需先修。
