# W252 · coverage 真回归 #5–#11 + #1 flake 逐条定性/定位/处置

> 环境：W250 干净 worktree `C:\Users\88\Desktop\web-w250-coverage-repro`（HEAD=a3f74ca5，status 0），插桩全量复现见 `coverage-clean-repro-2026-12-01.md §3`。本单先在该 worktree **非插桩隔离单跑**定性（命令原文/统计行见各条），再在主工作区做预授权的小修（文件 git status 为空、未在他途），镜像同步 + 守卫复绿 + 变异证明。未放宽任何断言/例外清单、未降 timeout、未 skip、未 commit/push。

## 0. 定性总表（隔离非插桩单跑，`node node_modules/vitest/vitest.mjs run <file> --reporter=dot --no-color`）
| # | 用例 | 隔离结果 | 定性 |
|---|---|---|---|
| #11 | search-correction 墙钟 <10ms | `EXIT=0`，`Tests 11 passed (11)`，3.46s | **插桩敏感**（非插桩绿、插桩红）→ 测试设计问题，出方案报批，不改期望 |
| #1 | a11y-token-contrast:291 | `EXIT=0`，`Tests 89 passed (89)`，8.57s | **flake**（O(全树)扫描 + 30s 全量负载）→ 缩小扫描面方案报批，不降 timeout/skip |
| #5 | field-names 0 处无名的控件 | `EXIT=1`，2 处违规（800ms） | **真回归** → 小修（补 aria-label），已修 |
| #8 | keyboard-activation window.open noopener | `EXIT=1`，1 处违规（2.53s） | **真回归** → 小修（safeWindowOpen），已修 |
| #9 | url-hygiene 裸 URL 出口 | `EXIT=1`，1 处违规（2.21s） | **真回归**，与 #8 同文件同因 → 同一次小修，已修 |
| #6/#7 | header-layout 搜索容器/换行断言 | `EXIT=1`，2 条断言字符串不匹配（750ms） | **真回归（契约变更）** → 出提案，不改断言 |
| #10 | video-player-url-params 探针字面量 | `EXIT=1`，字符串不匹配（798ms） | **守卫漂移（契约变更）** → 出提案，不改断言 |

丢失窗口 d475ab28→a3f74ca5 的并行提交 `64e682eb`（首页 RSC 瘦身 27% + 平板断点/侧栏默认 + tags DOM 减半 + /videos 401）是 #5/#8/#9/#6/#7/#10 的共同来源（git log 该文件实测）。

## 1. 已修（预授权小修，3 条）

### 定位
`apps/web-overlay/src/app/admin/navigation/[id]/categories/[categoryId]/items/page.tsx`
- #5：`Input :397` 只有 `placeholder`（守卫明确「placeholder 不算」）、`SelectTrigger :418` 只有 `<SelectValue placeholder>` → 2 处无可访问名。
- #8/#9：`window.open(item.href, '_blank') :491`——既无 noopener（#8）又把外部可控 `item.href` 裸交给 window.open（#9）。该文件在**主工作区 git status 为空**，非他人在途，可安全小修。

### 修复 diff（+4/−2，已同步镜像）
```
+import { safeWindowOpen } from '@/lib/safe-url'
                  placeholder="搜索站点..."
+                  aria-label="搜索站点"
-                <SelectTrigger className="w-[140px]">
+                <SelectTrigger className="w-[140px]" aria-label="按状态筛选">
-                onClick={() => window.open(item.href, '_blank')}
+                onClick={() => safeWindowOpen(item.href)}
```
`safeWindowOpen` 先过 `safeHref` 闸并补 `noopener,noopener`（`lib/safe-url.ts` 既有口径，37 处现成用法）。

### 复绿证据
```
node node_modules/vitest/vitest.mjs run apps/web/test/field-names.test.ts apps/web/test/keyboard-activation.test.ts apps/web/test/url-hygiene.test.ts --reporter=dot --no-color
EXIT=0
Test Files  3 passed (3)
Tests  45 passed (45)
node scripts/generate-web-mirror.mjs -> MIRROR_EXIT=0
node scripts/check-web-overlay.mjs   -> OVERLAY_EXIT=0
```

### 变异自检（改坏小修必须红）
把 `safeWindowOpen(item.href)` 还原成裸 `window.open(item.href, '_blank')`：
```
SHA_BEFORE=d44f30b0…9d -> SHA_MUTATED=5f5ea8b5…7ef -> SHA_RESTORED=d44f30b0…9d  BYTE_IDENTICAL=true
RED_OUTPUT: EXIT=1 | Test Files 2 failed | 1 passed (3) | Tests 2 failed | 43 passed (45)
  FAIL keyboard-activation > 全仓每个 window.open 都带 noopener
  FAIL url-hygiene > 全部裸 URL 出口都在例外清单里
```
⇒ 小修有效，非假绿。

## 2. 出提案（契约变更，未改）

### #6/#7 header-layout-guard（契约变更）
定位 `apps/web-overlay/src/components/navigation-toolbar.tsx`：
- #6 `:312` `flex flex-1 min-w-[200px] sm:min-w-[260px] max-w-[880px]`——守卫 :38 期望固定 `min-w-[260px]`；RSC 瘦身后改为响应式下限（小屏 200/sm 260），**语义变更**（不是代码坏）。
- #7 `:311` `flex min-h-14 flex-wrap … gap-x-3 gap-y-0.5 py-0.5 sm:gap-y-1 … lg:flex-nowrap`——守卫 :46 期望 `gap-x-3 gap-y-1`，:49 `gap-0.5 sm:gap-1.5` 仍在（:329）但行级 gap-y 改为响应式。
**提案**：由架构师/前端确认「响应式 min-w / gap-y 是冻结的新契约」后，更新守卫断言为包含新类名并保留「不顶出/可换行」语义（用正则锚两档而非放宽成只查 min-w 存在），**不得**简单删断言。未改测试。

### #10 video-player-url-params（守卫漂移）
定位 `apps/web-overlay/src/lib/client-auto-auth.ts:47`：`fetch('/api/videos/harvest?probe=1', { cache:'no-store' })`；守卫 `apps/web/test/video-player-url-params.test.ts:264` 仍期望旧字面量 `fetch('/api/videos/harvest'`。`64e682eb` 的注释明确 probe=1 是为消除「每个访客打开 /videos 都留一条红色 401」而做，鉴权口径未放宽（probe 只回 `{admin}`、fail-closed）。
**提案**：更新守卫断言匹配 `fetch('/api/videos/harvest?probe=1'`，并补一条「probe 模式不返回运营数据」的行为断言，证明契约仍是 fail-closed；**不得**把探针检测整条删掉。未改测试。

### #11 search-correction 墙钟（插桩敏感，测试设计问题）
隔离 `Tests 11 passed (11)` / 3.46s，插桩态 `<10ms` 断言必炸——插桩让纯函数慢数倍，墙钟断言天然不可靠。
**方案报批**：把「5000 站扫描 <10ms」换成确定性判据（例如断言扫描是单趟 O(n)、DP 键数量 ≤3000 用结构计数代替时间），或对插桩运行标注豁免（不删断言、不改阈值）；由 QA+架构师裁定后实施，本单未改。

### #1 a11y-token-contrast:291 flake
隔离 `Tests 89 passed (89)` / 8.57s；插桩全量下该 O(全树)扫描用例 30s 超时。
**方案报批（二选一，不降 timeout 不 skip）**：① 测试侧把扫描面从全树缩到 `src/styles` + 实际消费 token 的组件清单（减少 fs 遍历与逐文件处理）；② vitest 加 `@quarantine` 标签 + 登记台账 + 14 天 SLA（当前无现成隔离台账，需先建）。由总管裁定，本单未改。

## 3. 门禁
```
node scripts/check-pseudo-guards.mjs -> PSEUDO_EXIT=0
[pseudo-guard] 扫描 510 个文件：C1 候选 34（高危 18 / DOM顺序 10 / 待判 6），C2 0，C3 0
```
（510 因本轮新增测试文件进入收集面；候选数未变。）

边界：worktree `C:\Users\88\Desktop\web-w250-coverage-repro` 与主工作区他人在途文件（weather 等）均未碰；临时脚本已清。
