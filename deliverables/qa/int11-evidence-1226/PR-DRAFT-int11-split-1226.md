# PR #1709 证据单与草稿：`feat/int11-split-1226`（绑定代码 head `384d7dec0`）

> 本文件为入仓 PR 草稿与补证说明（**未自行合并、未部署、未碰 secrets、未撞 A4/A6 文件**）。
> **结论口径**：PR #1709 当前仍处于 **NOT VERIFIED / CI 有存量红**（新证据提交推上后须盯终局并对存量红逐项定性，**绝不写通过**）。

## Title

`feat(int11): longtail 20 topics, trust sample gate, archive/collection guards, CodeQL #358/#359, pure-Node brotli`

## Metadata

- **PR**: [#1709](https://github.com/xujinlong76-star/znwzdh/pull/1709)
- **Source branch**: `feat/int11-split-1226`
- **Base branch**: `github/main@fc9b51f4ee5229dbd3d5666ed7500d92a3f2fdec`（`0	9`：落后 0 / 领先 9 个提交）
- **代码 head（本轮所有测试、构建、API `br`、SSR 与 16 张截图均绑定此 SHA）**: `384d7dec07a8ad5ff871a500840bebcbdbfe297b`
- **Commit chain（相对 `github/main@fc9b51f4e`）**:
  - `f3bf02b85` — 21 个纯净增量文件（自 `feat/integration11-1225@b9671f27a` 剥离 PR #1652 历史）
  - `10209fa38` — 移除静态 `.br` 死产出、补行为级 SSR 守卫、入仓 387 文件丢弃对账清单
  - `e176804c6` — 首批补证产物
  - `91c11b1c9` — 合流 `main@429b06da5`
  - `c40723c25` — 抑制专题页失效站 `/similar/` 404 死链与 16 图重采
  - `30433819c` — 合流 `main@b8577b19d`、还原文档生成物、修复边界与 `/topics` 错误边界
  - `aab457091` — 绑定 `30433819c` 的旧版补证提交（已由本提交按 `384d7dec0` 全量刷新替代）
  - `f08cc412f` — 合流 `main@ebcd0eede`（#1704/#1705）
  - `384d7dec0` — 清零 PR #1709 全部 5 项自身 CI 红并合流 `main@fc9b51f4e`（#1706/#1707/#1708）
  - 本证据提交（紧接 `384d7dec0`，**仅更新 `deliverables/qa/int11-evidence-1226/`**，零业务代码改动）
- **Draft status**: Pending CI terminal verification & human review（**不合并不部署**）

---

## Body

### 摘要

本 PR 为 `feat/integration11-1225@b9671f27a` 的纯净增量拆分，保留核心净增量代码/测试/清单文件（相比共同基底 `383637347` 精确丢弃 **387** 个文件，详见 [docs/strategy/int11-dropped-files-2026-12-26.md](../../../docs/strategy/int11-dropped-files-2026-12-26.md)），并已合流最新 `github/main@fc9b51f4e`（含 #1706/#1707/#1708 及三件套 B2 还原；相对 `main` 零 `apps/web/` 与生成物漂移）。

本轮证据单在隔离 worktree `wt-integration11-1225` 上针对代码 head `384d7dec0` 完成独立重跑：6 个定向 vitest 套件、5 个附加变动套件、12 项静态门禁、官方前后端 `typecheck`、Web `eslint`、隔离 `next build --webpack` + `bundle-budget` + `isr-routes`、API `br` 运行时原始日志（10 端点 + 5 边界探针）、12 条 SSR/XML 响应及 16 张 1920/390 真实栈截图（含只读视觉 QA）。

### 验证结果（全部绑定代码 head `384d7dec0`）

#### 1. 守卫、定向测试、typecheck、eslint 与构建产物门禁

原始日志：[guard-red-to-green.txt](./guard-red-to-green.txt) · 构建摘要：[next-build-webpack-summary.txt](./next-build-webpack-summary.txt)

| 检查项 | 结果 | Exit | 说明 |
| --- | --- | ---: | --- |
| 6 个 int11 定向 vitest 套件 | **6 passed (6) · 48 passed (48)**（21.45s） | 0 | `http-compression` / `int11-trust-gate-1226` / `longtail-topics-1225` / `archive-anon-guard` / `coverage-critical-routes` / `precompress-static` |
| 5 个 `384d7dec0` 附加套件 | **3 passed / 2 failed（5 failed | 70 passed）** | 1 | 3 过：`graph-archive-api`、`mobile-touch-targets`、`homepage-slim-1212`；2 败均 `main` 存量：`og-metadata`（3 项：`locale: input.locale ?? 'zh_CN'`、`changelog/page.tsx`、`en/page.tsx`）与 `route-state-coverage`（2 项：仅 `en`）；`topics` / `topics/[slug]` 已通过 |
| `check-import-boundaries` / `check-client-node-imports` / `check-core-mirrors` / `check-generated-consistency --source-only` / `check-generated-not-in-pr`（52 路径）/ `check-quarantine --strict` / `check-no-explicit-any` / `check-public-asset-size` / `check-pseudo-guards` / `check-comment-only-assertions` | **10/10 全部通过** | 0 | 详见 `guard-red-to-green.txt` |
| `check-file-line-ratchet` | **FAIL（20 项违规）** | 1 | `main` 存量红：全部 20 个违规文件零涉及 int11 变更集 |
| `check-no-raw-palette` | **FAIL（1 项可收紧）** | 1 | `main` 存量红：仅 `search-palette-presentation.tsx` `138 → 111`（非 int11 文件） |
| 官方后端 `typecheck`（`scripts/typecheck.mjs`） | **6 个包通过，0 错误**（45.7s） | 0 | TypeScript 7.1.2 native |
| 官方前端 `typecheck`（`scripts/check-frontend-typecheck.mjs`） | **0 错误（阈值 0）** | 0 | — |
| Web `eslint . --max-warnings 316` | **0 错误 / 154 警告** | 0 | int11 文件仅 `site-decision-kit.tsx:297` 1 条未用 `eslint-disable` 警告 |
| 隔离 `next build --webpack`（`NEXT_DIST_DIR=.next-int11-ev`） | **BUILD_EXIT=0**（214/214 页） | 0 | 未设 `NAVHUB_SITE_URL` 与 CI 同口径；构建后已删临时目录并清理 `tsconfig.json` |
| `check-bundle-budget`（`.next-int11-ev`） | **全部路由在预算内** | 0 | 注：脚本默认按 turbopack 键检查，未提供 `--bundler=webpack` 参数（`check-sites-budget` 同因退出 2） |
| `check-isr-routes`（`.next-int11-ev`） | **9 条收录型路由全部通过** | 0 | — |
| 文档生成物三件套 diff vs `github/main` | **空（零差异）** | 0 | 符合方案 B2 |

#### 2. API 运行时 `br` 端点原始日志 & Payload 实测

- 原始日志：[br-endpoint-raw.txt](./br-endpoint-raw.txt) · JSON 指标：[api-payload-metrics.json](./api-payload-metrics.json)
- 真实 SQLite `.backup()` 副本（`navhub-20261226-104158.db`：6,760 站 / 6,520 active / 239 broken / 1 pending / 77 plugins / 66 favorites / 17,486 health_checks），进程内 `buildServer(ctx) + registerCompression(app)` + Fastify `app.inject()` 每编码连打 3 次取中位数。

| 端点 | Status | Encoding (`br,gzip`) | Identity (B) | Gzip (B) | Brotli (B) | `br` vs `id` | `br` vs `gz` | `br` q5 = wire | 解压校验 | 中位耗时 id/gz/br (ms) |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| `/api/health` | 200 | `identity`（<1KB） | 476 | 476 | 476 | 0% | 0% | n/a | exact match | 2.91 / 14.59 / 2.24 |
| `/api/plugins` | 200 | `br` | 68,281 | 10,383 | 9,035 | -86.77% | -12.98% | true | exact match | 10.09 / 120.35 / 39.02 |
| `/api/plugins?limit=100` | 200 | `br` | 197,523 | 41,385 | 35,778 | -81.89% | -13.55% | true | exact match | 134.24 / 171.38 / 142.14 |
| `/api/sites` | 200 | `br` | 135,309 | 28,633 | 23,217 | -82.84% | -18.92% | true | exact match | 16.63 / 63.47 / 23.1 |
| `/api/sites?limit=200` | 200 | `br` | 261,924 | 53,151 | 41,302 | -84.23% | -22.29% | true | exact match | 35.79 / 35.3 / 43.73 |
| `/api/sites?status=active&limit=1000&offset=0&view=sitemap` | 200 | `br` | 189,627 | 40,873 | 38,156 | -79.88% | -6.65% | true | exact match | 130.05 / 132.8 / 128.68 |
| `/api/categories` | 200 | `br` | 104,155 | 19,245 | 17,071 | -83.61% | -11.3% | true | exact match | 5.21 / 26.11 / 24.29 |
| `/api/sites/7c1062f1-.../decision` (Synthesia) | 200 | `br` | 2,551 | 1,231 | 1,035 | -59.43% | -15.92% | true | struct match* | 9.36 / 46.65 / 33.84 |
| `/api/sites/2397a854-.../decision` (剪映专业版) | 200 | `br` | 2,890 | 1,501 | 1,254 | -56.61% | -16.46% | true | struct match* | 9.05 / 16.67 / 16.67 |
| `/api/sites/dbafb24c-.../decision` (Gitee broken) | 200 | `identity`（<1KB） | 633 | 633 | 633 | 0% | 0% | n/a | struct match* | 4 / 2.11 / 1.93 |

* `/decision` 含实时动态时间戳字段（如 `checkedAgeMs`），剔除动态字段后 JSON 结构 100% 一致；5 项边界探针（`HEAD`、`no-transform`、`br;q=0, gzip;q=0.8`、`br;q=0, gzip;q=0`、`gzip;q=0, *`）均符合预期。

#### 3. Web 真实栈 SSR HTML / XML Payload 度量（离线 `node:zlib` 参照）

完整数据：[web-ssr-and-screenshots.json](./web-ssr-and-screenshots.json) · [sitemap-index.xml](./sitemap-index.xml) · [sitemap-topics.xml](./sitemap-topics.xml)

| 路由 | 状态 | Raw (B) | Offline gzip6 (B) | Offline br q5 (B) | `br` vs `raw` | `br` vs `gz` | 关键断言 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `/` | 200 | 967,549 | 240,781 | 115,210 | -88.09% | -52.15% | `</html>`、页脚 `/topics`、`agg=0` |
| `/topics` | 200 | 177,369 | 27,835 | 14,610 | -91.76% | -47.51% | `ItemList`、`agg=0`、页脚 `/topics` |
| `/topics/free-bg-remover` | 200 | 202,257 | 29,699 | 16,959 | -91.62% | -42.9% | `FAQPage`+`ItemList`、`agg=0`、抑制 `Photoroom` `/similar/` |
| `/topics/free-ai-writing` | 200 | 202,130 | 29,307 | 16,432 | -91.87% | -43.93% | `FAQPage`+`ItemList`、`agg=0`、`hasSubLinksBlock=true` |
| `/topics/paper-writing-sites` | 200 | 203,105 | 29,728 | 17,055 | -91.6% | -42.63% | `FAQPage`+`ItemList`、`agg=0` |
| `/topics/track-express` | 200 | 177,943 | 27,217 | 15,682 | -91.19% | -42.38% | `FAQPage`+`ItemList`、`agg=0` |
| `/topics/drama-recommendations` | 200 | 198,131 | 28,019 | 16,045 | -91.9% | -42.74% | `FAQPage`+`ItemList`、`agg=0` |
| `/site/synthesia` | 200 | 141,663 | 29,051 | 19,160 | -86.47% | -34.05% | `核验充分 · 6/7`、`官网核验`、`agg=0` |
| `/site/capcut` | 200 | 147,891 | 30,836 | 19,794 | -86.62% | -35.81% | `fact-sample-gate`、`官网核验`、`agg=0` |
| `/site/gitee` | 200 | 146,277 | 29,284 | 19,427 | -86.72% | -33.66% | `该站点已失效` + `平替`、`agg=0` |
| `/sitemap.xml` | 200 | 2,758 | 450 | 384 | -86.08% | -14.67% | **19 个子片**（含 `topics.xml`） |
| `/sitemap/topics.xml` | 200 | 1,767 | 380 | 326 | -81.55% | -14.21% | **21 个 `<loc>`**（`/topics` + 20 专题，0 假 `lastmod`） |

#### 4. 1920×1080 & 390×844 真实栈截图与 console / broken 审计

共 16 张 PNG 入仓（8 张首屏 + 8 张整页，`apiBridge=331`，`redirectedPrefetch=16`）：

| 截图 | 视口 | `brokenWithSrc` | `emptySrc`* | `consoleErr` | `pageErr` | `hydration` | `overflowX` | `fact-sample-gate` | `missingLocal` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| `topics-1920.png` | `1920x1080` | 0 | 3 | 0 | 0 | 0 | false | — | 0 |
| `topic-free-bg-remover-1920.png` | `1920x1080` | 0 | 3 | 0 | 0 | 0 | false | — | 0 |
| `site-synthesia-deep-1920.png` | `1920x1080` | 0 | 3 | 0 | 0 | 0 | false | `核验充分 · 6/7` | 0 |
| `site-broken-gitee-1920.png` | `1920x1080` | 0 | 3 | 1 | 0 | 0 | false | — | 404 `/similar/gitee.com?_rsc=oaSsGTXebweXWoVL` |
| `topics-390.png` | `390x844` | 0 | 3 | 0 | 0 | 0 | false | — | 0 |
| `topic-free-bg-remover-390.png` | `390x844` | 0 | 3 | 0 | 0 | 0 | false | — | 0 |
| `site-synthesia-deep-390.png` | `390x844` | 0 | 3 | 0 | 0 | 0 | false | `核验充分 · 6/7` | 0 |
| `site-broken-gitee-390.png` | `390x844` | 0 | 3 | 1 | 0 | 0 | false | — | 404 `/similar/gitee.com?_rsc=oaSsGTXebweXWoVL` |

* `emptySrc=3` 均为 `xiaomaomao.min.js` 运行时创建的无 `src` 属性占位节点（`hasSrcAttr: false`），非坏链。

- `/topics`：[1920](./topics-1920.png) / [1920-full](./topics-1920-full.png) / [390](./topics-390.png) / [390-full](./topics-390-full.png)
- `/topics/free-bg-remover`：[1920](./topic-free-bg-remover-1920.png) / [1920-full](./topic-free-bg-remover-1920-full.png) / [390](./topic-free-bg-remover-390.png) / [390-full](./topic-free-bg-remover-390-full.png)
- `/site/synthesia`（`核验充分 · 6/7`）：[1920](./site-synthesia-deep-1920.png) / [1920-full](./site-synthesia-deep-1920-full.png) / [390](./site-synthesia-deep-390.png) / [390-full](./site-synthesia-deep-390-full.png)
- `/site/gitee`（`该站点已失效` + 平替）：[1920](./site-broken-gitee-1920.png) / [1920-full](./site-broken-gitee-1920-full.png) / [390](./site-broken-gitee-390.png) / [390-full](./site-broken-gitee-390-full.png)

> 只读视觉 QA 摘要（8 张关键图纯文本复核，零假星级 / 零 `aggregateRating` / 零破图 / 零整页横向溢出，整页图均可见页脚 `探索 -> 任务专题`）：
> - `/topics`（1920/390）：`共 20 个专题`、`把一件事办完：高频搜索任务专题` 与 3/1 列卡片清晰；390px 右侧浮动 `<` 把手轻触 `3 个专题`。
> - `/topics/free-bg-remover`（1920/390-full）：`免费在线抠图（8 个真实入口）`、对比表（390px 内置水平滚动）、FAQ、相关专题与页脚齐全；`Photoroom` 已抑制 `同类平替` 死链；数据资产观察：首卡 `Adobe Express` 当前仍使用紫色 `Xd` 图标（非 int11 改动）。
> - `/site/synthesia`（1920-full/390）：`6 项事实已核验`、`核验充分 · 6/7`、`官网核验 · 核验于 2026-12-16 官方来源` 清晰；注：`390` 视口图因平滑滚动停在中部，完整徽标与页脚见 `1920-full`。
> - `/site/gitee`（1920-full/390-full）：琥珀色失效横幅 `该站点已失效……下方列有平替推荐`、`查看平替方案 (5)`、`GitHub`（`互为同族平替`）与页脚齐全；既有样式观察：390px 下 `fullPage` 拼接把 `fixed` 底部导航叠在卡片处，且相似卡 `高相关性` 徽章竖折 1 字宽（非 int11 改动）。

### 已知局限与直连探针（诚实披露）

1. **进程内桥接（无 TCP socket / Nginx 反代）**：API `br` 与 Web SSR 均通过进程内框架钩子直驱实测；`route.fulfill(301/308)` 会使 Chromium 跟跳绕过 `page.route` 直击未监听的 `127.0.0.1:3199`，脚本仅对同源重定向在进程内跟跳验证终态（16 次重定向均为 `/site/nav-*` `301 → /site/<slug> → 200`）。公网真实线缆 `content-encoding: br` 须合并部署后实测。
2. **离线外域桩与 SW 屏蔽**：`https://zz.bdstatic.com/linksubmit/push.js` 在离线采集以空 200 JS 桩放行；`serviceWorkers: "block"` 屏蔽 `/sw.js` 以避免离线 `page.route` 无法代理 SW 脚本导致的控制台噪声。
3. **直连 404 探针（不粉饰）**：
   - `/site/nav-d94a251fcba0` → **404**：`navhub-20261226-104158.db` 中千图网（`58pic.com`）以 UUID `63190ceb-151c-498a-9abd-9ef65ed19c4c` 存在（非 `nav-d94a251fcba0`）；页面内未进视口预取故未触发控制台 404。
   - `/similar/photoroom.com` → **404**：已在 `/topics/free-bg-remover` 由 int11 `topicSimilarHref()` 抑制。
   - `/similar/gitee.com` → **404**：`/site/gitee` 仍留 1 条控制台 404，发射点位于 **A4 文件 `apps/web-overlay/src/components/site-detail-view.tsx:473,792`**，按写边界严禁越界修改。
4. **A4/A6 边界**：本轮证据提交仅修改 `deliverables/qa/int11-evidence-1226/`；历史提交 `384d7dec0` 仅在 `og-metadata.test.ts` 登记了 `topics/` 两行，未再触碰 A4/A6 任何文件。
5. **`384d7dec0` 推前 CI 基线状态（19 项红）**：`PR #1709` 在 `384d7dec0` 上共 32 项 check-runs（12 绿 / 1 跳过 / 19 红），待本证据提交推上后盯终局并逐项定性，**绝不写通过**。
