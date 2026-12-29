# PR #1834 变基到 `main` 的冲突预判与操作清单（预审准备）

> **当前状态**：仅做预审准备，**不改 base、不合并、不部署、不跳门禁**。等 PR `#1828` 合入 `main` 后再按本清单执行变基与切 base。
>
> **预审采样时点**：2026-12-30（UTC+8）｜工作树：`G:/wt-unified-search-1228`｜分支：`feat/search-merge-p3-1228`

---

## 1. 当前提交拓扑

| 引用 | Commit SHA | 说明 |
|---|---|---|
| `github/main` | `fb588b6ee` | 当前远端主干 |
| PR `#1828` (`feat/search-merge-1228`) | `752d50088` | Open，base `main@fb588b6ee`，51 文件，`mergeable=True / unstable` |
| `merge-base(#1828, #1834)` | `951e353a3` | `#1834` 分叉点（不含 `#1828` 末尾 3 个收口提交） |
| `#1828` 收口增量 (`951e353a3..752d50088`) | `995c1cf63`, `99caf58f5`, `752d50088` | 10 文件 `+132/-59` |
| `#1834` 原自有提交 (`951e353a3..d0664575e`) | `d0664575e` | 9 文件 `+2658/-2462`（base `feat/search-merge-1228`） |

`#1834` 预审检查点提交在本清单之后追加（见主回执 head SHA）。

---

## 2. 冲突面预判矩阵

实测命令：`git merge-tree --write-tree 752d50088 d0664575e` → `MERGE_TREE_EXIT=1`。

### 2.1 必然内容冲突（代码，1 个文件）

- **`apps/web-overlay/src/hooks/use-search-palette-controller.ts`**
  - **区域 A（import 区，约 L20–L75）**：`#1834` 删除了已迁入 `use-search-palette-discovery.ts` 的 `SEARCH_AI_PLACEHOLDER`、`readSearchAiMode`、`resolveAiModeInput`、`resolveSimilarModeInput` 等未用 import，并新增 `import { useSearchPaletteDiscovery } from '@/hooks/use-search-palette-discovery'`。**解冲突策略**：保留 `#1834` 精简后的 import 与 `useSearchPaletteDiscovery` 导入；若下方 `onFocusSearch` 改调 `applyDiscoveryTab`，同时移除已不再使用的 `writeSearchAiMode` import。
  - **区域 B（发现模式状态与回调，约 `#1834` L179–L268 / `#1828` L195–L285）**：
    - `#1834` 将 `aiMode/similarMode/taskMode/aiAutoRun/similarSubmitReq/similarKeyNavRef/activeDiscoveryTab/basePlaceholder/effectivePlaceholder/selectDiscoveryTab/switchToSimilarWithQuery/switchToAiWithQuery` 抽入 `use-search-palette-discovery.ts`（并已补 `setTaskMode(false)`，但 `selectDiscoveryTab` 仍保留 4 分支 `if/else`）。
    - `#1828` (`995c1cf63`) 在控制器内原地新增 `applyDiscoveryTab(tab)` 统一收口 4 处模式切换。
    - **解冲突策略（唯一干净收口）**：
      1. 把 `applyDiscoveryTab(tab)` 迁入 `apps/web-overlay/src/hooks/use-search-palette-discovery.ts` 并返回；
      2. 在 `use-search-palette-discovery.ts` 内让 `selectDiscoveryTab`、`switchToSimilarWithQuery`、`switchToAiWithQuery` 统一调用 `applyDiscoveryTab(...)`（消除 4 分支重复）；
      3. 在 `use-search-palette-controller.ts` 中从 `useSearchPaletteDiscovery(...)` 解构 `applyDiscoveryTab`（且移除未再直接调用的 `setAiMode/setSimilarMode/setTaskMode` 中多余解构，核实呈现层 props 是否仍需透传）。
  - **区域 C（`navhub:focus-search` 监听，约 `#1834` L301–L328 / `#1828` L335–L347）**：采用 `#1828` 的简洁写法 `const tab = detail?.task ? 'task' : detail?.similar ? 'similar' : detail?.ai ? 'ai' : null; if (tab) applyDiscoveryTab(tab)`，依赖数组写 `[applyDiscoveryTab]`（并确认 `setQuery/setIsFocused` 来自 stable ref/state setter）。
  - **镜像核对**：`apps/web/src/hooks/` 由 `generate-web-mirror.mjs` 生成，解冲突后必须同步镜像并通过 `check-web-overlay.mjs`。

### 2.2 文档冲突（因预审补充 changelog 引起，2 个文件）

- **`CHANGELOG.md`**（`## [未发布] > ### 变更` 顶部）：`#1828` (`752d50088`) 更新了阶段 1+2 条目，本预审追加/更新阶段 3 条目。**解冲突策略**：保留 `#1828`（合并后按实际状态为准）与 `#1834` 两条记录，核实 PR 号、SHA 与「未合并未部署」口径一致。
- **`apps/web-overlay/src/app/changelog/changelog-data.ts`**（`2026-12-28` / `2026-12-29` 条目）：同上，保留两条（并核对 `apps/web/src/app/changelog/changelog-data.ts` 镜像同步）。

### 2.3 零冲突 / 变基后自动消红文件

| 归属 | 文件 | 变基后效果 |
|---|---|---|
| 仅 `#1828` | `apps/web-overlay/src/components/navigation-toolbar.tsx` (`max-w-[76px]→max-w-[96px]`) | 自动带入，消除 `mobile-fix-1212.test.ts` 失败 |
| 仅 `#1828` | `apps/web-overlay/test/fullscan-a8-visit-reporting.test.ts` (登记 `search-palette-task-tab.tsx` `engine.url`) | 自动带入，A8 从 7→6 回到 `fb588b6e` 存量 |
| 仅 `#1828` | `apps/web-overlay/test/unified-search-singleton.test.ts` (覆盖 `max-w-[76px]` 与 `BriefIsland`) | 自动带入 |
| 仅 `#1828` | `deliverables/evidence/unified-search-closeout-1229/*` | 自动带入 |
| 仅 `#1834` | `apps/web-overlay/src/hooks/use-search-palette-discovery.ts` | 无冲突（但按 §2.1 吸收 `applyDiscoveryTab`） |
| 仅 `#1834` | `apps/web-overlay/src/lib/task-intel/catalog{,-types,-part-a,-part-b,-part-c}.ts` | 无冲突 |
| 仅 `#1834` | `apps/web-overlay/test/{command-palette-gaps,task-catalog-convergence,search-ai-mode,en-html-lang-changelog-1224}.test.ts` | 无冲突（`en-html-lang-changelog-1224` `pending` `35→36` 对应新增 1 条 `进行中`） |
| 仅 `#1834` | `deliverables/evidence/unified-search-p3-prereview-1229/*` | 无冲突 |

### 2.4 旁注（非本单阻塞，供合并后跟进）

1. `apps/web-overlay/src/components/search/search-palette-presentation.tsx:478-493`：输入框输入 `sim ` / `? ` 前缀切换模式时未调 `setTaskMode(false)`（属 `#1828` `fc6c789fd` 既有行为，建议随后续小单并入 `applyDiscoveryTab`）。
2. `HOME_TASK_CAPSULES` 与 `TASK_INTEL_CATALOG` 的 49/59（去重 40/50）条重合入口中，`home-task-capsules.ts` 尚未在运行时调用 `getTaskCatalogSiteByHref`；且发现 1 处图标分叉：`/site/zhongguozhengfuwang`（胶囊 `/brand-icons/gov-cn.png` vs 目录 `/brand-icons/gov-emblem-cn.png`）。建议另开小单收敛运行时查表与图标口径。
3. `apps/web-overlay/test/quicklinks-wiring.test.ts` 失败源于 `#1828` (`fc6c789fd`) 将 `quicklinkOffset + displayHits.length` 从 `spotlight-modal.tsx` 迁至 `use-spotlight-controller.ts:374` / `spotlight-results.tsx`，守卫尚未跟迁。
4. `apps/web-overlay/test/site-slug-url.test.ts:145` 在 Windows 上因 `full.slice(base.length + 1)` 未归一化反斜杠导致假红（Linux CI 不受影响）。

---

## 3. 等 `#1828` 合入 `main` 后的标准操作清单

> 前提：确认 `#1828` 已 merged 到 `github/main`；禁止在主工作区执行，全程在 `G:/wt-unified-search-1228` 操作，所有远端 git 命令强制 `-c http.sslVersion=tlsv1.2`。

1. **拉取最新远端并备份当前 HEAD**
   ```powershell
   Set-Location G:/wt-unified-search-1228
   git -c http.sslVersion=tlsv1.2 fetch github main
   git branch backup/p3-pre-rebase-$(Get-Date -Format MMdd-HHmm) HEAD
   ```
2. **按 `#1828` 合并方式选择变基命令（二选一）**
   - 若 `#1828` 为 **merge commit** 合入 `main`：
     ```powershell
     git rebase github/main
     ```
   - 若 `#1828` 为 **squash merge** 合入 `main`（避免重放 `7e458a80e..951e353a3` 引起重复冲突）：
     ```powershell
     git rebase --onto github/main 951e353a3 feat/search-merge-p3-1228
     ```
3. **按 §2.1 / §2.2 解决冲突**
   - `use-search-palette-controller.ts` + `use-search-palette-discovery.ts`（将 `applyDiscoveryTab` 放入 discovery hook 并导出；`onFocusSearch` 直接调用；清理未用 import）
   - `CHANGELOG.md` + `apps/web-overlay/src/app/changelog/changelog-data.ts`（保留两条并校准 SHA/状态）
   - `git add <resolved files> && git rebase --continue`
4. **同步镜像并检查 PR diff 不带三件套生成物**
   ```powershell
   node scripts/check-web-overlay.mjs --fix
   node scripts/check-web-overlay.mjs
   $env:NAVHUB_PR_FILES = (git diff --name-only github/main...HEAD) -join "`n"
   node scripts/check-generated-not-in-pr.mjs
   Remove-Item Env:\NAVHUB_PR_FILES
   ```
   > **关键复核**：若 `#1828` 合入后 `docs/docs-index.json` / `docs/metrics.json` 仍在 `github/main...HEAD` diff 里，说明被意外携带，必须在 `#1834` 分支剔除后再推（切勿跳钩子）。
5. **变基后最小必跑验证**
   - `node scripts/check-file-line-ratchet.mjs`（确认 `use-search-palette-controller.ts` ≤ 1735、`catalog*.ts` ≤ 1000、违规数未增）
   - `node scripts/check-frontend-typecheck.mjs`（必须 `0` 错误）
   - `apps/web/node_modules/.bin/eslint.cmd` 检查 `#1834` 改动文件（`0` 错误）
   - 定向 Vitest：
     `task-catalog-convergence` / `task-intel-a1` / `command-palette-gaps` / `unified-search-singleton` / `unified-search-p2` / `search-ai-mode` / `home-discovery-window` / `search-palette-presentation` / `mobile-fix-1212` / `fullscan-a8-visit-reporting`（核对 A8 回到基线 6）
   - 若内存允许，复验 `command-pwa-a6-behavior` 与 `next build --webpack`
6. **推送并切换 PR base 到 `main`（必须等 `#1828` 合入后！）**
   ```powershell
   git -c http.sslVersion=tlsv1.2 push --force-with-lease github feat/search-merge-p3-1228
   gh pr edit 1834 --base main   # 或网页端将 Base 改为 main
   ```
7. **触发并核查真实 CI**：切 base 为 `main` 后，`.github/workflows/ci.yml` 才首次对 `#1834` 全量触发（此前 `base=feat/search-merge-1228` 只跑了 `label` 1 项）。逐项确认无新增红项后再报 merge-ready。
