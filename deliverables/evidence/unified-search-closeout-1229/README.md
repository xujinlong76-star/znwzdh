# PR #1828 收口复核证据包（unified-search-closeout-1229）

- 分支：`feat/search-merge-1228`
- 绑定代码 SHA：`995c1cf63c0dfe3bbe02c433fcc7b552a23d5a64`（基于 `951e353a3`）
- 采集方式：**诚实分层**
  - 本目录 2 张截图为 `995c1cf63` **组件级零回环 Chrome 实拍**（`esbuild` + `renderToStaticMarkup` + Tailwind v4 `globals.css` 517,113B + 系统 Chrome 1920×1080 / 390×844），专门验证本轮修复点 `navigation-toolbar.tsx:349`（`max-w-[76px]` → `max-w-[96px]`）及 `HomeTaskCapsuleHub` 零搜索框。
  - **全站 Next.js 生产构建真栈截图**见同仓 `deliverables/evidence/unified-search-p1-1228/`（绑定 `0fb724998`）与 `deliverables/evidence/unified-search-p2-1228/`（绑定 `fc6c789fd`）；因本机当前可用物理内存仅 `2.42–5.16 GB / 15.90 GB`、Windows 阻断 `127.0.0.1` 回环 TCP 拦截 Turbopack、且 `next dev --webpack` 在 `/instrumentation` 存在存量 `node:crypto` 编译问题导致 `GET / 500`，本轮未强行重复全站 `next build`。

## 文件清单

- `01-closeout-1920-toolbar-hub.png` — 桌面 1920×1080：顶栏唯一搜索框（`name="q"` / `data-search-input` / `action="/search"`），任务胶囊区 `form=0` / `input=0`，`overflowX=-10`。
- `02-closeout-390-toolbar-brand.png` — 移动 390×844：品牌短名 `58q8导航` 完整展示（`max-w-[96px]`，实测 `59/59px`，`truncated: false`），顶栏紧凑可见唯一搜索框（`x=114, w=255`），`overflowX=0`。
- `metrics-closeout.json` — SSR 与 1920/390 DOM 实测指标（`ssrHasMaxW76px: false`、`ssrHasMaxW96px: true`、`visibleSearchInputCount: 1`）。

## 验证汇总

- 先红：`mobile-fix-1212` / `unified-search-singleton` / `fullscan-a8`（`VITEST_RED_EXIT=1`，3 failed / 28 passed）
- 转绿：16/16 套定向测试 `175/175 passed`（15 套 `165/165` + `command-pwa-a6-behavior` 预热后 `10/10`）；A8 降至 6 条（100% 回到 `fb588b6ee` 存量，`search-palette-task-tab.tsx:196` 清零）
- `check-file-line-ratchet.mjs`：20→19（`use-search-palette-controller.ts` `1759→1753`，净减 37 行）
- `check-frontend-typecheck.mjs`：0 错（`TSC_EXIT=0`）
- `eslint`（改动 4 文件）：0 错（`ESLINT_EXIT=0`，14 条存量 unused warning）
- `check-web-overlay.mjs --fix`：`9899/9899` 一致
