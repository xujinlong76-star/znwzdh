# A4 决策对比台真栈补证报告（`feat/compare-desk-a4-1226@dc157efe`）

- 结论：**ISSUES（不可视为通过；不可合并/部署）**
- 基准：`main@f8cbe58c7`
- 被测提交：`dc157efe0044fb8a1c110e465249c1ef62be146e`
- 工作树：`C:/Users/88/Desktop/web/wt-compare-desk-a4-1226`（隔离工作树，未改动主工作区、未修改任何业务源码、未触碰 CSP/A5 文件及 `docs/metrics.json`、未触碰 secrets）
- 冲突核查：相对 `main@f8cbe58c7`，A4（13 文件）与 CSP（`3c4af5fbb`）、A5（`77c15e805`）仅在生成物 `docs/metrics.json` 存在交集，业务源码零撞车。
- 环境说明：本机/沙箱阻断 `127.0.0.1` 回环 TCP（Turbopack 报 29 条 `connect ETIMEDOUT 127.0.0.1:*`，Node `fetch('http://127.0.0.1:18871/api/health')` 报 `ETIMEDOUT`）。按工单指引改用：
  1. `next build --webpack` 独立产物目录 `.next-a4-verify-wp`（`BUILD_WP_EXIT=0`，编译 6.2m + TS 4.6m 零错，完成后已清除 `apps/web/tsconfig.json` 自动插入行并移除临时构建目录）；
  2. 隔离 SQLite 库 `a4-test.db`（`seed-main.ts` 播种 1649 个真实基线站点、19 条生态平替关系，另注入 `cat-a4-empty-verify`、`a4-bare-alpha`、`a4-bare-beta`、`a4-broken-demo` 及 `a4-rel-1/2` 夹具）；
  3. 同进程真实 Fastify API（`buildServer(ctx)`，`apiApp.inject()`）+ 真实 Next.js 生产处理器（`nextApp.getRequestHandler()`，`globalThis.fetch` 仅将 `http://127.0.0.1:18871/*` 桥接到 `apiApp.inject()`）+ 真实无头 Chrome（Playwright `page.route` 将 `http://127.0.0.1:13241/api/hub/*` 还原 `/api` 前缀后注入 `apiApp.inject()`）。
- 边界说明：`apps/web/` 下 `next.config.js`、`src/app/page.tsx`、`src/lib/storage-adapter.ts` 存在 rebase 后遗留的已跟踪镜像漂移（非 A4 文件），本单保持不动；12 个 A4 文件在 `apps/web-overlay/` 与 `apps/web/` 逐文件 SHA-256 完全一致。

---

## 一、真栈实证发现的 2 处真实代码缺陷（阻断放行）

1. **缺陷 #1（所有 `/compare/desk` 请求误触发「降级提示」）：**
   - `apps/web-overlay/src/lib/server/compare-desk-loader.ts:251` 调用 `hubGet<HubSite[]>('/api/sites?status=active&limit=20', 300)`（无鉴权）；
   - `apps/api/src/routes/sites.ts:57` 定义 `app.get("/api/sites", { config: { scope: "read", ... } })`，在生产鉴权模式下固定返回 **HTTP 401**；
   - 实测 5 组 SSR 全部记录 `"GET /api/sites?status=active&limit=20 -> 401"`，导致 `loadCompareDeskSuggestionsWithMeta` 恒置 `hubDegraded = true`，即使被请求的站点全部 `200`，页面仍渲染黄色横幅 `降级提示：中枢接口暂不可达或未同步，部分站点/建议已回退本地 navigation.json 种子快照。`

2. **缺陷 #2（真实平替关系因缺 `rel.site` 被误标「种子候选 · 待核验」且无法过滤失效目标）：**
   - `apps/api/src/routes/relations.ts` 的 `GET /api/sites/:id/relations` 返回扁平关系对象（含 `targetSiteId/targetTitle/targetUrl/targetSlug/targetToolFacts`），**不含嵌套 `rel.site` 字段**（已通过 `apiApp.inject` 原文证实）；
   - `apps/web-overlay/src/lib/compare-desk.ts:470,479-480` 依赖 `rel.site` 判定 `isCandidateBrokenOrHidden(rel.site)`、`statusVerified: rel.site?.status === 'active'` 及 `reachabilityVerified: hasUsableCarryoverTarget(rel.site ? [rel.site] : [], nowMs)`；
   - 结果在 Journey 3 中，明明在隔离库内为 `status='active'` 且有近 2 天 `HTTP 200` 巡检记录的 `YouTube` 仍被标为 `种子候选 · 待核验`，横幅文案误称「含 2 个种子快照候选，未实时核验存活/失效状态；所列平替暂缺近 7 天可达记录，请自行核实当前状态」。

3. **构建警告（Turbopack 动态 fs tracing）：**
   - Turbopack 构建报错前打印 2 条警告：`compare-desk-loader.ts:76`（`statSync`）与 `:80`（`readFileSync`）触发 `Dynamic filesystem access causes tracing of the whole project`，导致 `layout-thumbnail.css` 等无关文件进入 Server Component trace。

---

## 二、隔离真栈三旅程 SSR 与交互日志

| 用例 | 路径 | HTTP | SSR耗时 | HTML(raw/gz) | `<table>` | 关键结果 |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| Journey 1 (`j1-bare`) | `/compare/desk?sites=a4-bare-alpha,a4-bare-beta` | 200 | 2598ms | 124,218 B / 17,031 B | true | 前 5 维（免费口径/注册/中文/存活/子站数）10/10 格均为 `暂无证据`；第 6 维因测试夹具将两站置于同一空类目 `cat-a4-empty-verify`，合法互列 `同分类推荐`（非 A4 缺陷）。**但因缺陷 #1 出现误报「降级提示」横幅。** |
| Journey 1b (`j1b-real`) | `/compare/desk?sites=chatgpt,deepseek` | 200 | 169ms | 126,929 B / 17,160 B | true | 正常渲染真实种子差异（免费增值 vs 完全免费、中文友好、1 个直达子站、平替关系），6/12 格 `暂无证据`，同样受缺陷 #1 误报 `401`。 |
| Journey 2 (`j2-toomany`) | `/compare/desk?sites=chatgpt,deepseek,vercel,claude,unsplash` | 200 | 77ms | 65,360 B / 11,773 B | **false** | 明确拒绝渲染对比表，点名超限引用 `unsplash`（`已拒绝渲染对比表：请求站点数超过 4 站上限`）。 |
| Journey 3 (`j3-broken`) | `/compare/desk?sites=a4-broken-demo,chatgpt` | 200 | 172ms | 137,447 B / 18,416 B | true | 显示 `A4失效测试站 已失效，已自动给出平替`、触发原因 `HTTP 404`、4 个候选与 `查看历史网页快照` 链接；存活行显示 `已失效（HTTP 404）`。**但因缺陷 #2 将真实 `YouTube` 平替误标为 `种子候选 · 待核验`。** |
| Bonus (`j4-dedupe`) | `/compare/desk?sites=chatgpt,nav-da02af4f6414,deepseek` | 200 | 126ms | 127,629 B / 17,295 B | true | 提示 `已合并指向同一站点的重复引用`，未误报未找到。 |

- SEO/安全头：全部 5 组均为 `noindex, follow`、`canonical="/compare/desk"`、CSP 头在位。
- 客户端检索联动（修正代理路径还原 `/api` 前缀后）：`/api/hub/search?q=cursor&status=active&limit=8` → `/api/search` 返回 `HTTP 200`（3,568 B），`hasResultHeading=true`、`hasCursor=true`；favicon 代理 `/api/hub/assets/icon` 返回 `HTTP 200`（580 B）。
- 详情页最小接入（`/site/chatgpt`）：
  - 1920px：`加入对比` 94×36px，点击后出现 `去对比台`（74×36px，`href=/compare/desk?sites=chatgpt`）；
  - 390px：`加入对比` 94×44px，点击后出现 `去对比台`（74×44px，`href=/compare/desk?sites=chatgpt`）。

---

## 三、1920 / 390 度量与视觉审阅

所有 10 次浏览器渲染（`j1-bare` / `j1b-real` / `j2-toomany` / `j3-broken` / `j4-dedupe` × `1920×1080` & `390×844`）：
- `HTTP`：全部 `200`
- `consoleErrors`：`0`
- `pageErrors`：`0`
- `sameOriginErrors`：`0`
- `overflowX`：全部 `-10`（1920: `scrollWidth=1910/1920`；390: `scrollWidth=380/390`），**零横向溢出**
- `brokenImagesVisible`：全部 `0`（`brokenImagesAll` 3–5 项均为隐藏布局元素：空 `src` 占位及隐藏响应式重复 `<img src="/brand-icons/chatgpt.svg">`）
- `smallButtons`：
  - A4 自有控件（`CompareDeskControls` / `CompareDeskView` / 失效横幅）：`<44px = 0`，`<24px = 0`（1920/390 全过）；
  - `<main>` 内共 22 个 `<44px`（`<24px = 0`），经逐项核实全部来自共用 `Breadcrumbs`（`首页` 24×24、`横向对比` 48×24）与渲染在 `<Container as="main">` 内的共用 `Footer`（20 项，高 36px）。
- 视觉审阅子代理要点（8 张截图文字化报告，原始 PNG 保留在会话 scratch 目录未入库）：
  - 整体排版整齐、390px 单列卡片堆叠清晰、无横向截断、无可见坏图；
  - `j3-broken` 红色横幅因缺陷 #2 与测试备注文案产生直接矛盾；`2026/12/26`（横幅）与 `2026-12-26`（表格）日期格式不一致；
  - `j2-toomany` 标签显示原始小写 slug（如 `unsplash`），且上方内联红字与下方红框重复报错；
  - 空证据格文案 `来源：站内暂无记录 · 站内暂无真实字段，不推测不打分` 重复出现「站内暂无」；
  - 390px `fullPage: true` 截图中底部 `position: fixed` 导航栏在首屏高度处遮挡中段横幅（典型 fullPage 截图伪影，后续需滚动复测）；
  - 核实源代码 `compare-desk-view.tsx:376`：底栏按钮恒为 `前往收藏横向对比`（非响应式差异）。

---

## 四、Payload 增量与分包泄露审计（webpack `.next-a4-verify-wp`）

> 说明：因沙箱阻断回环 TCP，无法生成 Turbopack manifest；以下为 webpack 生产构建确定性清单数据（含 `build-manifest.json` `rootMainFiles` + `page_client-reference-manifest.js`），与 `scripts/bundle-budget.json` 的 Turbopack 口径不可直接混比，专用于同构对比 `/compare/desk` vs `/compare` 与泄露判定。

- 总客户端 JS chunk 数：`680`
- `/compare/desk` 初始 JS：`1,669,484 B` raw / `540,401 B` gz（56 chunks）
- `/compare` 初始 JS：`1,658,501 B` raw / `535,804 B` gz（53 chunks）
- **增量（`/compare/desk` − `/compare`）：`+10,983 B` raw / `+4,597 B` gz（+3 chunks）**
- 懒加载控件独立分包：
  - `CompareDeskControlsLazy` 壳：`static/chunks/app/compare/desk/page-7a626e2a8f6be02f.js`（`3,793 B` raw / `1,637 B` gz，`inDeskInit: true`）
  - `CompareDeskControls` 异步体：`static/chunks/37642.497c2d380b1f67e0.js`（`22,043 B` raw / `8,188 B` gz，`inDeskInit: false`，`inCompareInit: false`，`inSiteInit: false`）
- `/site/[id]` 初始 JS：`1,742,886 B` raw / `561,660 B` gz（58 chunks）；`CompareDeskDetailButton` 所在 `app/site/[id]/page-29370a250dbec258.js` 实测 `hasRefsMsg: true`, `hasNoEv: false`, `hasCurated: false`，确认仅拖入轻量 `compare-desk-refs.ts`。
- 服务端模块/数据零泄露扫描（`static/chunks/` 全量 680 块）：
  - `暂无证据`：`[]`
  - `子站种子清单`：`[]`
  - `官网核验（tool-facts）`：`[]`
  - `种子快照（无实时存活数据）`：`[]`
  - `已失效，已自动给出平替`：`[]`
  - （注：`nav-13c7322f7903` 仅命中无关旧异步块 `68416.c6cb3b7e1a5a81f1.js`，`inDeskInit/inCompareInit/inSiteInit` 全为 `false`。）

---

## 五、定向 Vitest（28 例）与官方 Typecheck 实跑输出

1. `pnpm exec vitest run apps/web/test/compare-desk-a4.test.ts --reporter=verbose`（cwd: `wt-compare-desk-a4-1226`）：
   - `Test Files  1 passed (1)`
   - `Tests  28 passed (28)`
   - `Duration  805ms`
   - `VITEST_EXIT=0`
   - （注：首轮误用 `apps/web-overlay/test/compare-desk-a4.test.ts` 未匹配 include 规则，按镜像规则改为 `apps/web/test/compare-desk-a4.test.ts` 后通过；两边文件 SHA-256 相同。）
2. `node scripts/typecheck.mjs`（cwd: `wt-compare-desk-a4-1226`）：
   - `[typecheck] 通过：6 个包（45.9s，TypeScript 7.1.2 native）`
   - 覆盖：`@navhub/ai`, `@navhub/api`, `@navhub/core`, `@navhub/mcp`, `@navhub/mcp-app`, `@navhub/store`；exit 0。
3. `node scripts/check-frontend-typecheck.mjs`（cwd: `wt-compare-desk-a4-1226`）：
   - `[frontend-typecheck] ✅ 前端 tsc 通过：错误 0 个（阈值 0）`；exit 0。
4. `node scripts/check-web-overlay.mjs`（cwd: `wt-compare-desk-a4-1226`）：
   - exit 1；3 处非 A4 文件内容漂移（`next.config.js`、`src/app/page.tsx`、`src/lib/storage-adapter.ts`，均系已跟踪的 rebase 遗留），A4 的 12 个文件全部 `MATCH`。
5. `node node_modules/next/dist/bin/next build --webpack`（`NEXT_DIST_DIR=.next-a4-verify-wp`）：
   - `Compiled successfully in 6.2min`
   - `Finished TypeScript in 4.6min`
   - `Generating static pages using 2 workers (192/192)`
   - `BUILD_WP_EXIT=0`
