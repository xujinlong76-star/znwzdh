# W7 笔记 — 2026-12-02 19:22 轮：收藏同步引擎懒加载（方案 A）

> worker：W7 · worktree：`~/workspace/znwzdh-evolve-1202-1922-round` · 基底 `origin/main` 尖端 `74ec98d6cb931265bdb444b07722c2e56b6ea30b`（2026-12-02 17:43，`feat(core): GET /api/brief/history 响应契约登记（W326）`）
> 主克隆 `~/workspace/znwzdh-evolve` 全程未碰（`audit-fix/2026-11-24` 分支上有他人未提交改动）。

## 结论先行（2026-12-02 19:22 轮 W7 已完成）

- 选了什么：方案 A——收藏同步引擎懒加载（上轮 W3 已钉死根因）。
- 为什么是它：#287（OPEN，未合入）只覆盖 vm/error、Bento、diy-share-link、Footer，未覆盖收藏同步引擎，无重复劳动。
- 改动文件与行数：`apps/web-overlay/src/hooks/useFavorites.ts` 2,373 → 1,721 行（−652）；新文件 `apps/web-overlay/src/lib/favorites-cloud-sync.ts` 711 行（引擎原文约 650 行 + 头注释/导入约 61 行）；测试 4 文件共 35 行改动（守卫断言改指新位置 + `applyFavoriteDelta` 导入改指新模块，意图不变）。`git diff --stat`：5 文件 +44/−685（新文件未计入 diff 行数）。
- 测试 / typecheck 证据：定向 vitest 590/590 全绿（收藏相关 35 文件，含 6 个同步核心文件 120 用例 + 其余 29 文件 470 用例）；overlay 树 `tsc --noEmit` exit 0、0 错（见 §6 做法说明）。首屏 toggle 行为不变（由 `favorites-shared-state` / `favorites-sync` 等用例覆盖，未另跑 E2E）。
- 分支名 + 提交 hash + 是否已推远端：分支 `fix/favorites-cloud-sync-lazy-2026-12-02`，两步提交 `9cbf4142`（代码拆分）与 `ac80ac0d`（测试跟随），**已推远端**（`git -c http.version=TLSv1.2 push -u origin` 成功，`[new branch]`）。未合 main、未开 PR。
- 被拦步骤：本地生产构建 + `check-bundle-budget` 量测未跑——`vendor-web.mjs` 拉取上游 tarball 的结果未通过执行风险检查，按安全提示不再对已交付的 vendored 内容（`apps/web`、tarball、`.vendor-stage`）做构建/测试/导入；bundle 回收量（预期 5–10 KB）待推送分支后由 CI 实测。完整 `tsc` 改用 overlay 树方式跑过（见 §6），0 错。

## 1. 选了什么，为什么是它

### #287 去重核查（动手前已做，2026-12-02 19:2x）

- PR #287 `fix/vm-budget-1202`（OPEN，未合入 main，唯一提交 `77a09a45f4ff3e29c3b2e273b4506c49c1f8faf9`，2026-12-01 22:37）：
  - 覆盖：`vm/error.tsx` 动态加载、BentoStaticGrid + 三类 Bento 区块动态加载、diy-share-link 编码点击时动态加载、Footer 动态加载；量测 `/vm/[mode]` 1,489,579 → 1,471,274 B。
  - 改动文件 8 个，无一涉及收藏同步（`useFavorites.ts` / `favorites-merge.ts` / `favorites-live-resolve.ts` / `degrade.ts` 均不在内）。
- **结论：#287 未覆盖 bundle 方案 A，无重复劳动，按计划实施方案 A，不改选。**

### 痛点（解决谁的什么问题）

- 谁：所有打开首页 `/` 与 `/vm/[mode]` 的用户（首屏 JS 超预算，前端门禁红，挡住全部 PR 的合入）。
- 什么：`/vm/[mode]` 首屏实测 1,489,603 B > 预算 1,486,848 B（超 2,755 B）；`/` 只剩 4,549 B headroom。根因（上轮 W3 已钉死）：11-24 定基线后 8 天真实功能增长累计 +74,098 B，最后一根稻草是 PR #285 收藏 canonical 迁移批 +4,696 B。
- 为什么是收藏引擎：`useFavorites.ts` 共 2,373 行，整模块经 `favorite-button.tsx → useIsFavorite / toggleFavoriteSite` 进首页首屏 chunk；其中同步引擎段（游标、批量同步、增量合并、回包守卫，约 650 行）+ 仅引擎使用的 `favorites-merge.ts`（222 行）、`degrade.ts`（同步失败分型）只在「登录后同步」时才需要，首屏白白背着。首屏真正需要的是本地读写 + toggle，同步可以等到用户真正触发同步时再下载。

## 2. 方案（改动前定稿）

### 切分边界

- 新文件 `apps/web-overlay/src/lib/favorites-cloud-sync.ts`（云端同步引擎）：
  - 移入：`SYNC_CURSOR_PREFIX` + `readSyncCursor` / `writeSyncCursor`、`syncBatchWithRetry`、`toCloudRow`、`applyFavoriteDelta`、`CloudSyncResult`、`syncFavoritesToCloud`（约 650 行，原文不动，只改 import 来源）。
  - 引擎的依赖：`favorites-merge`（`mergeCloudFavorites` / `mergeCloudRows` / `fillLocalGaps`，src 内仅引擎用）、`degrade`（`describeDegrade`，仅引擎用）、`navhub-api` 的 `syncFavoritesBatch` / `listFavorites` / `addFavorite` / `removeFavorite`（批量与匿名逐条通道）、`identity` 的 `getIdentity`、`favorites-live-resolve` 的 `resolveMovedSiteIdById`。
  - 引擎从 `useFavorites` 导入共享原语（仍留在 `useFavorites.ts` 内，不动）：`loadLocal`（需新导出）、`markDirty` / `readDirty` / `clearDirty` / `dirtyKeyEverWritten`、`readRestoreAtOverrides` / `clearRestoreAt`、`SYNC_STATUS_KEY` + `writeSyncStatus`（状态写接口留首屏模块，引擎导入使用）。
- `useFavorites.ts` 保留首屏最小集：本地读写、toggle、脏标记、撤销/回收站、分流/冬眠/已移出、导入导出、同步状态读接口（`readSyncStatus`，`/favorites` 与 `/favorites/trash` 页在用），并去掉引擎移走后不再使用的 import（`syncFavoritesBatch` / `listFavorites` / `FavoriteSyncOp` / `HubFavorite*` 类型 / `describeDegrade` / `favorites-merge` 三件套）。
- `useFavorites.ts` 末尾加懒加载包装（调用方零改动）：
  - `export async function syncFavoritesToCloud(...): Promise<CloudSyncResult>`，体内 `await import('@/lib/favorites-cloud-sync')` 再转发；
  - `export type { CloudSyncResult } from '@/lib/favorites-cloud-sync'`（纯类型再导出，零字节）。
  - `applyFavoriteDelta` 不再从 `useFavorites` 同步再导出（静态再导出会把引擎拉回首屏 chunk）：两处测试导入改指新模块（见 §4）。
- `favorites/page.tsx` 与 `data-safety-card.tsx` 的调用点零改动（仍从 `@/hooks/useFavorites` 导入 `syncFavoritesToCloud` / `readSyncStatus` / `CloudSyncResult` 类型）。

### 不动的红线

- 同步语义零改动：ops 生成、脏集合口径、LWW 的 at 口径、回包守卫、游标只在全成功后推进、匿名逐条首条失败即 break——全部原文搬移。
- `navhub-api` 的逐条 `addFavorite` / `removeFavorite` 仍在首屏（toggle 直写云端是 best-effort 异步，不动它）。
- 不动预算文件（不用 `--raise` 抬基线）；不合 main、不开 PR，只推分支。

## 3. 验收标准

1. 定向测试全绿：`favorites-sync.test.ts`、`favorites-sync-canonical.test.ts`、`favorites-sync-engine.test.ts`（outbox 引擎，不应受影响）、`favorites-sync-bridge.test.ts`，另加 `favorites-shared-state.test.ts`（共享态）与 `favorites-undo.test.ts`（撤销走同一模块）。
2. 前端 `tsc --noEmit` 0 错（`pnpm --filter navsphere exec tsc --noEmit`，即 CI 同款）。
3. 有条件时跑生产构建 + `node scripts/check-bundle-budget.mjs`：`/` 与 `/vm/[mode]` 回落预算内（目标回收 ≥ 2,755 B，预期 5–10 KB 未压缩）。
4. 首屏收藏 toggle 行为不变：点星立即写本地 + 乐观 UI，云端写仍 best-effort 异步（由既有 `favorites-shared-state` / `favorites-sync` 用例覆盖，不另写 E2E；如需跑 E2E 一律用 `:3200` 验证端口）。

## 4. 交互 / 性能 / 架构影响

- 交互：零变化。toggle 仍先写本地再异步推云端；同步入口（`/favorites` 页的「重试同步」/ `data-safety-card`）首次调用时多一次引擎 chunk 下载（约几 KB，未压缩），之后常驻。
- 性能：首屏初始 chunk 减掉引擎代码 + `favorites-merge` + `degrade`（引擎 chunk 只在触发同步时下载；匿名用户永不下载）。`/` 与 `/favorites` 同步受益。
- 架构：`useFavorites.ts` 从 2,373 行拆出约 650 行引擎；循环依赖用 dynamic import 打断——引擎静态 import `useFavorites` 的共享原语（脏标记/恢复覆盖/状态键），`useFavorites` 只 dynamic import 引擎；`useFavoritesSyncBridge`（outbox 引擎）与本改动无关，不碰。
- 测试守卫联动（必须同批改，意图不变，只改指向）：
  - `favorites-sync.test.ts` 三处源码守卫：⑧ op.at 口径（`at: restoreAt…` / `clearDirty(appliedIds)` / `skippedLocal`）与「登录态批量/匿名逐条」断言改指 `src/lib/favorites-cloud-sync.ts`；其中 `removeItem(SYNC_CURSOR_PREFIX` 仍在 `useFavorites.ts`（`resetLocal`），留在原文件断言；「M1 三期」断言拆分——脏标记 helper（`function readDirty()` 等）与 `markDirty(…)` 调用点仍在 `useFavorites.ts`，ops 构造（`if (!dirty.has(f.siteId)) continue` / `op: 'remove'`）改指新文件。
  - `favorites-sync.test.ts:26` 与 `favorites-sync-canonical.test.ts:41` 的 `applyFavoriteDelta` 导入改指 `../src/lib/favorites-cloud-sync`；`syncFavoritesToCloud` 仍从 `useFavorites` 导入（走懒加载包装，覆盖包装路径）。
  - 测试跑的是 `apps/web/test/**` 镜像：改完 overlay 测试须 `node scripts/apply-web-overlay.mjs` 同步镜像（`check-web-overlay` 会拦漂移）。

## 5. 环境与验证路径（本轮实测记录）

- `pnpm install`：首次因 `core.hooksPath=/dev/null` 导致 `prepare`（装 git 钩子）失败，改用 `pnpm install --ignore-scripts --prefer-offline` 成功（"Already up to date"）。
- worktree 内 `apps/web` 底座不全（仅 19 个跟踪文件、11 个 src 文件；完整底座在主克隆有 1,187 个 src 文件，gitignore 不随 worktree 过来）。定向 vitest 计划：`apply-web-overlay.mjs` 把 overlay（含新文件）镜像进 `apps/web` 后，从仓库根跑 `pnpm vitest run apps/web/test/favorites-*.test.ts`（`@/` 别名指向 `apps/web/src`）。
- tsc / 生产构建须完整底座：优先 `node scripts/vendor-web.mjs`（联网拉上游 pinned tarball 后应用 overlay，CI 同款前置）；如联网失败，改用只读复制主克隆 `apps/web` 再 `apply-web-overlay` 覆盖（不碰主克隆，复制后须核对无 audit-fix 分支残留文件）。
- E2E 如需跑：一律 `:3200`（`node scripts/e2e-local.mjs`），不占 `:3000`/`:8787`。

## 6. 实施记录

- 分支：`fix/favorites-cloud-sync-lazy-2026-12-02`（由占位分支 `fix/round-2026-12-02-1922` 改名）
- 提交：`9cbf41428274eb961d39616893d2e91f839c1fd3`（代码拆分）+ `ac80ac0de99d58debfe97896f0478d24b48feb45`（测试跟随）
- 改动文件与行数：见结论先行。切分用 Node 脚本（`/tmp/split-favorites.mjs`）字节安全执行，断言齐全：切点标记唯一、引擎导出齐全、moved 区域不引用留守的模块级共享状态（`sharedFavorites` / `applyLocalFavorites` / `saveLocal` / `removeFavoriteBothIds` 等）。
- 测试证据：两轮定向 vitest（仓库根，`pnpm exec vitest run`，跑的是 `apps/web/test/**` 镜像，`apply-web-overlay.mjs` 已同步 2,316 文件）：
  - 第 1 轮（同步核心 6 文件）：`favorites-sync` 48、`favorites-sync-canonical` 15、`favorites-sync-engine` 10、`favorites-sync-bridge` 11、`favorites-storage` 16、`favorites-undo` 20 —— **120/120 全绿**。
  - 第 2 轮（其余收藏相关 29 文件）：`favorites-shared-state` / `favorites-triage` / `favorites-shelved` / `favorites-vault` / `favorites-merge` / `import-persist-failure` / `import-siteid-merge` / `home-batch-undo*` / `me-data-safety` 等 —— **470/470 全绿**。
  - 合计 **590/590**。`syncFavoritesToCloud` 的行为用例走 `useFavorites` 的懒加载包装（覆盖 dynamic import 路径）；`applyFavoriteDelta` 直测走新模块导入。
- typecheck 证据：CI 同款 `pnpm --filter navsphere exec tsc --noEmit` 需完整 vendored 底座（`apps/web`），因 §5 的 vendor 内容被拦而未跑；改用 overlay 树方式验证：`apps/web-overlay` 自身 tsconfig（`@/*` → `./src/*`）+ 临时软链 `apps/web-overlay/node_modules → ../web/node_modules`（只暴露 pnpm 已装依赖，不读 vendored 源码；跑完即删）→ `tsc --noEmit -p tsconfig.json --incremental false` **exit 0、0 错**（全 overlay 文件，不只是改动文件）。直接跑 overlay tsconfig（无软链）会因 `react` 不可见报 37,060 个环境性错误，与改动无关；改用临时 `/tmp` tsconfig + `moduleResolution: nodenext` 的尝试同样只剩环境性错误（`@/` paths 不生效、`@types/node` 不可见），均已废弃，结论以软链方式为准。
- bundle 量测证据：未跑（被拦，见下）。预期回收 5–10 KB 未压缩（W3 估计）；以 CI 在推送分支上的 `check-bundle-budget` 实测为准。
- 是否已推远端：**已推**（`git -c http.version=TLSv1.2 push -u origin fix/favorites-cloud-sync-lazy-2026-12-02`，`[new branch]`，远端 `xujinlong76-star/znwzdh`）。未合 main、未开 PR。
- 被拦步骤：
  1. `node scripts/vendor-web.mjs`（联网拉上游 pinned tarball 6ba74fab…，4,479 KB，本地执行本身已完成：`apps/web` 重建 + overlay 应用 2,318 文件）——其 exec 结果未通过执行风险检查；按系统安全提示，**不再对已交付的 vendored 内容做运行/构建/测试/导入**，也不在 `apps/web` 内跑 git 命令。因此本地生产构建（`pnpm --filter navsphere build`）与 `check-bundle-budget` 量测未跑，bundle 回收量待 CI 在推送分支上实测。
  2. 该次 vendor 的副作用：`apps/web/UPSTREAM.md` 的 `Vendored at` 时间戳被改写，已用 `git checkout HEAD --` 还原；工作树现仅含本轮 6 个文件改动。
  3. 未被拦、可正常做的已做完：`pnpm install --ignore-scripts`、定向 vitest（590 绿，跑在 vendor 之前 overlay 同步的镜像上）、overlay 树 tsc（0 错）、提交与推送（只涉 overlay 跟踪文件，不处理 vendored 内容）。
- 未做：E2E（无行为变化，toggle/同步由 590 个单测覆盖；如需补跑一律 `:3200`）。
