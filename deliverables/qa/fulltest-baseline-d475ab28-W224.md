# 纯 HEAD 全量测试放行基线（W224）

## 取证时点与环境
- 开跑取证（主工作区）：`2026-12-01T11:42:26+08:00`，`git rev-parse HEAD` = `d475ab286e51f5a0af58be31f657b0731c092ebb`，`github/main` = 同值。
- 收尾取证：`2026-12-01T13:09:38+08:00`。
- Worktree（仓库外独立副本，未删，总管核验后清）：`C:\Users\88\Desktop\web-w224-fulltest-baseline`
  - 创建：`git worktree add --detach C:\Users\88\Desktop\web-w224-fulltest-baseline d475ab28` → `WT_ADD_EXIT=0`
  - `WT_HEAD=d475ab286e51f5a0af58be31f657b0731c092ebb`，`WT_STATUS_COUNT=0`（干净检出）
  - `pnpm install --frozen-lockfile` → `INSTALL_EXIT=0`（11:43:00 → 11:44:30）
  - 全量跑时 `WT_HEAD_AT_RUN=d475ab28...ebb`，收尾 `git rev-parse HEAD` 仍 `d475ab28...ebb`，status 0。
- 主工作区全程未碰（他人在途导航断点/package.json/ui-sim 等一律未 stash/checkout/修改）。

## 关键前置发现：干净 worktree 必须先 mirror:web
第一次全量跑（`pnpm test` → EXIT=1，`Test Files 11 failed | 557 passed | 3 skipped (571)` / `Tests 14 failed | 6189 passed | 39 skipped (6242)`，Duration 1547.65s）的 14 条失败**全部来自同一根因**：`apps/web/src` 是 overlay 生成的镜像，在新检出里没有完整入库——`exam-calendar.ts` / `favorites-triage.ts` / `videos.json` / `me/data/page.tsx` / `ci-gate.test.ts` / `field-names.test.ts` 等只存在于 `apps/web-overlay/src|test`，`apps/web` 侧缺失（git ls-files 证实只有 overlay 版被跟踪）。主工作区之所以一直绿，是因为日常已跑过 `pnpm mirror:web`。
修复前置（不改源码、仅生成镜像）：`node scripts/generate-web-mirror.mjs` → `MIRROR_EXIT=0`，`写入 2283 个文件，跳过 18 个未变更文件`。之后 14 个失败文件复跑验证：
```
npx vitest run <11 个失败文件> --reporter=dot --no-color
RERUN_EXIT=0
Test Files  11 passed (11)
Tests  312 passed (312)
Duration  112.25s
```
⇒ 定性：第一次 14 红 = **worktree 前置缺失（未生成镜像）**，非代码回归、非 flake。

## 放行基线（最终一次干净全量，镜像已生成）
命令原文：
```
cd C:\Users\88\Desktop\web-w224-fulltest-baseline
pnpm test > %TEMP%\w224-fulltest3.log 2>&1
FINAL_EXIT=0
FINAL_START=2026-12-01T12:46:32+08:00
FINAL_END=2026-12-01T13:09:38+08:00
```
统计行原文（vitest 内 Start at 为 12:46:44）：
```
Test Files  1254 passed | 3 skipped (1257)
Tests  15720 passed | 39 skipped | 4 todo (15763)
Start at  12:46:44
Duration  1372.56s (tests 56%, import 41%, transform 2%, worker 1%)
```
失败数：**0**（无 Failed Tests 块、无 FAIL 行）。

## 中间一次全量（镜像已生成）的两条 flake，及验证
第二次全量（12:13:44 → 12:42:20）：`Test Files 2 failed | 1252 passed | 3 skipped (1257)` / `Tests 2 failed | 15718 passed | 39 skipped | 4 todo (15763)`，Duration 1711.03s，EXIT=1。两条失败：
1. `scripts/check-web-overlay-staged.test.ts > overlay 新增文件即使 HEAD 没有 web 镜像，也必须判缺失` — `Test timed out in 30000ms`（:68）。隔离复跑：`npx vitest run scripts/check-web-overlay-staged.test.ts` → `ISO1_EXIT=0`，`Tests 9 passed (9)` ⇒ **flake（全量负载下 30s 超时）**。
2. `apps/web/test/client-hardcoded-credentials.test.ts > 0 处硬编码口令` — `Test timed out in 30000ms`。首次隔离复跑 `ISO2_EXIT=1`（仍 30s 超时），但当提高 `--testTimeout=180000` 时该用例 **1465ms 通过**（`ISO2_LONG_EXIT=0`，3 passed）；随后**用默认 30s 再跑一次** `ISO2_AGAIN_EXIT=0`，`Tests 3 passed (3)`，用例 2212ms ⇒ **冷启动/缓存抖动 flake，非真回归**（断言本身是 0 处硬编码口令，提高超时后绿，证明无凭证问题）。
两次 flake 均未改判据、未 skip；第三次全量自然归零。

## 与旧数对比
- W200（HEAD+d475 混合在途树）：17 failed / 15715 passed / 15771 总，994s，EXIT=1。
- 本基线（纯 d475ab28 + mirror:web）：0 failed / 15720 passed / 15763 总，1372.56s，EXIT=0。passed +5、总数 -8（在途新增测试退出收集面），失败 17→0（门禁口径与契约基线已由 W219/W220 同步）。

## 结论
纯 HEAD=d475ab28 的干净检出，在 `pnpm install --frozen-lockfile` + `pnpm mirror:web` 前置后，全量 `pnpm test` **EXIT=0，Test Files 1254 passed (1257) / Tests 15720 passed (15763)**，可作为放行基线。注意：干净 worktree 必须先生成 overlay→web 镜像，否则 14 条"找不到模块/文件"的红与代码质量无关。

全程未改源码/断言、未 skip、未 commit/push、未动主工作区；worktree 保留于 `C:\Users\88\Desktop\web-w224-fulltest-baseline` 供总管核验后清理。
