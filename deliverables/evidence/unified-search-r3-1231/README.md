# PR #1828 Round 3 复核证据包（unified-search-r3-1231）

- 分支：`feat/search-merge-1228`
- 基线：`github/main@4c5dff7663c49340046406995b10e3bcc6296c4f`（含 `#1854`、`#1865`、`#1866`、`#1867` 及三件套 regen）
- 绑定代码 SHA：`129313d7d8c36b65a8cb9734c08e392cc3286218`（已含 `90ea6fba5` `search-suggestions.ts` 历史建议超限去重修复，零业务代码变更于首屏 SSR 布局）
- 采集方式（**诚实分层**）：
  - 本目录 6 张截图（`desktop-1920` / `desktop-1366` / `mobile-390` 各含 `fold` 与 `full`）为 `129313d7d` **组件级零回环 Chrome 实拍**（`esbuild` + `renderToStaticMarkup` + Tailwind v4 `globals.css` + 系统 Chrome，显式 `window.scrollTo({ top: 0, behavior: 'instant' })`）。本机可用物理内存仅 `0.72–1.91 GB / 15.90 GB`（`C:` 盘 `7.82 GB`），未强行重复全站 `next build --webpack`。
  - **全站 Next.js 生产构建真栈截图**见仓库 `deliverables/evidence/unified-search-p1-1228/`（`0fb724998`）、`deliverables/evidence/unified-search-p2-1228/`（`fc6c789fd`）与本地 `G:/tmp-ci-triage-1230/screenshots-1828/`（`752d50088`，三档整页/首屏 DOM 与独立视觉子代理双签 `visibleSearchInputCount=1`）。
  - **查明 `screenshots-1828` `mobile-390` 顶栏遮挡主标题根因**：`apps/web-overlay/src/styles/globals.css:696` 全局 `@apply scroll-smooth;`，旧抓图脚本滚动到底后 `window.scrollTo(0, 0)` 仅等 `400ms` 未完成平滑回顶，导致抓图落在中途、`sticky top-0` 顶栏压住标题。本目录采用 `behavior: 'instant'` 实测三档均 **`headingOccludedByHeader: false`**（`1920/1366`: `headerBottom=57, taskHeadingTop=90`；`390`: `headerBottom=101, taskHeadingTop=130`）。
  - 注：`BriefIsland` 在 SSR 初始态未挂 `data-testid="brief-island"`（`briefIslandRendered: false`），其零搜索入口由 `unified-search-singleton.test.ts` 源码守卫覆盖。

## 文件清单
- `desktop-1920-fold.png` / `desktop-1920-full.png` — `visibleSearchInputCount=1`, `bodySearchInputCount=0`, `overflowX=-10`, `occluded=false`
- `desktop-1366-fold.png` / `desktop-1366-full.png` — `visibleSearchInputCount=1`, `bodySearchInputCount=0`, `overflowX=-10`, `occluded=false`
- `mobile-390-fold.png` / `mobile-390-full.png` — `visibleSearchInputCount=1`, `bodySearchInputCount=0`, `overflowX=0`, `brandInfo="58q8导航" (59/59px, truncated=false)`, `occluded=false`
- `metrics-r3-1231.json` — 全部 DOM 实测数值
- `MERGE-CHECKLIST.md` — PR `#1828` 合并前清单（未合并未部署）
