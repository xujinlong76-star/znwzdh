# W271 · AC-3.2 / AC-3.3 既有红分诊（W268 证伪引出）

> 只读诊断 + 本文件；未改测试/源码、未 commit/push。命令在**仓库外独立 worktree** 跑，主工作区他人在途未碰。
> 结论先行：**定性=环境/负载型 flake（同 spec 内跨用例状态污染），不是产品真回归，也不是页面改版致断言过时**；当前 HEAD=7caae298 全 spec 连跑两次 25/25 全绿，无需改断言、无需出修复单。

## 1. 转红窗口二分（G620 绿 → W268 红 → 今绿）

G620 绿的可查锚点：`docs/arch/next-compression-defect-2026-11-28.md:723-725`（由 commit `379782c1` 2026-11-29 00:05 落盘）记录「首访信任簇 e2e 复签 64/64 全绿 E2E_FINAL_EXIT=0……AC-3.2/3.3 UI+源码双覆盖」。

二分取样（每点 `git worktree add --detach` → `pnpm install --frozen-lockfile` → `generate-web-mirror.mjs` → `e2e-local` 跑目标 spec）：

| SHA | 日期 | 命令 | exit | 统计行 |
|---|---|---|---|---|
| `4eced9b9` | 11-29 快照 | `node scripts/e2e-local.mjs e2e/first-visit-settings-and-empty.spec.ts -g 'AC-3' --reporter=line` | 0 | `4 passed (2.4m)` |
| `64e682eb` | 12-01 RSC 瘦身 | 同上 | 0 | `4 passed (1.8m)` |
| `a3f74ca5` | 12-01 首卡修复 | 同上 | 0 | `4 passed (1.2m)` |
| `7caae298`（当前 HEAD） | 今 | 同上 | 0 | `4 passed (1.2m)` |
| `7caae298`（当前 HEAD） | 今 | **全 spec** 第一次 | 0 | `25 passed (2.8m)` |
| `7caae298`（当前 HEAD） | 今 | **全 spec** 第二次（稳定性） | 0 | `25 passed (2.8m)` |
| `64e682eb` | 12-01 | **全 spec** | 0 | `19 passed (2.5m)`（彼时 AC-A1/A2 尚未加入，总例数少于今日） |

⇒ **二分结果：窗口内没有任何一个 sampled SHA 出现 4 红**。W268 的 `21 passed / 4 failed` 不是某个合入提交引入的确定性回归。

## 2. 失败用例原文（W268 报告，转录自任务书，未改动）
- `e2e/first-visit-settings-and-empty.spec.ts:265` AC-3.2「隐藏唯一分类 → 空态文案 + 按钮；点击后分类流恢复」，`expect(...).toBeVisible()` 失败，desktop-chrome + desktop-chromium 两 project。
- `e2e/first-visit-settings-and-empty.spec.ts:292` AC-3.3「切到无匹配工作区 → 另一文案 + 按钮；点击后切回全部、分类重现」，同上两 project。
- 两断言对应的实现锚点：`navigation-content.tsx` 空态块（`:2196` 一带，`!degradedCatalog && sortedCategories.length === 0`）与工作区 tablist。本轮实测两 project 下文案与按钮均可见、点击后真恢复（见上表 4 passed）。

## 3. 定性证据（含 git stash 法复核）
- W268 已做 stash 证伪：`CLEAN_AC33_EXIT=1`（纯基线同样红）→ 非 W268 引入。
- 本轮进一步用**时空二维对照**复核：
  1. **空间维**：同一时刻，目标过滤 `-g 'AC-3'` 单独跑 4/4 绿；全 spec 跑 25/25 绿（两次）→ 红不是「AC-3 本身坏」。
  2. **时间维**：4 个历史 SHA（含 W268 前后）在所有 sampled 组合下都绿 → 红不是「某个提交引入」。
  3. 剩下唯一变量是**运行时的共享 E2E 库/端口/并发状态**：G620 文档已明确该 spec 的 `seedNavigation(beforeAll)` 会往共享 E2E 库写单分类索引、跨 spec 污染；W268 当时本机还有 3005 常驻 server + 其它并行 E2E（同日 W268 自己也在跑 A1/A2），与今日「独立端口 3200/8900 + 无并行」形成差异。
- 判据：`e2e-local` 每轮自动重置独立库（`data/e2e/navhub-e2e-local.db`）并选空闲端口；两次全 spec 连跑都选中 3200/8900 且全绿，说明在隔离环境下稳定。

## 4. 处置
- **不需要改断言**（无页面改版证据：spec 与导航/workspace 源文件在 18ce61f3..HEAD 的 diff 均为空）。
- **不需要出产品修复单**（无确定性失败可复现，产品行为正常）。
- **不需要 skip 或 quarantine**（当前 HEAD 连跑两次全绿，不满足 flake 台账的稳定红门槛）。
- 建议（流程项，不属本次改动范围）：多人并行跑 E2E 时统一走 `e2e-local`（独立端口/库），避免有人在 3005/8787 常驻服务上叠跑同一 spec——这是 G620 已记录、W268 再次踩到的老坑。

## 5. 证据命令原文汇总
```
cd <worktree> && pnpm install --frozen-lockfile                 -> INSTALL_EXIT=0
node scripts/generate-web-mirror.mjs                            -> MIRROR_EXIT=0
node scripts/e2e-local.mjs e2e/first-visit-settings-and-empty.spec.ts -g 'AC-3' --reporter=line
node scripts/e2e-local.mjs e2e/first-visit-settings-and-empty.spec.ts --reporter=line
```
各次 exit code 与统计行见 §1 表。worktree `C:\Users\88\Desktop\web-w271-4eced`、`web-w271-64e68`、`web-w271-a3f74` 保留供核验（未删）。主工作区 HEAD=7caae298 全程只读；未改任何测试/源码、未 commit/push。
