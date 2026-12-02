# W8 复审笔记 — 进化轮 2026-12-02 19:22

- 复审人：W8（独立复审 + 推送复核）
- 时间：2026-12-02 19:23–19:55 CST（任务下达 19:22；轮询至 19:47 见提交即转入复审，未用满 60 分钟上限）
- 约束遵守：未碰 `~/workspace/znwzdh-evolve`；未合 main、未开 PR、未改他人代码；未占 :3000/:8787；只写本笔记。

## 结论先行

- **第一步（上轮 drama 门控分支复审）：通过。** 上轮声称的 15/15、6/6、typecheck 干净全部复现成立；远端 hash 与本地提交一致；工作树干净。
- **第二步（本轮改动复审）：通过（有条件）。** W7 于 19:47 前提交并推送收藏同步引擎懒加载（分支 `fix/favorites-cloud-sync-lazy-2026-12-02`，`9cbf41428` + `ac80ac0de`）；远端 hash 与本地一致，工作树干净。代码审读 + 重跑验证：引擎为原文逐字节搬移、调用方零改动；W7 验收 6 文件 110/110 全绿、另 40 文件 756 测试全绿（合计 46 文件 / 866 测试）、overlay 树 tsc 0 错。**1 项建议合入前修**：动态 import 失败时 `/favorites` 页无兜底，会卡死在「同步中」且无重试按钮（见 §2.5）；**2 项待分支 CI 验证**：CI 同款 tsc 与 bundle 预算回落量（本地被拦未跑，机制已验、数字待 CI）。

---

## 第一步：上轮分支 fix/drama-watch-gate-2026-12-02（f7a74788e）复审 — 通过

### 复核对象

- Worktree：`~/workspace/znwzdh-evolve-1202-1822-round`（只读复核，未改任何文件）
- 分支：`fix/drama-watch-gate-2026-12-02`，提交 `f7a74788eed15012698f31ae6ed0372ed4b37492`
- 作者：xujinlong76-star，2026-12-02 10:44:50 +0000
- 父提交：74ec98d6c（`git merge-base --is-ancestor` 确认）

### Diff 审读（1 个文件，+21/−3）

只改 `apps/api/src/ai-finder.ts`：

1. watch-drama 第一步加 `categories: ["reg-short-drama-free", "reg-short-drama-platform"]`；
2. watch-drama 第二步加 `categories: ["reg-video-platforms", "reg-short-drama-platform"]`；
3. make-manga-drama 第四步查询词「漫剧平台」→「漫剧」（未加门控，注释写明原因）。

机制真实性核查：`apps/api/src/scene-resolve.ts:64` 把 `step.categories` 用作召回 allowlist（`new Set(step.categories)`），门控不是死配置；`FinderStep.categories?: string[]`（ai-finder.ts:47）类型已存在，同文件其余场景步早已在用该字段（如 make-drama 各步），属既有机制复用，无新类型/新字段。

分类 id 真实性核查（`apps/web-overlay/src/navsphere/content/navigation.json`）：

- `reg-short-drama-free`（免费短剧）：存在，8 站
- `reg-short-drama-platform`（平台短剧）：存在，10 站
- `reg-video-platforms`（视频平台）：存在，**仅 1 站**（见残留风险）
- `reg-short-drama-distribute`（创作者分发与变现）：存在，4 站

### 重跑验证（本轮实跑，非引用上轮数字）

| 检查 | 命令 | 结果 |
|---|---|---|
| 定向测试 | `vitest run --testTimeout=90000 apps/api/test/scenes-make-drama.test.ts apps/api/test/scenes.test.ts`（worktree 内） | **21 passed（15/15 + 6/6），exit 0，耗时 47.10s** |
| typecheck | `apps/api` 内 `tsc --noEmit` | **干净，exit 0** |

上轮提交信息称“默认 30s 下首测冷启动超时 1 次”——本次用 `--testTimeout=90000` 一次跑通，无超时、无重试，声称成立且本次表现更好。

测试覆盖说明：`scenes-make-drama.test.ts` 的「三轮全场景 dump」用并集/交集双判定覆盖全部场景包（含 watch-drama 与 make-manga-drama），断言 4 个分发站只出现在 make-drama 第六步——本次重跑通过。但须诚实记录：**套件里没有针对 watch-drama 两步门控的专名断言**（如“第一步 fallback=false 且站点全在门控内”）；门控对 watch-drama 的保护由全场景 dump 的零泄漏断言 + 代码审读共同支撑，未由专名测试直接锁定。若后续有人改 watch-drama 的 categories，dump 测试仍能兜底，但定位不如专名断言直接。

### 诚实性核查

提交信息自述“本修复是预防性门控，『4 站泄漏』在当前 HEAD 上未复现（快手 1 站处泄漏临界，其余 3 站零命中）；不要读成『已修复 4 站泄漏』”——表述诚实，与 diff 规模（仅加门控 + 改一查询词）一致，无夸大。

### 远端 hash 一致性 / 工作树状态

- `git ls-remote origin fix/drama-watch-gate-2026-12-02` → `f7a74788eed15012698f31ae6ed0372ed4b37492`，与本地 HEAD 完全一致。
- 复核后 `git status --short --branch`：分支 `fix/drama-watch-gate-2026-12-02`，无任何改动，工作树干净（复审只读，未产生新文件）。

### 残留风险（不拦通过，供 coordinator 定夺）

1. **make-manga-drama 第四步仍无门控**：只改查询词堵泛词命中口，提交信息已明说“门控 + 断言口径升级留待 coordinator 定夺”。直接加 `reg-short-drama-distribute` 门控会与 dump 断言「分发站只出现在 make-drama 第六步」冲突（上轮实测 14/15 变红）。这是有意的未完成项，不是疏漏。
2. **第二步门控偏窄**：`reg-video-platforms` 真实库仅 1 站；若该站被第一步去重消耗或下线，第二步门控召回为空将走 fallback（整步关键词召回、页面标「相关推荐」）。机制有兜底、测试覆盖回落路径（「门控召回为空时整步回落关键词召回并标 fallback」通过），但第二步在真实库里走 fallback 的概率不低——属体验降级风险，非正确性问题。
3. **预防性修复**：泄漏本身在当前 HEAD 未复现，门控价值是堵临界点；合入后无法用“泄漏消失”验收，只能用 dump 测试 + 门控断言验收。

---

## 第二步：本轮改动复审 — 通过（有条件）

### 轮询记录

本轮 worktree：`~/workspace/znwzdh-evolve-1202-1922-round`。

| 轮询时间（CST） | 检查方式 | 结果 |
|---|---|---|
| 19:23 | `ls` worktree | worktree 尚不存在 |
| 19:27 | `git log/status/branch` | worktree 已创建；分支 `fix/round-2026-12-02-1922`；HEAD 74ec98d6c（基线）；工作树干净；无 W7 笔记 |
| 19:37 | `git log -3 + status + ls-remote + W7 笔记` | 仍无新提交，HEAD 74ec98d6c；远端同名分支不存在；**工作树出现 4 个未提交修改**（`apps/web-overlay/src/hooks/useFavorites.ts`、`test/favorites-storage.test.ts`、`test/favorites-sync-canonical.test.ts`、`test/favorites-sync.test.ts`）；**W7 笔记已出现**：本轮任务是收藏同步引擎懒加载（方案 A），验收标准见下 |
| 19:47 | `git log -3 + status + ls-remote + W7 笔记 §6` | **W7 已提交并推送**：分支改名 `fix/favorites-cloud-sync-lazy-2026-12-02`，提交 `9cbf41428`（代码拆分）+ `ac80ac0de`（测试跟随）；工作树干净；W7 笔记 §6 已填（590/590、overlay tsc 0 错、bundle 待 CI）。轮询结束，转入复审 |

### W7 任务与验收标准（摘自 W7 笔记 `evolution-round-2026-12-02-1922-w7.md`）

- 任务：收藏同步引擎懒加载（方案 A）——把 `useFavorites.ts`（2,373 行）中约 650 行同步引擎段抽到新文件 `apps/web-overlay/src/lib/favorites-cloud-sync.ts`，`useFavorites` 末尾加 dynamic import 懒加载包装，调用方零改动；目标 `/vm/[mode]` 首屏超预算 2,755 B 回落预算内。
- 验收标准（W7 笔记 §3）：
  1. 定向测试全绿：`favorites-sync.test.ts`、`favorites-sync-canonical.test.ts`、`favorites-sync-engine.test.ts`、`favorites-sync-bridge.test.ts`、`favorites-shared-state.test.ts`、`favorites-undo.test.ts`；
  2. 前端 `tsc --noEmit` 0 错（`pnpm --filter navsphere exec tsc --noEmit`，CI 同款）；
  3. 有条件时生产构建 + `node scripts/check-bundle-budget.mjs`：`/` 与 `/vm/[mode]` 回落预算内（目标回收 ≥ 2,755 B）；
  4. 首屏收藏 toggle 行为不变（既有用例覆盖，不另写 E2E）。

### 2.1 Diff 审读（6 文件，+755/−685）

- `9cbf41428`：`useFavorites.ts` −652 行（2,373 → 1,721），新文件 `favorites-cloud-sync.ts` 711 行。
- `ac80ac0de`：4 个测试文件 +23/−12，只改断言指向与导入路径。
- 移除的静态 import 与新文件 import 一一对应：`syncFavoritesBatch` / `listFavorites` / `FavoriteSyncOp` 等类型 / `describeDegrade` / `favorites-merge` 三件套从 `useFavorites` 消失，完整出现在新引擎文件；`addFavorite` / `removeFavorite` 保留在 `useFavorites`（toggle 直写云端 best-effort 异步，不动）。
- 共享原语改 export（`loadLocal`、`clearRestoreAt`、`writeSyncStatus`、`readDirty`、`dirtyKeyEverWritten`、`markDirty`、`clearDirty`、`SYNC_CURSOR_PREFIX`）与引擎 import 列表逐项对上；`readRestoreAtOverrides` 在旧文件里已是 export，无需改。
- 懒加载包装（`useFavorites.ts` 末尾）：`export async function syncFavoritesToCloud()` 内 `await import('@/lib/favorites-cloud-sync')` 再转发；`export type { CloudSyncResult }` 纯类型再导出。
- 调用方零改动已核实：`/favorites/page.tsx` 与 `data-safety-card.tsx` 仍从 `@/hooks/useFavorites` 导入 `syncFavoritesToCloud`，无任何改动；全仓 grep 确认无其他生产代码导入已取消再导出的 `applyFavoriteDelta`（仅注释提及）。

### 2.2 语义零改动验证（逐字节比对）

- 用 Node 脚本比对：旧 `useFavorites.ts`（74ec98d6c）从 `/** 批量同步有限重试` 到文件尾的整段（23,806 字符）与新引擎文件同标记起的整段**逐字节相同**。即 `syncBatchWithRetry`、`readSyncCursor`、`writeSyncCursor`、`toCloudRow`、`applyFavoriteDelta`、`syncFavoritesToCloud`、`CloudSyncResult` 等全部原文搬移，无语义改动。
- 新引擎文件 grep：无 `sharedFavorites` / `applyLocalFavorites` / `saveLocal` / `removeFavoriteBothIds` 等留守模块级共享状态引用（与 W7 切分脚本断言一致）。
- 新 `useFavorites.ts` grep：`listFavorites` / `syncFavoritesBatch` / `describeDegrade` / `mergeCloudFavorites` 等仅剩注释提及，无残留引用。
- 测试 diff（`ac80ac0de`）逐行审过：只改断言指向（`overlaySource("src/hooks/useFavorites.ts")` → `overlaySource("src/lib/favorites-cloud-sync.ts")`）与 `applyFavoriteDelta` 导入路径，断言字符串本身一字未动，无削弱；`removeItem(SYNC_CURSOR_PREFIX` 断言正确留在 `useFavorites.ts`（`resetLocal` 未搬）。

### 2.3 重跑验证（本轮实跑，非引用 W7 数字）

测试跑在 `apps/web/test/**` 镜像上（W7 同款路径；跑前核对镜像与 HEAD 一致：`useFavorites.ts`、`favorites-cloud-sync.ts` 及 4 个测试文件均为 IN SYNC）。

| 检查 | 结果 |
|---|---|
| W7 验收 6 文件（`favorites-sync` / `sync-canonical` / `sync-engine` / `sync-bridge` / `shared-state` / `undo`） | **110/110 全绿，exit 0**；逐文件：48 / 15 / 10 / 11 / 6 / 20 |
| `favorites-storage`（W7 第一轮第 6 个，16） | **16/16**（在第二轮重跑中确认） |
| 其余收藏相关 26 文件（剩余 `favorites-*` 20 + `home-batch-undo*` 2 + `import-persist-failure` / `import-siteid-merge` / `me-data-safety` / `diy-smart-autotune-favorites`） | **447/447 全绿** |
| 直接 import `useFavorites` / `favorites-*` 的另外 5 文件（`import-wizard-guard` / `storage-diagnostics` / `vault-security-popover` / `watchlist` / `workbench-pin`） | **108/108 全绿** |
| 再 8 个收藏相邻文件（`bookmark-import-guard` / `import-dedup-report` / `import-workbench` / `social-saves-import` / `smart-collections` / `me-data-delete-confirm` / `me-import-honesty` / `identity-ready`） | **185/185 全绿** |
| **合计（本轮重跑）** | **46 文件 / 866 测试，全绿，exit 0** |
| overlay 树 typecheck（复现 W7 做法：`apps/web-overlay` 自身 tsconfig + 临时软链 `node_modules → ../web/node_modules`，跑完即删） | **`tsc --noEmit -p tsconfig.json --incremental false` exit 0、0 错**；软链已删，工作树干净 |

W7 声称 590/590 的对账：
- 第一轮 120（48+15+10+11+16+20）已逐文件复现，数字成立。注：W7 第一轮用 `favorites-storage` 而不用 `favorites-shared-state`；验收 §3 列的是 `shared-state`（6）——两者我都跑过，全绿。
- 第二轮 470：可复现为我重跑的 26 文件 447 + `storage-diagnostics` 23 = **470，测试数精确吻合**；但文件数是 27 而非 W7 笔记写的 29——W7 笔记未枚举第二轮 29 文件清单，2 个文件的出入无法定位。属笔记计数出入，无测试失败；所有候选文件（直接 importers、收藏相邻文件）我都已跑过且全绿，实质覆盖超出 W7 声称范围。

### 2.4 多人群视角审读

- **短剧观众**：无影响。场景包代码（`ai-finder.ts` / `scene-resolve.ts`）未动；收藏 toggle 行为不变。
- **考公学生**（收藏考试站、多设备同步）：toggle 仍先写本地 + 乐观 UI，云端写仍 best-effort 异步；同步语义逐字节未动。唯一新增边角见 §2.5（首次同步恰遇断网时 `/favorites` 页会卡「同步中」）。
- **年长用户**：同上。§2.5 的情形对这组最不友好——页面无报错、无重试按钮，只能刷新；但本地收藏始终可用、无数据丢失风险。
- **手机端**：净收益。首屏 chunk 不再静态包含引擎 + `favorites-merge` + `degrade`（grep 已确认三者只在懒加载文件里）；引擎 chunk 只在触发同步时下载（几 KB，匿名用户永不下载）。同一 §2.5 边角在移动网络下触发概率相对更高。
- **E2E 未跑**：W7 未跑（无行为变化，590 单测覆盖），我亦未跑；§2.5 的情形是单测未覆盖的新失败模式，补一个用例比补 E2E 更对口（见建议）。

### 2.5 唯一发现：动态 import 失败时 `/favorites` 页无兜底（建议合入前修）

- 事实：懒加载包装 `syncFavoritesToCloud()` 内 `await import('@/lib/favorites-cloud-sync')` 是旧代码没有的新抛错点（旧静态函数各失败路径都返回 `{ok:false}` 结果对象）。`/favorites/page.tsx` 的 `runCloudSync`（591–595 行）无 try/catch，两处调用点（挂载自动同步 772 行、「重试同步」按钮 1698 行）均用 `void (async () => {...})()` 且无 `.catch()`。
- 后果（代码链确认）：chunk 加载失败 → `setSyncingCloud(false)` 永不执行 → `syncBannerInput = { syncing: true }`（717 行）→ 横幅永久停在「同步中」，无错误态、无重试按钮；同时产生一个 unhandled promise rejection。本地收藏不受影响（toggle/本地读写在另一模块路径），刷新后一般可恢复。
- 对照：`data-safety-card.tsx` 的 `handleResync` 有 try/catch，失败会显示「重新同步失败：原因未知。」——该路径安全，问题只在 `/favorites` 页。
- 建议修复（约 5 行，留给 W7/coordinator，不由复审改代码）：在包装层 try/catch 住 import 失败并返回 `{ok:false, retryable:true}` 结果，或在 `runCloudSync` 两处调用点加 `.catch()` 并复位 `syncingCloud`；并补一个 import 失败的单测。严重程度：低–中（需恰在首次同步时断网才触发；无数据丢失；但症状是静默卡死，对年长/手机用户不友好）。
- 不影响通过结论的理由：验收标准 §3 四项中无任何一项被违反（toggle 不变、测试全绿、tsc 0 错、bundle 待 CI）；该发现是懒加载引入的新边角，不是验收项失败。

### 2.6 远端 hash 一致性 / 工作树状态

- `git ls-remote origin fix/favorites-cloud-sync-lazy-2026-12-02` → `ac80ac0de99d58debfe97896f0478d24b48feb45`，与本地 HEAD 完全一致。
- 父提交 74ec98d6c（基线），两提交作者均为 xujinlong76-star。
- 复核后 `git status --short --branch`：分支 `fix/favorites-cloud-sync-lazy-2026-12-02`，工作树干净（tsc 临时软链已删；`/tmp/w8-vitest-r2.log` 与 `/tmp/w8-*.txt` 为 /tmp 临时文件，不在工作树内）。
- W7 笔记声称「未合 main、未开 PR」——本地未做合入操作；PR 状态未单独核查（非本轮复审范围）。

### 2.7 待 CI 验证（本地被拦，非 W7 疏漏）

1. **CI 同款 tsc**（`pnpm --filter navsphere exec tsc --noEmit`）：本地需完整 vendored 底座，W7 的 `vendor-web.mjs` 执行被执行风险检查拦停；我复现的是 overlay 树方式（0 错），与 CI 同款不等价。结论以分支 CI 为准。
2. **Bundle 预算量测**（`check-bundle-budget`）：本地生产构建同样被拦未跑。机制侧已验证（引擎确已移出 `useFavorites` 静态依赖、调用方零改动），但「回收 ≥ 2,755 B、`/` 与 `/vm/[mode]` 回落预算内」的数字待分支 CI 实测；W7 的 5–10 KB 仍是估计，不是实测。

---

## 交付与合规

- 本笔记：`~/workspace/goals/efficiency-goal-2/hidden_files/evolution-round-2026-12-02-1922-w8.md`（唯一写入文件）
- 未碰 `~/workspace/znwzdh-evolve`；未合 main、未开 PR；未改他人代码；未占 :3000/:8787。
