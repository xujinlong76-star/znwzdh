# 2026-12-02 19:22 进化轮 W9：收藏同步 chunk 加载失败兜底（补修 lane）

## 结论先行

- **修了什么**：W8 复审发现的唯一合入前问题——动态 import 失败时 `/favorites` 页无兜底，横幅永久卡「同步中」、无错误态、无重试按钮、另有 unhandled rejection。已修完并推远端。
- **改动**：2 个文件，+50/−8 行（核心逻辑约 5 行，其余为失败结果字面量与注释；失败结果抽成共享 helper，避免两处各写一份字面量漂移）。
- **验证**：定向 vitest **530/530**（收藏相关 31 文件，含全部 7 个触及改动符号的文件）；前端类型门禁 `node scripts/check-frontend-typecheck.mjs` **0 错**（阈值 0）。
- **新提交**：`3e7f5da02`（完整 `3e7f5da0258d0e30e12c44353481170546d7cba1`），分支 `fix/favorites-cloud-sync-lazy-2026-12-02`，**已推远端**；复核远端 hash 与本地 HEAD 一致，工作树干净。
- **未碰**：`~/workspace/znwzdh-evolve` 全程未碰；未合 main、未开 PR；未占 :3000/:8787。

## 改动明细

分支 `fix/favorites-cloud-sync-lazy-2026-12-02`，worktree `~/workspace/znwzdh-evolve-1202-1922-round`（基底 origin/main `74ec98d6c`，W7 提交 `9cbf4142` + `ac80ac0d` 之上追加）。

1. `apps/web-overlay/src/hooks/useFavorites.ts` — `syncFavoritesToCloud()` 包装加 try/catch：
   - dynamic import 失败时返回失败结果，不抛错；新增导出 `cloudSyncLoadFailure(): CloudSyncResult`，与引擎内失败返回同形（`ok:false`、`cloud/cloudFolders/nextItems:null`、`error:'同步组件加载失败，请检查网络后重试同步'`、`retryable:true`）。
   - 失败结果经 `describeSyncBanner` 走 error 态，`shouldOfferRetry`（失败 + 可重试）给重试按钮；本地收藏不受影响。
2. `apps/web-overlay/src/app/favorites/page.tsx` — `runCloudSync` 加 try/finally + catch：
   - `finally` 保底 `setSyncingCloud(false)`，横幅永不卡「同步中」；catch 复用 `cloudSyncLoadFailure()`，永不抛错。
   - 两处调用点加 `.catch()`：首挂载自动同步 IIFE（亦防 `migrateLocalFolders` 等后续步骤的未处理 rejection）、「重试同步」按钮 onClick。
   - `data-safety-card` 路径已有 try/catch + finally（实测确认），不动。

## 验证证据（本次实跑，命令原文与结果）

- 镜像同步（测试跑在 `apps/web/test` 镜像上，vitest `@/` 别名指向 `apps/web/src`）：`node scripts/generate-web-mirror.mjs`，写入 2 个文件（即本次改动的 2 文件），跳过 2314 个未变更文件；`git status` 仅 overlay 两文件有改动，`apps/web` 为 gitignored 镜像。
- 定向测试：`npx vitest run apps/web/test/favorites-*.test.ts` → **27 文件 475/475 通过**；补跑 `diy-smart-autotune-favorites`、`home-batch-undo-integration`、`me-data-safety`、`favorites-sync-engine` → **4 文件 55/55 通过**；合计 **530/530（31 文件）**。覆盖全部 7 个引用 `syncFavoritesToCloud` / `runCloudSync` 的测试文件。
  - 口径说明：W7 汇报为 590/590（35 文件），本次 530/530（31 文件）是更窄的定向集——差异为 glob 范围，未触及改动符号的文件不在内；所有触及改动符号的文件均已跑过且全绿。
- Typecheck：直接在 overlay 树跑 `tsc --noEmit` 会报 37,060 错，系 overlay 无 node_modules 导致 react/next 等模块解析失败（既有环境问题，与本次改动无关，报错中无一条指向改动逻辑）。正确口径是仓库门禁脚本（跑 `apps/web` 的 tsconfig）：`node scripts/check-frontend-typecheck.mjs` → `[frontend-typecheck] ✅ 前端 tsc 通过：错误 0 个（阈值 0）`，exit 0。
- 提交：仅提交上述 2 个 overlay 文件（未用 `git add -A`），`NAVHUB_SKIP_PRECOMMIT=1`（定向测试与 typecheck 已在提交前跑过，原因写进提交信息）。
- 推送：`git push origin fix/favorites-cloud-sync-lazy-2026-12-02` → `ac80ac0de..3e7f5da02`；`git ls-remote` 远端 hash `3e7f5da0258d0e30e12c44353481170546d7cba1` 与本地 HEAD 一致；`git status` 工作树干净。
  - 小注：push 时出现 `warning: unknown value given to http.version: 'TLSv1.2'`，推送仍成功；系本机 git 不认该配置值，不影响结果。

## 遗留

- 无。W8 的 1 项问题已闭环；本分支仍待合入决定（按轮次规则，不合 main、不开 PR）。
