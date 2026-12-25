# W927 守卫非伪变异验证（W948 · 2026-12-25）

> 临时副本自包含变异（`spawnSync + shell:true + finally 还原`），证明 W927 守卫 `apps/web-overlay/test/mobile390-detail-overflow.test.ts` 改坏一行必红、还原必绿。
> 工作树：`C:\Users\88\Desktop\web\wt-dsh-mobile390-guard-mutation-1225`，分支 `test/dsh-mobile390-guard-mutation-1225`，基 `github/main 898b606c44315106f16eafa3007243bb60aba5d5`；含 W927 两笔 cherry-pick：`cec74aa9a`（原 `d98ebf428` 源码修复）、`d04ed7ad9`（原 `be1e4e150` 测试镜像同步）。
> 边界：未改 W927 已推分支 `fix/dsh-mobile390-1225`、未碰干净树 `源码镜像-main-1223`、未改业务源码（变异后字节还原）、未调 compress/acp_status。

## 1. 变异目标与方法

- 守卫：`apps/web/test/mobile390-detail-overflow.test.ts`（W927 镜像，3 用例：① hero 文本列 `w-full` ② h1 `max-w-full` + `break-words` ③ overlay 与 web 镜像逐字节一致）；源码事实源 `apps/web-overlay/src/components/site-detail-view.tsx`。
- 自包含脚本：`%TEMP%\w948-mutation.mjs`（跑完删除；无 `shell:true` 需要，直接 `spawnSync(process.execPath, [VITEST, 'run', TEST], { cwd: WT })` 透传 exit code，避免 shell 引号吞字；每例在临时目录保存字节备份，`finally` 无条件还原并删临时目录）。
- 变异前先跑 `node scripts/generate-web-mirror.mjs` 建立 `apps/web/src/components/site-detail-view.tsx` 运行镜像（否则第 3 条逐字节一致用例会因缺镜像假红，污染 RED 归因）；每例变异同步镜像，使 RED 只来自目标断言。
- 命令原文：`node C:\Users\88\AppData\Local\Temp\w948-mutation.mjs` → **EXIT=0**；完整输出 `C:\Users\88\Desktop\web\.w948-mutation-out.txt`。

## 2. 三枚 SHA256 与 RED/GREEN 原文

**基线（改前）**：`SHA_BEFORE=7850d3a9b677c6534a114faba1e274c535ff692c94e645e51ed7064a98ae8d29`
**还原后（两例均为）**：`SHA_RESTORED=7850d3a9b677c6534a114faba1e274c535ff692c94e645e51ed7064a98ae8d29`
**最终**：`FINAL_SHA=7850d3a9b677c6534a114faba1e274c535ff692c94e645e51ed7064a98ae8d29 (before=7850d3a9...)`，`TMP_REMOVED=true`，`git status --short` 空。

| 变异 | 锚点命中 | 改后 SHA256 | RED（vitest exit） | 还原后 GREEN（vitest exit） |
|---|---:|---|---|---|
| **M1** 移除 hero 文本列 `w-full`（`<div className="w-full flex-1 min-w-0 space-y-3">` → `<div className="flex-1 min-w-0 space-y-3">`） | 1 | `92e2a6de6f122d8a32fc1222f5aa2c620f0d16873975382ff2b9004382e0c332` | **EXIT=1**：`FAIL apps/web/test/mobile390-detail-overflow.test.ts:28:18` → `expect(body).toMatch(/className="[^"]*\bw-full\b[^"]*\bflex-1\b[^"]*\bmin-w-0\b[^"]*"/)`；`Tests 1 failed \| 2 passed (3)` | **EXIT=0**：`Test Files 1 passed (1) / Tests 3 passed (3)` |
| **M2** 移除 h1 `break-words`（`max-w-full break-words text-2xl` → `max-w-full text-2xl`） | 1 | `c9a4163dcf1eefcaebf76c9a1ad0f3c3914b3a983b8a1fb42dba9e56659acbec` | **EXIT=1**：`FAIL apps/web/test/mobile390-detail-overflow.test.ts:38:16` → `expect(h1).toMatch(/break-words/)`；`Tests 1 failed \| 2 passed (3)` | **EXIT=0**：`Test Files 1 passed (1) / Tests 3 passed (3)` |

**结论**：两次变异均唯一定位、目标断言精准变红（各 1 failed / 2 passed，不是全量环境失败），字节还原后 3/3 绿、三枚 sha256 一致，W927 守卫**非伪**。

## 3. 证据与边界

- 命令原文与 exit code：`node C:\Users\88\AppData\Local\Temp\w948-mutation.mjs` → EXIT=0；`node node_modules/vitest/vitest.mjs run apps/web/test/mobile390-detail-overflow.test.ts` → 基线 GREEN EXIT=0（3/3）。
- 变异档位：`apps/web-overlay/test/mobile390-detail-overflow.test.ts:22-29`（`w-full`）、`:31-39`（`break-words`）、`:41-46`（镜像一致）；源码事实源 `apps/web-overlay/src/components/site-detail-view.tsx:689,692`。
- 还原核验：`git status --short` 空（worktree 干净）；`%TEMP%\w948-mutation-*` 临时目录已删；未用 `git checkout` 还原，仅字节备份复制。
