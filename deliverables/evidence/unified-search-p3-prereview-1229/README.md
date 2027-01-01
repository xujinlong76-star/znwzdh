# PR #1834 预审准备证据包（unified-search-p3-prereview-1229）

- **分支**：`feat/search-merge-p3-1228`（base `feat/search-merge-1228@951e353a3`，**当前未改 base、未合并、未部署**）
- **原始代码 SHA**：`d0664575e7a41ef1aaf4ab5cccf0dc8da202d4bf`（预审修复 `search-ai-mode.test.ts` 并补录本证据与文档）
- **采集方式**：**组件级零回环实拍**（`esbuild` + `renderToStaticMarkup` + `@tailwindcss/postcss` 编译真实 `apps/web/src/styles/globals.css` 516,344B + 系统 Chrome `--headless=new` + 精确 `1920×1080` / `390×844` `iframe` `file://` 加载 + 像素裁剪；因本机当前可用内存仅 `0.37–0.44 GB / 15.90 GB`，未重复全站 `next build`）。全站 Next.js 生产构建真栈截图见同仓 `deliverables/evidence/unified-search-p{1,2}-1228/`（分别绑定 `0fb724998` / `fc6c789fd`）。

## 文件清单

- `01-p3-1920-toolbar-hub.png` — 精确 `1920×1080` 桌面视口：顶栏唯一搜索框（`type="search" name="q" data-search-input action="/search"`），任务胶囊区 `form=0 / input=0 / tabs=11`，`overflowX=-10`。
- `02-p3-390-toolbar-brand.png` — 精确 `390×844` 移动视口：顶栏唯一紧凑搜索框（`x=114, y=13, w=245, h=23`），左侧品牌短名 `58q8导航` 实测 `59/59px`（`truncated: false`；注：当前基座 `951e353a3` 类名仍为 `max-w-[76px]`，变基到 `#1828@752d50088` 后自动升为 `max-w-[96px]`），任务胶囊区 `form=0 / input=0 / tabs=11`，`overflowX=-10`。
- `metrics-p3.json` — 精确视口 DOM 探针与 SSR 标志实测结果。
- `REBASE-CHECKLIST.md` — `#1828` 合入 `main` 后的冲突预判矩阵与标准变基操作清单。

## 重复任务目录拆分保真与收敛证据

- **无损拆分校验**（对比 `951e353a3:apps/web-overlay/src/lib/task-intel/catalog.ts` 与当前分片）：
  - 行数：`catalog.ts` `2381 → 35`、`catalog-types.ts` `41`、`catalog-part-a.ts` `799`、`catalog-part-b.ts` `814`、`catalog-part-c.ts` `745`（全部 ≤ 1000 行棘轮阈值）。
  - `use-search-palette-controller.ts` `1790 → 1735`（另拆 `use-search-palette-discovery.ts` `122` 行；注：`#1828@752d50088` 为 `1753` 行）。
  - JSON 深比较：`77` 条（A:26 / B:26 / C:25），`deepExactJsonEqual: true`，`uniqueIds: 77`，`uniqueHrefs: 77`。
- **与 `HOME_TASK_CAPSULES` 重合实测**：
  - `HOME_TASK_CAPSULES` 含 `59` 条 `/site/*` 引用（去重 `50` 条）。
  - 命中 `getTaskCatalogSiteByHref`：`49` 条（去重 `40` 条）；未在 `TASK_INTEL_CATALOG` 中的 `10` 条：`/site/{wenxiaobai,baidu-27,work,zhipuai,picwish,icons8-background-remover,aippt-4,baidu-34,claude-code,kimi-code}`。
  - 49 条重合字段差异：`titleDiffs: 0`、`hostDiffs: 0`、**`iconDiffs: 1`**（`/site/zhongguozhengfuwang`：胶囊 `/brand-icons/gov-cn.png` vs 目录 `/brand-icons/gov-emblem-cn.png`）。
  - **诚实说明**：`home-task-capsules.ts` 尚未在运行时 `import` 调用 `getTaskCatalogSiteByHref`；本 PR 交付的是目录无损拆片、单点索引 API（`TASK_INTEL_CATALOG_BY_HREF` / `getTaskCatalogSiteByHref`）与重合守卫测试，运行时切换与那 1 处图标口径统一留待后续小单。
