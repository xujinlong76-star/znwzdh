# PR #1829 详情页子站生态增强 · 收口核验报告（2026-12-29）

- 分支：`feat/detail-subsites-enhance-1229`（基底 `github/main@fb588b6eeb2f698e483ea2185749cbc67feaae36`，交接起点 `1a7ef94a2`）
- 范围：只推 `feat/detail-subsites-enhance-1229` 更新 PR #1829；不合并、不部署、不跳门禁、不 force-push、不推 main。

## 1. CI 红项逐项定性（`1a7ef94a2` Run `52432111558` / `52432111500` vs `main@fb588b6ee`）

| 检查项 / Job | 状态 | 归属 | 证据与处置 |
|---|---|---|---|
| `门禁接线（boundaries / 文档生成物）` · `file-line-ratchet` | failure | 存量 | 19 文件超基线（`apps/api/src/routes/sites.ts`、`task-intel/catalog.ts` 等），**不含本分支任何文件**；`site-detail-view.tsx` 实测 `1768 <= 1769`（低于基线）。 |
| `门禁接线（boundaries / 文档生成物）` · `跨生成物一致性` (`--source-only`) | failure | **混合（含分支引入）** | `packages/store/migration-source-manifest.json` 漂移：`dialect.ts` 为**本分支引入**（`base=50242c24bded` → `head=266c21c12e90`）；`driver.ts` 为**基线存量**（`expected=76dc90475d59`，`base=head=5eb56fafa4eb`）。**已修复**：重签 manifest，`--source-only` `EXIT=0`（28 文件 / 41 迁移 / 69 check 脚本）。 |
| `门禁接线` · 本地 `FILE_INDEX` 全量比对 | 本地 drift | 混合（PR 门禁不判） | `main@fb588b6ee` 实测 12811 vs `FILE_INDEX` 12755（存量 +56）；本分支新增文件后由 post-merge `regen` 统一重出。 |
| `前端门禁（Web typecheck / lint / build）` | failure | 存量 | `tsc --noEmit`、`eslint`、`check-no-explicit-any` 均过；停在 `check-no-raw-palette.mjs` 报错 `apps/web-overlay/src/components/sites-directory-filterable-grid.tsx`（4 处 raw palette，本分支未改）。 |
| `覆盖率门禁` · `apps/web/test/en-html-lang-changelog-1224.test.ts` & `SQLite 分片 3/3` | failure | **分支引入** | 本分支新增 `2026-12-29` 1 条「进行中」changelog，使 `pending` 由基线 `34` 增至 `35`。**已修复**：双镜像 R7 更新为 `35/0/35`，复跑 11/11 通过。 |
| `覆盖率门禁` · 其余 34/35 失败测试文件（含 `check-coverage.mjs` 阈值本身已 PASS） | failure | 存量 | `brand-58q8-guard` / `content-json-strict`（`changelog.json`）、`field-names` / `og-metadata`（`changelog/page.tsx`）、`site-detail-404` / `knn-detail-link-guard`（基线已改用 `siteDetailPath(s)` 与 `key={site?.id ?? safeId}`）、`keyboard-activation`（基线 `site-sub-links.tsx:490` 已有 `sl-backdrop onClick`）、`fullscan-l-residuals`（基线 `site-sub-links.tsx` 已有 `headerOrder`）、`mock-hygiene`（`opensearch.test.ts`）、`copilot-*` / `hot-*` / `marketplace-filters` / `tw-source-coverage` 等均未由本分支引入。 |
| `SQLite 分片 1/3`（16 文件失败）、`分片 3/3`（除上述 changelog 计数外 7 文件失败） | failure | 存量 | 与覆盖率全量失败清单一致。 |
| `SQLite 分片 2/3` | cancelled | 基础设施 | `actions/checkout` 达 20m 上限被取消（runner 超时）。 |
| `响应式布局验收（PR 档：390 + 1366）` | failure | 存量 | 报首页 `Route "/": Next.js encountered URL data in generateViewport()` 与 `390x844 首屏完整可见卡片仅 0 张`（`main` 夜间 Run `52300013027` 亦红）。 |
| `线上 ISR 抽查（CI 内自建预览）` | failure | 存量 | `sitemap 120s 内没有 /site/* 条目（当前 18）` 及预渲染 `headers()` / `"use cache"` 错误。 |
| `浏览器 E2E 自动化测试（Playwright 8 分片）` | failure | 基础设施 | 采样分片 4/8、8/8 均死于 `[WebServer] FATAL ERROR: JavaScript heap out of memory`。 |
| `E2E (desktop-chromium)` / `E2E (mobile-narrow)` | failure | 存量 | `e2e/diy-layout.spec.ts` 失败（`main@fb588b6ee` Run `52324027892` 亦红）。 |
| `CI 整体通过` | failure | 聚合门 | 汇总前述存量/超时红项。 |
| `跨方言测试（PG）` / `依赖审计` / `MCP HTTP 冒烟` / `覆盖层规范` / `CodeQL` / `镜像构建冒烟` / `label` / `links-pr` | success | 通过 | — |

## 2. 谷歌样板桌面 + 移动截图与交互修复

> 说明：本机 loopback TCP（`127.0.0.1` 与 `::1`）均 `ETIMEDOUT`（环境网络策略限制，未绕过），截图由 `esbuild@0.28.2 + @tailwindcss/postcss@4.3.5 + React 19` 编译**真实** `site-sub-links.tsx` + `globals.css` + `GOOGLE_SUB_LINKS`（89 条）+ 真实本地 `/brand-icons/*`（65 张）经 Playwright `page.route()` 内存拦截在 Chrome 实拍；上下页壳与区块为同结构夹具，非 Next.js SSR 整页。

### 截图清单（`deliverables/evidence/detail-subsites-enhance-1229/screenshots/`）
- `desktop-1366-top12.png`（Top 12 折叠态，实露 12 卡，4 列×3 行）
- `desktop-1366-hover.png`（Gmail 悬停 Popover 详情弹窗）
- `desktop-1366-expanded.png`（展开态：默认展开 `常用 8` + `办公与创作 16` = 24 卡 + 速搜框）
- `desktop-1366-category.png`（点击 `AI与研究 10` 后锚点定位，无残留 hover 描边）
- `desktop-1366-all-open.png`（全部 9 组 89 卡展开，顶部含高亮 `AI与研究 10` 胶囊，65/65 本地真标 `naturalWidth > 0`）
- `desktop-1366-fullpage.png`（全页融合与跨区块去重展示）
- `mobile-390-top12.png`（390×844 横滑 Top 12，无横向溢出，`.sl-pill` 高 44px）
- `mobile-390-hover-sheet.png`（触摸点击底部 Sheet，焦点移入 + 3 次 Tab 不逃逸 + Esc 焦点归还触发卡）
- `mobile-390-expanded.png`（修复后：`办公与创作 16 个 ▸` 与 0 卡一致，首击即 `aria-expanded="true"` 展开 16 卡）
- `mobile-390-category.png`（`AI与研究 10 个 ▾` 展开 10 卡，`.sl-gb` 高 44px，`data-host` 间距 `mt-1.5`）

### 实拍发现并当场修复的真实缺陷
1. **[高]** 移动端 `<=639px` 第二组 `办公与创作` 因 `.sl-mc` 纯 CSS 隐藏卡片但 `openGroups` 仍为 `true`，导致显示 `▾` 却 0 张卡且首击收起（需点两次才能展开）。已在 `site-sub-links.tsx` 双镜像增加水合后 `matchMedia('(max-width: 639px)')` 同步逻辑并补回归测试，复拍与 QA 复检通过。
2. **[中/低]** 移动端说明与 `data-host` 间距偏紧，`globals.css` 双镜像 `mt-1` → `mt-1.5`，QA 复检确认改善。

## 3. 同屏重复入口逐项盘点（`site-detail-view.tsx` + DOM 实测）

| 区块 | URL 去重机制 | 实测结果 |
|---|---|---|
| `SiteSubLinks`（旗下产品与服务） | `directSubLinks(actions, { selfUrl: site.url, excludeUrls })` + `subLinkUrlKey` | 89/89 唯一，站内重复 `0`，母站自链 `google.com` 为 `false` |
| `alternatives`（平替区） | 竞品关系（通常与母站子站不重叠） | 仅保留 `DuckDuckGo`（未与子站重叠） |
| `ecosystemRelations`（生态搭配区） | `dedupeSitesAgainstUrls(..., subLinkUrlKeys)` | 重叠夹具 `cloud.google.com` 已剔除，仅留 `OpenStreetMap` |
| `relatedCandidates`（同分类站点） | `dedupeSitesAgainstUrls(relatedCandidates, subLinkUrlKeys)` + 标注「已去重 N 项」 | 重叠夹具 `maps.google.com` 已剔除，显示「已去重 1 项」 |
| `similar`（KNN 向量推荐） | `dedupeSitesAgainstUrls(similar, mergeUrlKeys(subLinkUrlKeys, visibleRelatedCandidates, alternatives, ecosystemRelations))` | 重叠夹具 `Bing` / `Maps` 已剔除，仅留 `Kagi Search` |
| 视频教程检索入口（无匹配视频空态） | 移除重复空态横幅，仅保留唯一 `/videos?q=...` 入口 | `videoSearchBannerCount = 1` |
| 跨区与 `SiteSubLinks` 交集 | 自动归一化比对 | `crossSectionOverlapsWithSubLinks = []`（0 重叠） |

## 4. 子站数据 204 条来源核验摘要

详见同目录 `sublinks-sources-204.md` 与 `sublinks-sources-204.json`（严格 TLS 负对照 `self-signed.badssl.com` 拒于 `DEPTH_ZERO_SELF_SIGNED_CERT`；204/204 无站内重复、无死链/伪造域名；147/204 本地品牌标实盘 0 缺失、SHA-256 0 碰撞；零第三方 favicon 服务；零编造 popularity 分）。

- **已核验 200**：**191 条**（直接 200 含正文标题 129、SPA/空标题 37、官方登录跳转 24、串行复测 1）
- **待核（风控/反爬/跳转/417）**：**13 条**（302 跳转/风控 4：`admin`/`gemini`/`myseller-tmall`/`xinpin-tmall`；429 限流 2：`scholar`/`images`；403 反爬 3：`books`/`tieba`/`sora`；HTTP 417 2：`outlook`/`todo`；200 反爬拦截页 2：`microsoft-365`/`onedrive`）

## 5. 非阻塞遗留 / 后续建议
- 宿主 loopback TCP 受限，待 CI 或允许 loopback 的环境补拍完整 Next.js SSR `/site/google` 整页截图（并复核 `13` 条风控/反爬待核 URL 的浏览器可达性）。
- 6 处桌面 4 列长中英混排标题出现单字孤行（`Gmail 档`、`Admin 台`、`Dataset Search 索`、`Developers 者`、`Studio 台`、`Merchant Center 心`），及移动端横滑条/胶囊右缘渐隐提示，属非阻塞体验微调，后续单独迭代。
- `main` 存量 CI 红项（`file-line-ratchet` 19 项、`raw-palette` `sites-directory-filterable-grid.tsx`、34 个存量测试文件、`E2E` OOM、`responsive`、`ISR`）需主线/专门工单治理，不混入本 PR。

## 6. 2026-12-30 线程 1 缺口闭环补证

- **CI 18 红逐项归因**：见同目录 [`ci-18-attribution-1230.md`](./ci-18-attribution-1230.md)（对比无关 PR `52569228840`：`ONLY_IN_OURS_TESTS = []`，17 项存量/基础设施红；唯一分支引入红为 `PR 不带文档生成物`，受 `scripts/install-git-hooks.mjs:196` `pre-commit` 与 `check-generated-not-in-pr.mjs` 互斥死锁制约，暂不跳钩子，待独立治理 PR 解耦）。
- **13 条待核 URL 逐条复核与死链清除**：见 [`pending13-recheck-1230.md`](./pending13-recheck-1230.md) / [`pending13-recheck-1230.json`](./pending13-recheck-1230.json)。总数 **204 → 202**：**196×200**（新增 `admin`/`microsoft-365`/`onedrive` 及 Chrome 实测 `outlook`/`todo`）、**6 待核风控/429/403**（`gemini`/`scholar`/`images`/`books`/`tieba`/`sora`）、**2 条死链已删除**（`myseller.tmall.com`、`xinpin.tmall.com`，与随机不存在子域同跳 `store.taobao.com/shop/noshop.htm`）。
- **真实 Next.js 16 SSR 整页 `/site/google` 实拍与重复入口复数**：见 [`ssr-google-audit-1230.json`](./ssr-google-audit-1230.json) 与 `screenshots/ssr-desktop-1366-*.png`、`screenshots/ssr-mobile-390-*.png`（9 张；G 盘 `next build --webpack` `EXIT=0` + 进程内 `app.renderToHTML()` + Playwright 内存路由，非组件夹具页）：`232,271 B` / `HTTP 200` / 4 类 JSON-LD（`ItemList: 89`）/ `h1Count: 1` / 桌面移动 0 横向溢出 / 65/65 本地图标加载 / 跨区外部重复 `0` / `/videos?q=Google` 仅 `1` 处 / 控制台·页面·水合错误与缺失静态资源均 `0`。
- **实拍顺带发现基线非阻断项**：`apps/web-overlay/src/lib/site-decision.ts:430` 的 `cleanFaqList(input.subLinkTitles, 50)` 将 Google 89 条截断为 50，导致 FAQ/FAQPage JSON-LD 写「50 个子站」（基线存量，另单修复，不混入本 PR）；`apps/web-overlay/src/app/layout.tsx` 的 `ssr: false` 后台 revalidation 告警在 `/terms` 亦复现（基线存量）。
- **定向测试 + 前端 tsc**：Vitest 11 文件 `128/128` 通过；`node scripts/check-frontend-typecheck.mjs` `0` 错误（`TSC_EXIT=0`）。

## 7. 2026-12-30 Round 3 关缺口补证

- **同区块重复外链清零**：`site-detail-view.tsx` 双镜像（`1768→1756` 行）Hero `site.url` 与平替区 `alt.targetUrl` 均各仅留 `1` 条外链锚点；`site-sub-links.test.ts` 新增守卫先红（`RED_EXIT=1`，`2≠1`）→ 修后 `29/29` 绿。
- **顶栏与紧凑截图槽**：`site/[id]/layout.tsx` 复用 `GlobalTopBar`（`57px`）；`site-screenshot.tsx` `!shot` 空态收紧为 `58px` 单行诚实占位（真图槽不变）。
- **CI 19 红归因**：见 [`ci-19-attribution-1230-r3.md`](./ci-19-attribution-1230-r3.md)（`NEW_IN_CE56=[]`、`E2E mobile-narrow` 属基线 flaky `diy-layout.spec.ts:903`；PR `#1854` 仍 `open/merged=false`，生成物剔除待 `#1854` 合入后执行）。
- **真实 SSR Round 3 整页实拍**：见 [`ssr-google-audit-r3.json`](./ssr-google-audit-r3.json) 与 9 张 `screenshots/ssr-r3-*.png`（`237,213 B` / `HTTP 200` / `hasHeader: true` / `dupExternalSameSection: []` / `dupExternalAcrossSections: []` / `allOpenIcons: 89/89` 零灰块零破图 / `pageErrors: 0` / `hydrationWarnings: 0` / `missingAssets: 0`）。
- **QA 登记非阻断微瑕**：① `.sl-backdrop` `z-index: 60` 受 `<main>` 层叠上下文约束未压暗 `GlobalTopBar`（后续另单 `createPortal` 根治）；② `site-decision.ts:430` FAQ 截断报 `50`；③ `google-com.png` 图标样式待品牌资源线复核。
- **定向测试 + tsc**：12/12 套 Vitest `173/173` 通过，`fullscan-a8` 对 `site-detail-view.tsx` `0` 命中，`check-frontend-typecheck.mjs` `0` 错误。

## 8. 2026-12-31 Round 5 优化收口

- **解决 Round 3 遗留的 3 项非阻断 UX/语义微瑕 + 1 处陈旧注释（先红后绿）**：
  - **FAQ 截断 50→89 与单一数据源**：`apps/web-overlay/src/lib/site-decision.ts`（及镜像）移除 `cleanFaqList(input.subLinkTitles, 50)` 截断，保留全量去重计数并以 `[...new Set(subLinks)].slice(0, 8)` 仅截展示示例；`apps/web-overlay/src/components/site-decision-kit.tsx`（及镜像）改为复用 `directSubLinks(site.actions, { selfUrl: site.url }).map((a) => a.label)`，与 `SiteSubLinks` 及 `ItemList` JSON-LD 同源。
  - **Portal 逃逸层叠上下文 + 锁滚**：`apps/web-overlay/src/components/site-sub-links.tsx`（及镜像）使用 `createPortal(..., document.body)` 渲染桌面 Hover `popover` 与移动 `sheet`/`backdrop`（脱离 `<main>` 层叠上下文，`.sl-backdrop` `z-index: 60` 压住 `GlobalTopBar` `z-index: 30`）；`sheet` 打开时锁 `document.body.style.overflow = 'hidden'` 并在关闭/卸载时恢复。
  - **移动端横滑右缘渐隐 + 桌面单字孤行收口**：`site-sub-links.tsx` 与 `globals.css`（双镜像）补充 `ResizeObserver` + `resize` + `onScroll` 更新 `dataset.fadeLeft`/`dataset.fadeRight` 配合 `@media (max-width: 639px)` `mask-image` 渐隐；子站卡片 `b` 改 `overflow-wrap: break-word; text-wrap: pretty;`，`small` 加 `text-wrap: pretty;`（移除 `overflow-wrap: anywhere`）。
  - **陈旧注释修正**：`packages/core/src/ecosystem-batch1.ts` 第 10–11 行更新为「百度学术已实测 200，百度贴吧仍为 403 反爬拦截」。
  - **回归守卫**：`site-decision-kit.test.ts` 与 `site-sub-links.test.ts`（双镜像）新增 Round 5 守卫（旧码先红 `RED_EXIT=1`，修后定向 Vitest `3/3` 文件 `76/76` 通过、`check-frontend-typecheck.mjs` `0` 错）。
- **真实 Next.js 16 SSR Round 5 实拍（7 张 + JSON，零回环）**：见 [`ssr-google-audit-r5.json`](./ssr-google-audit-r5.json) 与 `screenshots/ssr-r5-{desktop-1366-viewport,desktop-1366-fullpage,desktop-1366-hover,desktop-1366-all-open,mobile-390-viewport,mobile-390-sl-region,mobile-390-sheet}.png`（G 盘 `next build --webpack` `EXIT=0`，`status=200`，`231,000 B`）：
  - `jsonLdTypes`: `["WebPage", "ItemList", "BreadcrumbList", "FAQPage"]`、`itemListCount: 89`、FAQ 实显「本站收录了 Google 的 **89** 个子站/常用入口……」（不再是 50）。
  - 桌面 `1366`：`hasHeader: true (57px)`、`h1Count: 1`、`hOverflow: false`、`popoverInBodyDirect: true`、`allOpenIcons: 89/89`（`65/65` 本地图标加载）、`allOpenBoxHeight: 3624`、`allOpenPopoverCount: 0`；6 处历史单字孤行全部消除。
  - 移动 `390`：`hOverflow: false`、`navFadeRight: "true"`、`wallFadeRight: "true"`（`mask-image` 生效）、`backdropParentIsBody: true`、`bodyOverflowLocked: true`、`topBarCoveredByBackdrop: true`（`headerZIndex: "30"` / `backdropZIndex: "60"` / `topCenterTag: "DIV.sl-backdrop"`；因 `body` `overflow: hidden` 锁滚，sticky 顶栏停在文档顶 `topBarRect: -576..-519`，视口全幅被遮罩均匀压暗）、`focusInSheet: true`、`bodyOverflowRestored: true`、`focusReturnedToGmail: true`。
  - 报错统计：`missingAssets: []`、`pageErrors: []`、`hydrationWarnings: []`，`consoleErrors` 为离线 `abort()` 外源各 1 条 `net::ERR_FAILED`（0 `MOCK_404`、0 警告条、0 骨架占位）；Hero 右上 6 点折线确认为原有 `HealthSparkline` 组件（`site-detail-view.tsx:123-147`）正常渲染。
  - **独立视觉 QA 子代理复检结论**：**PASS**（核心 4 项均通过；保留既有/环境注记：相似夹具名 `Google Maps 地图(测试关联)`、Hero 通用蓝波浪图与 `暂无截图` 占位、`公司与帮助 4` 胶囊单独折行、`Vertex AI` 字母 `C` 回退、移动端 `sl-region` 右缘 `<` 悬浮箭头轻压 `YouTube` 卡文区、`all-open` 最顶边 `y=0` 处 `GlobalTopBar` 正常贴顶叠加）。
- **前序 head `a5a18919d` CI 状态快照与并行 worktree 注记**：
  - `a5a18919d` 上零分支引入红（`PR 不带文档生成物` 与 `跨生成物一致性 --source-only` `28 / 41` 已绿；`依赖审计` 为临时 `onnxruntime-node` postinstall `ETIMEDOUT`；`file-line-ratchet` 19 存量项 `site-detail-view.tsx 1756 ≤ 1769`；`覆盖率门禁` `32 failed | 1799 passed | 6 skipped` / `41 failed | 20977 passed`；`前端门禁` `sites-directory-filterable-grid.tsx` 4 处 raw palette）。
  - `github/main` 较基底 `89062e1ee` 新增 6 个非源码重叠提交（文档/CHANGELOG/`deploy-ci-gate`/`deploy.yml`）；为遵守不 force-push 铁律，未执行 rebase。
  - **相邻提交合入（`dd89c1e33`）**：`G:/wt-dsh-w1-subsites-faq` 的 WIP 已由 `dsh-agent` 以 `dd89c1e33`（`W-DEV-102`）推至远端 `feat/detail-subsites-enhance-1229`；本轮以 `--no-ff` 合并（不 force-push）：保留其 `site-detail-view.tsx` 跨区块严格按实显优先去重补位、`site-sub-links.ts` 跳过无有效 URL 候选、`site-detail-recommendations.test.ts`（186 行）、`compare-pick-guard.test.ts`、`site-decision.ts`（与本轮等价）及按 `main` 口径撤出本地进度表 `58q8-开发进度总表.md`（主工作区盘上原件保留），同步镜像并复跑定向 Vitest 与前端 `tsc`。
