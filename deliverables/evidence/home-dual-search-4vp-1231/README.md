# 首页双搜索合并修复与四视口单一搜索窗证据包（home-dual-search-4vp-1231）

- **分支**：`fix/home-dual-search-closeout-1231`（**叠分支**基于 `PR #1828` `feat/search-merge-1228@8b4055c5b`，已对齐 `github/main@4c5dff766`）
- **状态**：**未合并、未部署，停等独立审核**
- **对比基线（旧双搜索代码）**：`github/main@4c5dff7663c49340046406995b10e3bcc6296c4f`
- **合并依赖顺序**：`PR #1828 (feat/search-merge-1228)` → `fix/home-dual-search-closeout-1231`（本单）；与 `PR #1864 (feat/dedupe-features-1229@5e654c1bb)` 及 `PR #1834 (feat/search-merge-p3-1228@4f1a51c0d)` **业务源码 0 冲突**。

> **采集方式诚实说明**：`before/` 与 `after/` 共 8 张整页 PNG 为 **Playwright Chromium 零回环组件级整页实拍**（`esbuild` + `react-dom/server renderToStaticMarkup` + 完整 preflight/响应式 CSS + `page.setViewportSize` + `fullPage: true`，无 Windows 最小窗口宽裁切）。因本机 C 盘余 7.81 GB（<15 GB 禁重构建）且可用物理内存仅 1.00 GB / 15.90 GB，未启 Next 全站生产构建；完整 Next 真栈历史证据见 PR `#1828` 内 `deliverables/evidence/unified-search-p{1,2}-1228/`。

## 1. 冲突面核对（#1828 / #1864 / #1834）

| PR / 分支 | 与本单改动交集 | 处置 |
| :--- | :--- | :--- |
| `PR #1828` (`feat/search-merge-1228@8b4055c5b`) | `apps/web-overlay/test/task-intel-a1.test.ts`、`CHANGELOG.md`（本单叠于 `#1828` 之上，无分叉冲突） | **不重造轮子**：复用 `#1828` 已完成的阶段 1+2 合并，补删遗留死代码 `task-intel-bar.tsx` 及 `navigation-content-lazy.tsx` 死导出，补四视口守卫与整页对照证据 |
| `PR #1864` (`feat/dedupe-features-1229@5e654c1bb`) | 仅 `CHANGELOG.md`（业务源码 **0 文件重叠**） | 与本单互不冲突，可并行/按序合入 |
| `PR #1834` (`feat/search-merge-p3-1228@4f1a51c0d`) | 仅 `CHANGELOG.md`（未改 `task-intel-bar.tsx` / `navigation-content-lazy.tsx` / `task-intel-a1.test.ts`） | 业务源码 **0 文件重叠** |

## 2. 独立 DOM 搜索入口计数（`metrics-before.json` vs `metrics-after.json`）

| 视口 | BEFORE (`main@4c5dff766`) 可见搜索框 / 表单 | AFTER (叠 `#1828` + 本单) 可见搜索框 / 表单 | `overflowX` | `consoleErrors` |
| :--- | :--- | :--- | ---: | ---: |
| `1920×1080` | **3 / 2**（顶栏 + `TaskIntelBar` + `HomeTaskCapsuleHub`） | **1 / 1**（仅顶栏 `data-search-input`，`x=61, y=17, w=834`） | `0` | `0` |
| `1440×900` | **3 / 2**（顶栏 + `TaskIntelBar` + `HomeTaskCapsuleHub`） | **1 / 1**（仅顶栏 `data-search-input`，`x=61, y=17, w=834`） | `0` | `0` |
| `768×1024` | **3 / 2**（顶栏 + `TaskIntelBar` + `HomeTaskCapsuleHub`） | **1 / 1**（仅顶栏 `data-search-input`，`x=61, y=17, w=530`） | `0` | `0` |
| `390×844` | **2 / 1**（`TaskIntelBar` + `HomeTaskCapsuleHub`；顶栏折叠为图标钮） | **1 / 1**（仅顶栏 `data-search-input`，`x=118, y=13, w=251`） | `0` | `0` |

## 3. 守卫先红后绿证伪记录

- **对 `github/main@4c5dff766` 旧代码证伪**：`home-single-search-4vp.test.ts` → `4 failed (4)`（`RED_ON_MAIN_EXIT=1`）：
  1. `navigation-content.tsx` 仍挂载 `<TaskIntelBar`；
  2. `HomeTaskCapsuleHub` SSR 仍含 `<form` / `<input` / `home-task-search-form`；
  3. `navigation-toolbar.tsx` 缺 `data-search-input` 且移动端折叠隐藏；
  4. `navigation-content.tsx` 仍挂载 `<AiFinderDialog`。
- **对 `PR #1828@90ea6fba5` 清理前证伪**：`home-single-search-4vp.test.ts` → `1 failed | 3 passed (4)`（`RED_ON_1828_EXIT=1`），精准命中 `navigation-content-lazy.tsx:168` 死导出 `TaskIntelBar` 与残留 `task-intel-bar.tsx`。
- **本单清理后**：删除 `apps/web-overlay/src/components/task-intel-bar.tsx`（344 行，实测 `fullscan-a8` 违例由 `main` 7 条 / `#1828` 6 条降至 **`5` 条**，清零 `:281`）与 `navigation-content-lazy.tsx` 死导出，更新 `task-intel-a1.test.ts` 指向 `search-palette-task-tab.tsx`。

## 4. 独立视觉审阅（只读子代理核对 4 对 8 张整页 PNG）

| 视口 | 修复前可见搜索框 | 修复后可见搜索框 | 排版异常 | 结论 |
| :--- | :--- | :--- | :--- | :--- |
| `1920×1080` | 3（顶栏 + 「58q8 任务直达」+ 「想办什么事」） | **1**（仅顶栏） | 无 | **PASS** |
| `1440×900` | 3（顶栏 + 「58q8 任务直达」+ 「想办什么事」） | **1**（仅顶栏） | 无 | **PASS** |
| `768×1024` | 3（顶栏 + 「58q8 任务直达」+ 「想办什么事」） | **1**（仅顶栏） | 无 | **PASS** |
| `390×844` | 2 + 1 折叠放大镜图标（正文「找免费A」占位截断） | **1**（仅顶栏展开输入框） | 无新增（副标题单行省略与修复前一致） | **PASS** |

## 5. 存量说明

- `58q8-开发进度总表.md` 在仓内未检出（标未证实）；状态同步记入 `CHANGELOG.md`（标注未合并未部署）。
- 严格遵循方案 B2：本分支不带 `docs/docs-index.json`、`docs/metrics.json`、`docs/CODEBASE_FILE_INDEX.md`。
