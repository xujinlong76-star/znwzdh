# W950 Bento 守卫非伪变异验证（W955 · 2026-12-25）

> 临时副本自包含变异（`spawnSync + finally 还原`），证明 W950 守卫 `apps/web-overlay/test/mobile390-bento-tags-guard.test.ts` 改坏一行必红、还原必绿。
> 工作树：`C:\Users\88\Desktop\web\wt-dsh-mobile390-bento-mutation-1225`，分支 `test/dsh-mobile390-bento-mutation-1225`，基 `github/main 898b606c44315106f16eafa3007243bb60aba5d5`；含 W950 cherry-pick `a083860a2`（原 `91520d089 fix(overlay): 390px Bento 标签单行截断防纵向撑高`）。
> 边界：未改 W950 已推分支 `fix/dsh-mobile390-bento-1225`、未碰干净树、未改业务源码（变异后字节还原）、未调 compress/acp_status。

## 1. 变异目标与方法

- 守卫：`apps/web/test/mobile390-bento-tags-guard.test.ts`（W950 镜像，3 用例：① Bento 标签容器 `min-w-0` + `flex-nowrap` + `overflow-hidden` 且禁 `flex-wrap` ② `slice(0,2)` + 单枚 `max-w-[96px] shrink-0 truncate` ③ overlay 与 web 镜像逐字节一致）；源码事实源 `apps/web-overlay/src/components/navigation-card.tsx`。
- 自包含脚本：`%TEMP%\w955-mutation.mjs`（跑完删除；`spawnSync(process.execPath, [VITEST, 'run', TEST], { cwd: WT })` 透传 exit code，无 shell 引号风险；`finally` 无条件按字节备份还原并删临时目录）。
- 变异前先跑 `node scripts/generate-web-mirror.mjs` 建立 `apps/web/src/components/navigation-card.tsx` 镜像（否则第 3 条逐字节一致用例假红污染 RED 归因）；每例同步镜像，使 RED 只来自目标断言。
- 命令原文：`node C:\Users\88\AppData\Local\Temp\w955-mutation.mjs` → **EXIT=0**；完整输出 `C:\Users\88\Desktop\web\.w955-mutation-out.txt`。

## 2. 三枚 SHA256 与 RED/GREEN 原文

**基线（改前）**：`SHA_BEFORE=f8327410b5e1353ce8eaf708068354e8426214ca66a2fb5a3a6cb53c1a0fcde9`
**还原后（两例均为）**：`SHA_RESTORED=f8327410b5e1353ce8eaf708068354e8426214ca66a2fb5a3a6cb53c1a0fcde9`
**最终**：`FINAL_SHA=f8327410b5e1353ce8eaf708068354e8426214ca66a2fb5a3a6cb53c1a0fcde9 (before=f8327410...)`，`TMP_REMOVED=true`，`git status --short` 空。

| 变异 | 锚点命中 | 改后 SHA256 | RED（vitest exit） | 还原后 GREEN（vitest exit） |
|---|---:|---|---|---|
| **M1** `flex-nowrap` → `flex-wrap`（Bento 标签容器折行） | 1 | `7f4b275291b3d83c66fac2a008d111d57832fe5b79a9424756049ba372daa844` | **EXIT=1**：`FAIL apps/web/test/mobile390-bento-tags-guard.test.ts:40:23` → `expect(container).toMatch(/class(?:Name)?="[^"]*\bflex-nowrap\b[^"]*"/)`；`Tests 1 failed \| 2 passed (3)` | **EXIT=0**：`Test Files 1 passed (1) / Tests 3 passed (3)` |
| **M2** `max-w-[96px]` → `max-w-[128px]`（单枚标签截断上限失效） | 1 | `22f4fbf5a7ca54da9eeefdfff145f6ce043a4004e19978f89e76abe16a7d37b6` | **EXIT=1**：`FAIL apps/web/test/mobile390-bento-tags-guard.test.ts:48:20` → `expect(branch).toMatch(/class(?:Name)?="[^"]*max-w-\[96px\][^"]*\bshrink-0\b[^"]*\btruncate\b[^"]*"/)`；`Tests 1 failed \| 2 passed (3)` | **EXIT=0**：`Test Files 1 passed (1) / Tests 3 passed (3)` |

**结论**：两次变异均唯一定位、目标断言精准变红（各 1 failed / 2 passed，不是全量环境失败），字节还原后 3/3 绿、三枚 sha256 一致，W950 Bento 守卫**非伪**。

## 3. 证据与边界

- 命令原文与 exit code：`node C:\Users\88\AppData\Local\Temp\w955-mutation.mjs` → EXIT=0；`node node_modules/vitest/vitest.mjs run apps/web/test/mobile390-bento-tags-guard.test.ts` → 基线 GREEN EXIT=0（3/3）。
- 变异档位：`apps/web-overlay/test/mobile390-bento-tags-guard.test.ts:33-43`（容器）、`:45-49`（单枚标签）、`:51-56`（镜像一致）；源码事实源 `apps/web-overlay/src/components/navigation-card.tsx:1125` 附近 Bento 分支。
- 还原核验：`git status --short` 空（worktree 干净）；`%TEMP%\w955-mutation-*` 临时目录已删；未用 `git checkout` 还原，仅字节备份复制。
