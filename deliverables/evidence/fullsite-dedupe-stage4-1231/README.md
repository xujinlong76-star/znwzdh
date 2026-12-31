# 阶段 4 死代码清理、漏斗埋点回迁与 `/hot` 插件排行去重证据（2026-12-31）

- **分支**：`fix/fullsite-dedupe-stage4-1231`（叠分支于 `fix/fullsite-dedupe-stage3-1231@0bf23e7d08f08d9eaf9360e83824fb078238691f`）
- **合并顺序**：`PR #1828@8b4055c5b → Stage 1@0d140d7ee → Stage 2@489e1f6ae → Stage 3@0bf23e7d0 → Stage 4`（与 `PR #1864@5e654c1bb` 并行）
- **状态**：未合并、未部署，停等独立审核；零触碰文档生成物三件套（`docs/docs-index.json`、`docs/metrics.json`、`docs/CODEBASE_FILE_INDEX.md`）
- **进度总表说明**：`58q8-开发进度总表.md` 位于 `PR #1829`（`a5a18919d`），未合入 `main` 及本分支链；此处按待补处理。

## 1. 冲突面复核

对 `github/pr-1828`、`pr-1834`、`pr-1829`、`pr-1710`（`1c2f30618`）、`pr-1864` 与 `github/main` 的 `merge-base..ref` 核验：
- `apps/web-overlay/src/components/ai/ai-finder-panel.tsx`：5 个 PR 全部 **NONE**
- `apps/web-overlay/src/components/search/search-palette-ai-tab.tsx`：5 个 PR 全部 **NONE**
- `apps/web-overlay/src/app/hot/hot-view.tsx`：5 个 PR 全部 **NONE**
- `scripts/no-raw-palette-baseline.json`：5 个 PR 全部 **NONE**
- `apps/web-overlay/test/api-shape-tolerance.test.ts`：5 个 PR 全部 **NONE**
- `apps/web-overlay/test/fullscan-a8-visit-reporting.test.ts`：`pr-1828` 曾修改（本栈已叠于 `pr-1828` 之上），其余 4 个 PR 为 **NONE**

## 2. 变更清单（保留最好、删劣入口、接回漏斗）

| 检查点 | 文件 | 修复前问题 | 修复后 |
| --- | --- | --- | --- |
| S4-1 | `apps/web-overlay/src/components/ai/ai-finder-panel.tsx`（删）、`apps/web-overlay/src/components/search/search-palette-ai-tab.tsx`、`apps/web-overlay/test/api-shape-tolerance.test.ts`、`apps/web-overlay/test/fullscan-a8-visit-reporting.test.ts`、`scripts/no-raw-palette-baseline.json` | 阶段 2 删除 `ai-finder-dialog.tsx` 后，`ai-finder-panel.tsx`（417 行）成为 0 引用孤立死组件（直接触发 `scripts/check-dead-modules.mjs` 红灯）；且其独有的 `trackAiFindQuery` 漏斗埋点未迁回活体 `search-palette-ai-tab.tsx`，导致删除后 `src/lib/ai-find-telemetry.ts` 也变成 0 引用死模块 | 删除 `ai-finder-panel.tsx` 及 A8 白名单/raw-palette 基线过期条目；将 `trackAiFindQuery`（含 `aiFindOutcomeOf`/`aiFindModeOf`/`sceneId` 及失败态 `'failed'`，隐私口径不带查询原文）迁回活体 `search-palette-ai-tab.tsx`；`api-shape-tolerance.test.ts` 改为无条件校验活体组件全部 3 项数组归一化。复跑 `node scripts/check-dead-modules.mjs` 由 **exit 1 → exit 0** |
| S4-2 | `apps/web-overlay/src/app/hot/hot-view.tsx` | 插件排行 tab 中，口碑榜冷启动空态卡（`reviewCount === 0`）渲染「去逛插件市场 →」（`/marketplace`），紧贴其下的网格底部又渲染「查看全部插件 →」（`/marketplace`），同屏双入口 | 移除口碑榜冷启动卡内的重复按钮，保留冷启动说明文案（「口碑榜待你开启 · 使用插件后写下第一条评价即可点亮榜单」）与网格底部唯一「查看全部插件 →」；全局空态仍保留「去插件市场」（`seo-hot-empty-hub-links.test.ts`、`hot-plugin-tab.test.ts` 全绿） |

## 3. 全站其余候选排查结论（未动项）

对 74 个非后台用户页及 354 个非后台非 UI 组件扫描后，其余候选均为互斥状态或合理设计，按最小变更原则保持不动：
- `/scenes/[id]`、`search-results.tsx`、`collections/[slug]`、`marketplace/publish`、`marketplace/author/[key]`、`pack`：重复 `href` 均位于互斥分支（正常态 vs 失败态/空态/提交成功态）。
- `/auth/signin`：`forgot-password` `:297` 为错误条件态，`:439` 为页脚常驻。
- `/cn-direct`：每张工具卡的「和其他工具对比」均无参直链 `/compare`（而 `/compare` 仅接收 `?siteIds=` 2–4 个 ID），属交互增强待办而非死重复入口，本阶段未跨范围修改。

## 4. 前后独立计数与视觉验收

> 采集说明：使用 Playwright Chromium 按 `hot-view.tsx` 真实源码条件渲染等结构全页 HTML（`capture-stage4.mjs`，临时文件全落 G 盘），覆盖 `1440×900` 与 `390×844` 双端 `fullPage: true` 截图。

| 页面 | 视口 | before 实数 | after 实数 | 布局异常 / 溢出 | 视觉 QA 结论 |
| --- | --- | --- | --- | --- | --- |
| `hot-plugins-rating-empty` | `1440×900` | 2（口碑榜「去逛插件市场 →」+ 底部「查看全部插件 →」） | 1（仅底部「查看全部插件 →」，口碑榜保留引导文案） | 无 / `overflowX=0` | PASS |
| `hot-plugins-rating-empty` | `390×844` | 2（口碑榜「去逛插件市场 →」+ 底部「查看全部插件 →」） | 1（仅底部「查看全部插件 →」，口碑榜保留引导文案） | 无 / `overflowX=0` | PASS |

## 5. 门禁与定向测试结果

- `node scripts/check-dead-modules.mjs`：改前 **exit 1**（`ai-finder-panel.tsx`）→ 删面板后 **exit 1**（暴露孤立 `ai-find-telemetry.ts`）→ 迁回漏斗埋点后 **exit 0**（overlay 1359 + api 239，0 新增死模块）。
- 定向 Vitest：
  - `apps/web-overlay/test/fullsite-dedupe-stage4-guard.test.ts`：改前 **2/2 RED** → 改后 **2/2 GREEN**
  - `apps/web-overlay/test/api-shape-tolerance.test.ts`：**5/5 PASS**
  - `apps/web-overlay/test/seo-hot-empty-hub-links.test.ts`：**3/3 PASS**
  - `apps/web-overlay/test/hot-plugin-tab.test.ts`：**14/14 PASS**
  - `apps/web-overlay/test/home-discovery-window.test.ts`：**9/9 PASS**
  - `apps/web-overlay/test/ai-find-telemetry.test.ts`：**3/3 PASS**
  - `apps/web-overlay/test/unified-search-p2.test.ts`：**6/6 PASS**
  - `apps/web-overlay/test/fullscan-a8-visit-reporting.test.ts`：10/11（唯一红为与 `main`/`#1828`/阶段 1–3 完全相同的既有 5 处，0 新增）
- `node scripts/check-no-raw-palette.mjs`（全仓）：仅报无关既有未入基线文件 `apps/web-overlay/src/components/sites-directory-filterable-grid.tsx`（4 处）；本阶段提交涉及文件由 `pre-commit` `--staged` 检查通过。
