# PR 草稿：`feat/int11-split-1226`（int11 纯净拆分 + 补证）

> 本文件为入仓 PR 草稿（未执行合并、未执行部署）。复制下方「Title」与「Body」即可创建 PR。

## Title

`feat(int11): longtail 20 topics, trust sample gate, archive/collection guards, CodeQL #358/#359, pure-Node brotli`

## Metadata

- **Source branch**: `feat/int11-split-1226`
- **Base branch / split base**: 已合流 `github/main@b8577b19d5720d99c93e3ab666f72862cb09cc82`（`0` 落后 / 含 B2 还原两生成物与 Boundary/RouteState 修复；代码 head 为 `30433819c836adc69ea1774c84f8766f998e7caf`）
- **PR 创建入口（本机无 `gh` CLI）**: https://github.com/xujinlong76-star/znwzdh/compare/main...feat/int11-split-1226?expand=1
- **Commit chain**:
  - `f3bf02b8587f9e6b2ff307203cbbfdb68c11f116` — 21 个纯净增量文件（自 `feat/integration11-1225@b9671f27a` 剥离 PR #1652 历史）
  - `10209fa3881e081e5ef7698e7108e08db57e6868` — 移除静态 `.br` 死产出、补行为级 SSR 守卫、入仓 387 文件丢弃对账清单
  - `e176804c6` — 首批补证产物
  - `91c11b1c9` — 合流 `main@429b06da5`
  - `c40723c25` — 抑制专题页失效站 `/similar/` 404 死链与 16 图重采（误带两文档生成物，已在下一提交按 B2 还原）
  - `30433819c836adc69ea1774c84f8766f998e7caf` — 合流最新 `github/main@b8577b19d`、还原 `docs/docs-index.json` + `docs/metrics.json` 至 `main` 原版、修复 `longtail-topics-types.ts` 越界依赖 `@navhub/core` 与 `/topics` 局部错误边界 + `loading` 豁免
  - 最终证据提交（紧接 `30433819c`，仅更新 `deliverables/qa/int11-evidence-1226/`） — 绑定 `30433819c` 的重跑 `guard`/`api-br`/`web-ssr`/16 图截图/索引与 PR 草稿
- **Draft status**: Ready for review（待人工评审与合并；**不合并不部署**）

---

## Body

### 摘要

本 PR 为 `feat/integration11-1225@b9671f27a` 的纯净增量拆分，保留 **21 个净增量代码/测试/清单文件**（相比共同基底 `383637347` 精确丢弃 **387** 个文件，详见 [docs/strategy/int11-dropped-files-2026-12-26.md](../../../docs/strategy/int11-dropped-files-2026-12-26.md)），并补齐独立复核要求的四项证据（1920/390 真实栈截图、payload 实测、API `br` 运行时原始日志、PR 草稿）及守卫先红后绿 + 定向测试 + 双端 typecheck 0 证据。

### 主要变更（21 个代码/文档/测试文件）

1. **长尾任务专题 20 页 + sitemap 子片**
   - `apps/web-overlay/src/app/topics/page.tsx`、`/topics/[slug]/page.tsx`
   - `apps/web-overlay/src/lib/longtail-topics{,-types,-batch1,-batch2}.ts`
   - `apps/web-overlay/src/lib/seo/sitemap-entries.ts`、`sitemap-server.ts`（登记独立子片 `/sitemap/topics.xml`，21 个 `<loc>`，不写假 `lastmod`）
   - `apps/web-overlay/src/components/footer.tsx`（页脚补 `href="/topics"`）
   - `apps/web-overlay/test/longtail-topics-1225.test.ts`
2. **信任门 / 来源标注 / 样本门**
   - `apps/web-overlay/src/components/site-decision-kit.tsx`：新增 `data-testid="fact-sample-gate"`（新鲜核验 `< 3` 条显「样本不足 · 已核 X/Y」，`>= 3` 条显「核验充分 · X/Y」），「官网核验」徽标仅标在已核验且具官方 `sourceUrl` 的字段；全链路零 `aggregateRating`。
   - `apps/web-overlay/test/int11-trust-gate-1226.test.ts`：行为级 SSR 守卫（覆盖 `decision=null`/空字段、`<3` 条样本不足、`>=3` 条核验充分、失效站 + 平替口径、全链路禁 `aggregateRating`、静态 `.br` 死产出已移除）。
3. **API 运行时纯 Node Brotli 协商（保留；已删静态 `.br` 死产出）**
   - `apps/api/src/http-compression.ts` & `apps/api/test/http-compression.test.ts`：零新依赖 `node:zlib` brotli q5 协商，同 q 优先 `br`，支持 `q=0` / `*` / `HEAD` / `304` / `206` / `no-transform` / `SSE` 与全变体 `Vary: accept-encoding`。
   - **重要口径更正**：`10209fa38` 提交说明中写 `scripts/precompress-static.mjs` 为“zero CI/docker/pkg refs”不够严谨——实际 `scripts/ci-build-release.mjs:185` 会调用 `scripts/precompress-static.mjs` 产出 `.gz`（供 Nginx `gzip_static on` 使用）。`10209fa38` 仅移除了无人消费的 `.br` 静态预压缩分支，`.gz` 能力完整保留。
4. **安全与守卫修复**
   - `apps/api/src/routes/archive.ts` & `apps/api/test/archive-anon-guard.test.ts`：抓取失败/非 2xx/无 `<body>` 时标记 `SYNTHETIC_ARCHIVE_MARKER`。
   - `apps/api/src/routes/collections.ts` & `apps/api/test/coverage-critical-routes.test.ts`：`sites` 数组长度限制 `.max(500)`。
   - `apps/web-overlay/src/lib/site-sub-links.ts`：CodeQL #359 修复（`URL` 解析替代正则匹配第三方图标域）。
   - `scripts/check-icon-coverage.mjs`：CodeQL #358 修复（单 fd `openSync` + `fstatSync` + `readFileSync` 消除 TOCTOU）。

### 明确未包含 / 非目标

- **不含 `.github/workflows/deploy.yml`**：首页体积门禁改动（`>500000 → >=50000`）隔离在 PR #1652，不混入本 PR。
- **不含 `docs/ci-red-ledger.json`**：保留 `main` 原版，待独立 junit 证据 PR 处理。
- **不含 PR #1652（`inherited_pr1652`，372 文件）** 及与 `main` 已合入 PR #1666（4 文件）、#1663（6 文件 + 3 个冗余拆分）重复的文件；完整 387 文件丢弃清单见 `docs/strategy/int11-dropped-files-2026-12-26.md`（对账：`408 - 21 = 387`，相对 `main@ca479c871` 另含 14 个仅 `main` 推进文件 − 7 个字节一致重复文件 = `394`）。
- **不含文档生成物三件套**（`docs/CODEBASE_FILE_INDEX.md`、`docs/docs-index.json`、`docs/metrics.json`）：按方案 B2 主干后置生成；本 PR 不碰 `docs/` 新增，避免加剧 `gen-docs-index` 漂移。
- **不合并不部署、不强推、不触碰其他分支文件**。

### 四项补证与验证结果（全部入仓于 `deliverables/qa/int11-evidence-1226/`）

#### 1. 守卫先红后绿 + 定向测试 + 双端 typecheck 0

原始日志：[guard-red-to-green.txt](./guard-red-to-green.txt)

| 阶段 | 基线/目标 | 命令与范围 | 结果 | Exit |
| --- | --- | --- | --- | ---: |
| RED 1/2 | `ca479c871` + `10209fa38` 守卫 | `vitest run int11-trust-gate-1226 / longtail-topics-1225 / http-compression` | 3 files failed · **11 failed \| 16 passed (27)** | 1 |
| RED 2/2 | `ca479c871` + `f3bf02b85:scripts/precompress-static.mjs` | `vitest run int11-trust-gate-1226` | 1 file failed · **3 failed \| 2 passed (5)** | 1 |
| RED 2b | `f3bf02b85` vs `10209fa38` | `scripts/precompress-static.mjs` 静态 `.br` 检查 | `f3bf02b85`: `brotliCompressSync=true, .br=true` → `10209fa38`: `false / false` | 0 |
| GREEN | `10209fa38`（隔离 worktree 镜像执行） | `vitest run` 6 个定向文件（`int11-trust-gate-1226`、`longtail-topics-1225`、`http-compression`、`archive-anon-guard`、`coverage-critical-routes`、`precompress-static`） | **6 passed (6) · 47 passed (47)** | 0 |
| Typecheck (API/Packages) | `10209fa38` | `node scripts/typecheck.mjs`（TypeScript 7.1.2 native） | **6 个包通过，0 错误**（33.9s） | 0 |
| Typecheck (Web) | `10209fa38`（`generate-web-mirror.mjs` 镜像后） | `node scripts/check-frontend-typecheck.mjs` | **错误 0 个（阈值 0）** | 0 |
| Next.js 生产构建 | `10209fa38`（`NEXT_DIST_DIR=.next-int11-ev`） | `pnpm --filter navsphere exec next build --webpack` | **BUILD_EXIT=0**（含 `/topics`、20 个 `/topics/[slug]`、`/sitemap/[shard]`），见 [next-build-webpack-summary.txt](./next-build-webpack-summary.txt) | 0 |

#### 2. API 运行时 `br` 端点原始日志 & Payload 实测

- 原始请求/响应头与解压验证日志（845 行）：[br-endpoint-raw.txt](./br-endpoint-raw.txt)
- 完整 JSON 指标：[api-payload-metrics.json](./api-payload-metrics.json)
- 测试环境：真实 SQLite `.backup()` 快照（6,760 站：6,520 active / 239 broken / 1 pending，77 plugins，66 favorites，17,486 health_checks），通过 `buildServer(ctx) + registerCompression(app)` 经 Fastify `app.inject()` 实测（每端点每编码连打 3 次取中位数；**说明**：本 Windows 环境 client TCP `127.0.0.1` 与 `[::1]` 均 `ETIMEDOUT`，未走 TCP socket / Nginx 反代）。

| 端点 | Status | Encoding (`br,gzip`) | Identity (B) | Gzip (B) | Brotli (B) | `br` vs `identity` | `br` vs `gzip` | `br` q5 = wire | 解压校验 | 中位耗时 id/gz/br (ms) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| `/api/health` | 200 | `identity`（<1KB） | 622 | 622 | 622 | 0% | 0% | n/a | exact match | 1.89 / 1.55 / 1.45 |
| `/api/plugins` | 200 | `br` | 68,281 | 10,383 | 9,035 | -86.77% | -12.98% | true | exact match | 9.28 / 15.33 / 18.78 |
| `/api/plugins?limit=100` | 200 | `br` | 197,523 | 41,385 | 35,778 | -81.89% | -13.55% | true | exact match | 252.49 / 246.59 / 225.01 |
| `/api/sites` | 200 | `br` | 135,309 | 28,633 | 23,227 | -82.83% | -18.88% | true | exact match | 20.64 / 32.75 / 45.54 |
| `/api/sites?limit=200` | 200 | `br` | 261,924 | 53,150 | 41,318 | -84.23% | -22.26% | true | exact match | 44.22 / 142.68 / 79.08 |
| `/api/sites?status=active&limit=1000&offset=0&view=sitemap` | 200 | `br` | 189,627 | 40,934 | 38,169 | -79.87% | -6.75% | true | exact match | 204.42 / 175.57 / 329.88 |
| `/api/categories` | 200 | `br` | 104,155 | 19,245 | 17,071 | -83.61% | -11.30% | true | exact match | 14.55 / 11.28 / 19.56 |
| `/api/sites/7c1062f1-.../decision` (Synthesia) | 200 | `br` | 2,551 | 1,231 | 1,034 | -59.47% | -16.00% | true | struct match* | 13.41 / 15.51 / 16.19 |
| `/api/sites/2397a854-.../decision` (剪映专业版) | 200 | `br` | 2,890 | 1,501 | 1,259 | -56.44% | -16.12% | true | struct match* | 12.87 / 10.55 / 21.88 |
| `/api/sites/dbafb24c-.../decision` (Gitee broken) | 200 | `identity`（<1KB） | 633 | 633 | 633 | 0% | 0% | n/a | struct match* | 3.63 / 2.02 / 7.55 |

\* `/decision` 含实时字段 `checkedAgeMs`，剔除动态时间戳字段后 JSON 结构 100% 一致；边界探针 `HEAD /api/plugins`、`SSE`、`no-transform`、`206` 均不压缩，`304` 正确累加 `Vary: origin, accept-encoding`。

#### 3. Web 真实栈 SSR HTML / XML Payload 度量（离线 `node:zlib` 参照）

完整数据：[web-ssr-and-screenshots.json](./web-ssr-and-screenshots.json)、[sitemap-index.xml](./sitemap-index.xml)、[sitemap-topics.xml](./sitemap-topics.xml)

- **说明**：Web HTML/XML 的 `gzip6` / `brQ5` 为对真实 Next.js 生产 SSR 输出的离线 `node:zlib` 计算值（Next.js 默认响应压缩仅吐 `gzip` 不吐 `br`）。

| 路由 | 状态 | Raw (B) | Offline gzip6 (B) | Offline br q5 (B) | `br` vs `raw` | `br` vs `gzip` | 关键断言 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `/` | 200 | 966,760 | 240,469 | 114,958 | -88.11% | -52.19% | `</html>`、页脚 `/topics`、`agg=0` |
| `/topics` | 200 | 175,572 | 26,888 | 14,195 | -91.91% | -47.21% | `ItemList`、`agg=0`、页脚 `/topics` |
| `/topics/free-bg-remover` | 200 | 201,152 | 29,157 | 16,232 | -91.93% | -44.33% | `FAQPage`+`ItemList`、`agg=0` |
| `/topics/free-ai-writing` | 200 | 200,258 | 28,668 | 15,989 | -92.02% | -44.23% | `FAQPage`+`ItemList`、`agg=0` |
| `/topics/paper-writing-sites` | 200 | 201,431 | 29,139 | 16,277 | -91.92% | -44.14% | `FAQPage`+`ItemList`、`agg=0` |
| `/topics/track-express` | 200 | 178,426 | 26,785 | 15,280 | -91.44% | -42.95% | `FAQPage`+`ItemList`、`agg=0` |
| `/topics/drama-recommendations` | 200 | 196,457 | 27,435 | 15,621 | -92.05% | -43.06% | `FAQPage`+`ItemList`、`agg=0` |
| `/site/synthesia`（经 UUID `301` 跳转） | 200 | 140,883 | 28,697 | 18,859 | -86.61% | -34.28% | `核验充分 · 6/7`、`官网核验`、`agg=0` |
| `/site/capcut`（经 UUID `301` 跳转） | 200 | 147,111 | 30,530 | 19,553 | -86.71% | -35.95% | `fact-sample-gate`、`官网核验`、`agg=0` |
| `/site/gitee`（经 UUID `301` 跳转，broken） | 200 | 145,497 | 28,973 | 19,155 | -86.83% | -33.89% | `该站点已失效` + `平替`、`agg=0`；水合后出现「仍可正常使用」因同类平替 `Forgejo`(26.5h)、`Bitbucket`/`GitHub CLI`(122.5h) 均为 `active + health_ok=1 + HTTP 200`（符合 `dead-link.ts:233` 门槛） |
| `/sitemap.xml` | 200 | 2,739 | 452 | 390 | -85.76% | -13.72% | **19 个子片**（含 `topics.xml`） |
| `/sitemap/topics.xml` | 200 | 1,746 | 377 | 318 | -81.79% | -15.65% | **21 个 `<loc>`**（`/topics` + 20 专题，零假 `lastmod`） |

#### 4. 1920x1080 & 390x844 真实栈截图（Google Chrome Headless + `.next-int11-ev` 静态资源）

共 16 张 PNG 入仓（8 张首屏 + 8 张整页），全部 `pageErrors: 0`、`hydrationWarnings: 0`、`overflowX: false`、`cssLinkCount: 2`：

- `/topics`：[1920](./topics-1920.png) / [1920-full](./topics-1920-full.png) / [390](./topics-390.png) / [390-full](./topics-390-full.png)
- `/topics/free-bg-remover`：[1920](./topic-free-bg-remover-1920.png) / [1920-full](./topic-free-bg-remover-1920-full.png) / [390](./topic-free-bg-remover-390.png) / [390-full](./topic-free-bg-remover-390-full.png)
- `/site/synthesia`（核验充分 · 6/7）：[1920](./site-synthesia-deep-1920.png) / [1920-full](./site-synthesia-deep-1920-full.png) / [390](./site-synthesia-deep-390.png) / [390-full](./site-synthesia-deep-390-full.png)
- `/site/gitee`（已失效 + 平替）：[1920](./site-broken-gitee-1920.png) / [1920-full](./site-broken-gitee-1920-full.png) / [390](./site-broken-gitee-390.png) / [390-full](./site-broken-gitee-390-full.png)

> 视觉 QA 核验摘要（只读子代理实看 8 张关键图，零嵌图）：
> - `/topics`（1920/390）：完整浅色卡片网格（3 列 / 1 列），面包屑 `首页 › 任务专题`、`共 20 个专题`、H1 与分组完整清晰，整页图可见页脚 `任务专题` 链接，无溢出/重叠。
> - `/topics/free-bg-remover`（1920/390-full）：H1 `免费在线抠图（8 个真实入口）`、直答结论、8 张真实工具图标卡片（无破图）、横向对比表（390px 内置水平滚动容器）、3 条 FAQ、相关专题与页脚链接均在位；注：390px 整页拼接图把 `fixed` 底部导航栏叠在了首卡底部按钮处（Playwright `fullPage` 拼接特性），首屏无版式错误。
> - `/site/synthesia`（1920-full/390）：实显 `核验充分 · 6/7`、`6 项事实已核验`、6 行 `官网核验 · 核验于 2026-12-16 官方来源` + 1 行 `国内可用性：待核验`，无假星级/假评分；无截图占位整洁。
> - `/site/gitee`（1920-full/390）：琥珀色警示横幅清晰显示 `该站点已失效。本站已将其标记为失效（最近一次巡检于 2026/12/16 完成，巡检未通过），原站链接可能无法打开。本页面保留收录信息，下方平替仍可正常使用。`、`查看历史快照`、`查看平替方案 (1)`（GitHub）、6 张同分类卡与 6 条 KNN 推荐；390px `scrollY=0` 时底部固定导航栏遮住折行 CTA（视口折叠处，非溢出）。

### 已知局限与未验证项（诚实披露）

1. **无本机 TCP 回环 / 无 Nginx / 无公网生产抓包**：本 Windows 环境 `127.0.0.1` 与 `[::1]` 客户端连接均 `ETIMEDOUT`，API `br` 与 Web SSR 均通过进程内直驱真实框架钩子实测；公网 `www.58q8.com` 的真实端到端 `content-encoding: br` 须合入部署后 `curl -H "Accept-Encoding: br"` 验收。
2. **截图 `consoleErrors` / `brokenImgs` 根因复现与修复（2026-12-26 返修）**：
   - **已复现（`repro` 模式）**：
     - `3` 个空 `src` `<img>` 均为 `xiaomaomao.min.js` 运行时创建的无 `src` 属性占位节点（`<img class="xm-img-a" alt="小猫猫">`、`<img class="xm-img-b" alt="" aria-hidden="true">`、`.xm-p-head <img alt="">`，`hasSrcAttr: false`，非坏链）；
     - `/site/synthesia` 与 `/site/gitee` 的 `14` 个 `/brand-icons/*` 均存在于 `apps/web/public/brand-icons/`，系未滚动触发 `loading="lazy"`；
     - `consoleErrors` 由离线中止 `https://zz.bdstatic.com/linksubmit/push.js`（`net::ERR_FAILED`）、未桥接 `<Link>` 后台 RSC 预取 `404`、及 **真实生产死链** `404 /similar/photoroom.com`（`Photoroom` 为 `broken`）与 `404 /similar/gitee.com`（`Gitee` 为 `broken`）组成。
   - **已修复（`fixed` 模式实测，`totalApiBridgeCalls: 243`）**：
     - 代码侧在 `int11` 自有文件 `apps/web-overlay/src/lib/longtail-topics-types.ts` 新增 `topicSimilarHref()`，并在 `apps/web-overlay/src/app/topics/[slug]/page.tsx` 通过单次缓存查询 `loadBrokenSiteIds()`（`/api/sites?status=broken&limit=1000&view=sitemap`）抑制失效站点的 `/similar/<domain>` 死链；
     - 守卫先红后绿：`apps/web-overlay/test/int11-trust-gate-1226.test.ts` 红灯 `1 failed | 5 passed (6)` → 绿灯 `6 passed (6)`，全量 6 个定向套件从仓库根实跑 **`6 passed (6) / 48 passed (48)`**（`8.89s`），反向变异 `MUTATION_CAUGHT_RED exit=1`；
     - 最终 16 张 1920/390 截图全量达成 **`brokenImgsWithSrc: 0`、`pageErrors: 0`、`hydrationWarnings: 0`、`overflowX: false`**；`/topics`（1920/390）、`/site/synthesia`（1920/390）、`/topics/free-bg-remover`（390）均 `consoleErrors: 0 / missingLocal: 0`；
     - `/topics/free-bg-remover @ 1920` 仅因 `next build` 离线构建期 ISR 初始壳烘入 `loadBrokenSiteIds()=[]`，首跳触发后台重验证产生 1 条 `/similar/photoroom.com` 预取 404，第二跳（`390x844`）即已归零；
     - `/site/gitee` 仍留 1 条 `404 /similar/gitee.com`，发射点位于 `A4` 在途文件 `apps/web-overlay/src/components/site-detail-view.tsx:473,792`（本次严禁越界碰触，交 `A4` 跟进）；
     - 离线重采将 `https://zz.bdstatic.com/linksubmit/push.js` 记入 `offlineStubbedOrigins`（空 200 JS 桩，不伪称加载外网百度脚本），`abortedExternalOrigins: []`。
   - **2026-12-26 返修（`30433819c`）复核更新**：
     - 还原 `docs/docs-index.json` 与 `docs/metrics.json` 至 `github/main@b8577b19d` 原版（相对 `main` 三件套零差异，`check-generated-not-in-pr.mjs` 通过，检查 48 路径）。
     - 修复 `check-import-boundaries.mjs` 自有红灯：`apps/web-overlay/src/lib/longtail-topics-types.ts` 去除 `@navhub/core` 导入（改用 `@/types/navigation`），`apps/web-overlay/src/app/topics/[slug]/page.tsx` 通过已有缓存通道 `hubGet('/api/sites/<href>')` + `directSubLinks` 拉取官方直达子站（实测 `/topics/free-ai-writing` `hasSubLinksBlock=true`）。
     - 修复 `route-state-coverage.test.ts` 自有红灯：新增 `apps/web-overlay/src/app/topics/error.tsx`（覆盖 `/topics` 与 `/topics/[slug]`），并在 `STATE_EXEMPT` 为两路由登记 `loading` 豁免避免软 404（复跑仅余 `main` 存量 `en`）。
     - 新 head `30433819c` 实跑：`check-import-boundaries`（4149 文件 0 违规）、`check-client-node-imports`（1350 文件 0 违规）、`check-core-mirrors`、`check-generated-consistency --source-only`、`check-generated-not-in-pr`、`check-quarantine --strict`、官方后端 `typecheck`（6 包 0 错误 / 18.9s）、官方前端 `typecheck`（0 错误）、6 个 int11 定向 vitest 套件、`next build --webpack`（`BUILD_EXIT=0` / 214 页）全绿。
     - 重采 16 张 1920/390 截图（`apiBridge=220`）：全量 `brokenWithSrc=0`、`pageErrors=0`、`hydration=0`、`overflowX=0`；`/topics`（1920/390）与 `/site/synthesia`（1920/390）均 `consoleErrors=0 / missingLocal=[]`；`/sitemap.xml` 完整恢复 `2,739 B`（19 子片），`/sitemap/topics.xml` `1,746 B`（21 `<loc>`）；`/topics/free-bg-remover` 已零 `/similar/photoroom.com` 404（注：留有 `nav-d94a251fcba0` 在 104158 DB 快照中缺失导致的 `/site/nav-d94a251fcba0?_rsc=...` 404，以及 A4 在途文件 `site-detail-view.tsx` 发射的 `/similar/gitee.com?_rsc=...` 404）。
     - 视觉 QA 复核提示（存量/数据观察，本 PR 未越界修改）：`/topics/free-bg-remover` 首卡 `Adobe Express` 现用紫色 `Xd` 图标；页面右侧固定未框选 `<` 折叠按钮在 390px 下与卡片右下角轻微重叠；`/site/gitee` 琥珀色失效横幅位于 `划线批注` 下方（首屏 390px 未露出，整页图可见）。
3. **真实库中无 `<3` 条新鲜核验的 `CURATED_TOOL_FACTS` 站点**：当前 6,760 站快照匹配到的 32 个精选站点均 `>=3` 条新鲜核验；`<3` 条「样本不足」分支由行为级 SSR 守卫 `int11-trust-gate-1226.test.ts` 直接覆测通过。
4. **`main@ca479c871` 既有 3 处 `apps/web` 与 `apps/web-overlay` 跟踪漂移**：`next.config.js`、`src/app/page.tsx`、`src/lib/storage-adapter.ts`（源于 `#1414` 与 `#844`），本 PR 未触碰这 3 个文件；本地构建与 `typecheck:web` 前临时执行 `generate-web-mirror.mjs` 对齐，提交前已还原。
5. **远端 `github/main` 已推进**：2026-12-26 远端 `main` 位于 `429b06da5`，本拆分基底为 `ca479c871`，正式合并前需按 CI 检查冲突并由主干 regen 作业统一重出 B2 文档生成物三件套。
6. **`10209fa38` 说明勘误**：`scripts/ci-build-release.mjs:185` 调用 `scripts/precompress-static.mjs` 产出 `.gz`（并非“零引用”）；本次只删掉了无人消费的 `.br` 静态输出，`.gz` 预压缩保留。
7. **pre-commit B2 死锁说明**：`docs/strategy/int11-dropped-files-2026-12-26.md` 已在 `10209fa38` 入仓但未登记 `docs/docs-index.json`，且新增 `/topics` 路由使 `pages` 112→114（未重出 `docs/metrics.json`）。本次补证仅新增 `deliverables/qa/int11-evidence-1226/` 下证据文件，不触发 `docs/` / `app/` 的 B2 死锁检查。
8. **`apps/web/test/` 镜像跟踪状态**：`int11-trust-gate-1226.test.ts` 与 `longtail-topics-1225.test.ts` 仅存在于 `apps/web-overlay/test/`（`apps/web/test/` 经 `vendor-web.mjs` / `generate-web-mirror.mjs` 派生且不入库）。

### 合并前 Checklist

- [ ] 人工审阅本 PR 草稿及 [docs/strategy/int11-dropped-files-2026-12-26.md](../../../docs/strategy/int11-dropped-files-2026-12-26.md)
- [ ] 确认 CI 在最新 `github/main` 基底全绿（含 `test-web`、`test-sqlite`、`check-web-overlay`、CodeQL）
- [ ] 合入后部署并实测 `https://www.58q8.com/api/plugins` 的真实线缆 `content-encoding: br`、`https://www.58q8.com/topics` 与 `https://www.58q8.com/sitemap/topics.xml`（200 / 21 `<loc>`）
- [ ] 如需处理 `main` 既有的 3 处 `apps/web` 漂移与 `ci-red-ledger.json` 22 条过期账目，请单独开 PR
