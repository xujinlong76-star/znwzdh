# 进化轮 2026-12-02 19:22 · W3：main/CI 快照 + #287 进展

> 结论先行
> - **main 尖端未变：`74ec98d6c`**（2026-12-02 17:43:28 +0800，dsh-agent，`feat(core): GET /api/brief/history 响应契约登记（W326）`）。18:22 轮之后 **零新提交**。
> - **CI 仍红**：最新 main CI run 46857337116 唯一实质红项仍是 bundle——`/vm/[mode]` **1455 KB > 1452 KB（超 3 KB）**，与上轮完全相同；其余分片全绿（两 Playwright 分片 cancelled 未跑）。
> - **独立 DIY E2E 仍红**：run 46857337305，desktop 3 failed / 11 passed，mobile 1 failed / 6 passed，4 个失败用例与上轮相同，未修复。
> - **#287 未覆盖 bundle 修复（未验证）**：分支 `fix/vm-budget-1202` 只有 1 个提交（77a09a45f，2026-12-01 22:37），改动方向确实是把 /vm 首屏重组件改动态加载，但它自己的 CI 里 bundle 门禁**被跳过、从未跑过**（前端门禁在 raw palette 棘轮处提前判红，后续 build/budget 全 skip），所以 bundle 是否降到 1452 KB 以下**无数据、无结论**。**本轮仍需做 bundle（#287 不能算已覆盖）。**

## 1. main 尖端

- `git fetch` 后 `origin/main` = `74ec98d6cb931265bdb444b07722c2e56b6ea30b`
- 提交：`feat(core): GET /api/brief/history 响应契约登记（W326）`，作者 dsh-agent，时间 2026-12-02 17:43:28 +0800
- `git log 74ec98d6c..origin/main` 为空——18:22 轮（尖端 74ec98d6c）之后 main 无新提交。
- 备注：本次 fetch 后，执行风险检查拦住了在克隆内继续跑 git 命令；后续核查全部改用只读 `gh api` / `gh run view`（未进任何克隆目录，未碰 `~/workspace/znwzdh-evolve`）。

## 2. 最新 CI run 状态（main，尖端 74ec98d6c）

### CI run 46857337116（2026-12-02 10:03:57Z 触发，30m25s，failure）

| 分片 | 结论 |
|---|---|
| 前端门禁（Web typecheck / lint / build） | ❌ failure |
| CI 整体通过 (All Checks Passed) | ❌ failure（前端门禁红的连带结果） |
| 依赖审计 | ✅ success |
| 测试 SQLite 分片 1/3、2/3、3/3 | ✅ success |
| 跨方言测试（PostgreSQL） | ✅ success |
| 覆盖率门禁（W1 ratchet） | ✅ success |
| 镜像构建与启动冒烟 | ✅ success |
| MCP HTTP 生产入口冒烟 | ✅ success |
| 线上 ISR 抽查 | ✅ success |
| 响应式布局验收（390 + 1366） | ✅ success |
| 覆盖层与扩展规范性检查 | ✅ success |
| 浏览器 E2E（Playwright，分片 1/2、2/2） | ⚪ cancelled（未执行；job 摘要未明示取消触发原因） |
| 运行时线上检查 | skipped（非 PR 门禁） |

**残留红项清单（实质只有 1 项）：bundle 超标。**

前端门禁 job（143377202695）日志实测：

```
[bundle] 1 条路由超出预算：
  - /vm/[mode]: 1455 KB > 1452 KB
[bundle] 构建目录：apps/web/.next（打包器 turbopack，未压缩字节）
  ✗  1455 KB  /vm/[mode]  (预算 1452 KB)
  ✓  1448 KB  /  (预算 1452 KB)
##[error]实测 1455 KB > 预算 1452 KB（超 3 KB）。先优化再按真实产物重定基线：node scripts/check-bundle-budget.mjs --report
##[error]Process completed with exit code 1.
```

- lint：10 warnings、0 errors（非失败原因）；`next build` 产物正常生成，bundle 检查才跑到。
- 日志另有 7 处 `Ecmascript file had an error`（涉及 `apps/web/src/app/api/website-metadata/route.ts` 等），出现在 build 输出中，未导致 build 失败——记为观察项，非本次红因。

### 独立 DIY E2E run 46857337305（同一次 push，6m31s，failure）

| job | 结论 |
|---|---|
| E2E (desktop-chromium) | ❌ failure：**3 failed / 11 passed** |
| E2E (mobile-narrow) | ❌ failure：**1 failed / 6 passed** |

4 个失败用例（均重试 2 次后仍失败，与上轮相同）：

1. **1.2 跨分类拖拽精准落位**（desktop，`e2e/diy-layout.spec.ts:243`）：拖拽后被拖站点仍在源分类（`expect(srcAfter).not.toContain(draggedSiteId)` 失败，spec:266），目标索引断言亦失败（spec:268）。
2. **2.3 双层拖拽事件隔离**（desktop，`e2e/diy-layout.spec.ts:433`）：前置 `arrangeFirstTwoSideBySide` 即失败（`toBeLessThanOrEqual`，spec:132）；拖卡片后区块 Y 坐标漂移 ≥4px（`expect(Math.abs(blockAAfterCardDrag.y - blockABefore.y)).toBeLessThan(4)`，spec:459）。
3. **3.3 画布框选、批量拖拽叠层徽章与单次原子撤销**（desktop，`e2e/diy-layout.spec.ts:685`）：同样前置 `arrangeFirstTwoSideBySide` 失败（spec:132）；后续 `expect(page.getByTestId('marquee-box')).toBeVisible()` 失败（spec:710，元素未找到）。
4. **1.4 悬停胶囊隐藏卡片至回收站并支持原位还原**（mobile，`e2e/diy-layout.spec.ts:294`）：`diy-btn-trash` 按钮带 `hidden md:inline-flex`，移动窄视口下不可见，`locator.click` 10s 超时（3 次尝试均同因）。——这是移动端可见性问题（按钮 md+ 才显示），测试与产品实现至少有一方需改。

## 3. #287（fix/vm-budget-1202）进展

- 状态：OPEN，`mergeable: MERGEABLE`，`mergeStateStatus: BLOCKED`（检查未过），非 draft。
- 最新提交（仅 1 个）：`77a09a45f`，2026-12-01T22:37:05Z，`fix(web): /vm/[mode] 首屏预算优化——错误界面/workbench 网格/分享编码/页脚改按需加载`。
- 最后更新：2026-12-01T22:39:21Z；自上轮以来无新提交。
- 基底：`7caae2987df5cf843456f145f93c9460af107d12`，与当前 main 尖端比较 `ahead_by: 22`——即 #287 基底落后当前 main 22 个提交，合入前需 rebase。
- 改动文件（9 个）：`apps/web-overlay/src/app/vm/error.tsx`、`apps/web-overlay/src/components/home-diy-backup-dialog.tsx`、`apps/web-overlay/src/components/navigation-content.tsx`、`apps/web-overlay/src/components/search-palette.tsx`、`apps/web-overlay/src/lib/modular/use-home-diy.ts`、`apps/web-overlay/test/diy-share-link.test.ts`、`apps/web-overlay/test/diy-share-shortlink.test.ts`、`apps/web/src/components/navigation-content.tsx`（注：API 返回 8 条，PR 实际文件数以此为准）。
- 改动方向与 bundle 相关：diff 中确认 `next/dynamic` 懒加载 `RouteError`、`BentoStaticGrid`、`BentoSearchBlock`、`BentoDockBlock`、`BentoHotlistBlock`、`Footer`，以及 `encodeVersionedShareLink` 改动态 `import()`。方向正确，**但效果未被验证**。

### #287 自己的 CI（run 46762022678，2026-12-01 22:39:26Z，failure）

| 检查 | 结论 | 说明 |
|---|---|---|
| 前端门禁 | ❌ failure | 根因是 **raw palette 棘轮**（`apps/web-overlay/src/app/favorites/page.tsx` 70 → 74，+4），与 bundle 无关；因此 `web-build` 与 `web-budget` **被跳过**，bundle 数字从未测出 |
| 覆盖率门禁 | ❌ failure | 1 个失败测试：`apps/api/test/scenes-make-drama.test.ts`「三轮全场景 dump」（1 failed / 15840 passed），与 #287 改动无关（疑似既有 drama 分发数据问题） |
| DIY E2E（desktop / mobile） | ❌ failure | 两 job 均失败 |
| links-pr | ❌ failure | |
| 其余（测试分片、跨方言、镜像冒烟、MCP 冒烟、ISR、响应式、依赖审计、CodeQL） | ✅ success | |
| 浏览器 E2E 两分片 | cancelled | |

**覆盖判断：#287 未覆盖 bundle 修复。** 它只做到了“把 /vm 相关重组件改动态加载”这一步；还差：(a) bundle 门禁实测通过的证据（1455 → ≤1452 的数字）；(b) 修复 raw palette 回增（favorites/page.tsx +4，第 7 次复发）以便 build/budget 门禁能跑到；(c) rebase 到当前 main（落后 22 提交）；(d) 覆盖率那 1 个 drama 失败测试与 links-pr、DIY E2E 红项的处置。

## 4. main 上 18:22 轮之后的新提交摘要

**无。** 尖端仍是 74ec98d6c，与 18:22 轮一致；18:22 轮之后 main 没有任何新提交，本轮候选基线不变。

## 给本轮的建议

- bundle 仍是唯一待修的 main CI 红项（1455 KB，超 3 KB），#287 未验证通过，**本轮不重复做 bundle 的判断不成立——仍需做**（或先修 #287 的 palette 阻塞、让它的 bundle 门禁跑出数字，再决定）。
- DIY E2E 4 个拖拽用例仍全红且与上轮相同，是本轮另一候选；其中 1.4 是移动端按钮不可见问题，1.2/2.3/3.3 涉及拖拽落位与布局隔离，2.3 与 3.3 共享 `arrangeFirstTwoSideBySide` 前置失败。
- 注意：main CI 的两 Playwright 分片 cancelled，本尖端无主 E2E  verdict；只有独立 DIY E2E 工作流给出 E2E 信号。

---
*核查时间：2026-12-02 19:22–19:30 CST；来源：`git fetch`（origin/main）+ 只读 `gh api` / `gh run view --log-failed`（run 46857337116 / 46857337305 / 46762022678，job 日志原文）。*
