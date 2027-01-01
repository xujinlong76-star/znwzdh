# PR #1709 证据单与草稿：`feat/int11-split-1226`（绑定代码 head `0925adaa4`）

> 本文件为入仓 PR 草稿与补证说明（**未自行合并、未部署、未碰 secrets、未撞 A6/A5/CSP 文件**）。
> **结论口径**：PR #1709 当前仍处于 **NOT VERIFIED / CI 有存量红**（新证据提交推上后须盯终局并对存量红逐项定性，**绝不写通过**）。

## Title

`feat(int11): longtail 20 topics, trust sample gate, archive/collection guards, CodeQL #358/#359, pure-Node brotli`

## Metadata

- **PR**: [#1709](https://github.com/xujinlong76-star/znwzdh/pull/1709)
- **Source branch**: `feat/int11-split-1226`
- **Base branch**: `github/main@1ef2bcecb2c2a291410c19fe3c8cee1609d53f9c`（`0	13`：落后 0 / 领先 13 个提交）
- **最新合并 head（已合流 `main@1ef2bcecb`，零冲突）**: `2a1358c91d61985842ae5b7bd9a9f4e5f25aadd0`
- **代码 head（本轮全部测试、构建、API `br`、SSR 与 16 张截图均绑定此 SHA）**: `0925adaa495e5062907d02c981f1ec1f467dc8f9`
- **Commit chain（相对 `github/main@fc9b51f4e`）**:
  - `f3bf02b85` — 21 个纯净增量文件（自 `feat/integration11-1225@b9671f27a` 剥离 PR #1652 历史）
  - `10209fa38` — 移除静态 `.br` 死产出、补行为级 SSR 守卫、入仓 387 文件丢弃对账清单
  - `e176804c6` — 首批补证产物
  - `91c11b1c9` — 合流 `main@429b06da5`
  - `c40723c25` — 抑制专题页失效站 `/similar/` 404 死链与 16 图重采
  - `30433819c` — 合流 `main@b8577b19d`、还原文档生成物、修复边界与 `/topics` 错误边界
  - `aab457091` — 绑定 `30433819c` 的旧版补证提交
  - `f08cc412f` — 合流 `main@ebcd0eede`（#1704/#1705）
  - `384d7dec0` — 清零 PR #1709 全部 5 项自身 CI 红并合流 `main@fc9b51f4e`（#1706/#1707/#1708）
  - `724f287d6` — 绑定 `384d7dec0` 的旧版补证提交（存在 E2 CRLF 哈希失配与 `/site/gitee` 404 控制台红）
  - `0925adaa4` — **本轮收口代码提交**：修复 `site-detail-view.tsx:473` 非 `active` 站 `/similar/<domain>` 死链发射（与同文件 `822` 行 `/tags/` 门控同口径，零增行保持 1784 行）、修复 E2 `guard-red-to-green.txt` CRLF→LF 哈希失配、在 `int11-trust-gate-1226.test.ts` 补两条 RED→GREEN 守卫
  - `677e3003e` — 绑定 `0925adaa4` 的全量 LF 证据、API `br` 日志与 16 张截图检查点
  - `2a1358c91` — 无冲突自动合流最新 `github/main@1ef2bcecb`（41 个提交，`sitemap-server.ts` 保留双方 `topicEntries` 与 `startShardGeneration`，生成物三件套零差异）
  - 本证据提交（紧接 `2a1358c91`，补记合并后 15/15 定向测试、静态门禁与双端 `typecheck` 实跑结果及精确 LF 哈希索引）
- **Draft status**: Pending CI terminal verification & human review（**不合并不部署**）

---

## Body

### 摘要

本 PR 为 `feat/integration11-1225@b9671f27a` 的纯净增量拆分，保留核心净增量代码/测试/清单文件（相比共同基底 `383637347` 精确丢弃 **387** 个文件，详见 [docs/strategy/int11-dropped-files-2026-12-26.md](../../../docs/strategy/int11-dropped-files-2026-12-26.md)），并已合流最新 `github/main@fc9b51f4e`。

本轮收口（绑定代码 head `0925adaa4`）完成以下修复与实测重采：
1. **E2 哈希修正（先红后绿）**：`724f287d6` 中 `README.md` 记录了 Windows 工作树 CRLF 版 `guard-red-to-green.txt`（`28,387` B / `66ff7e1c168a8154`），与 Git LF blob（`28,246` B / `6272298f644fee46`，差 141 个 CRLF）失配；已全量强制 LF 行尾并在 `int11-trust-gate-1226.test.ts` 加常驻守卫（`README.md` 索引 + `web-ssr-and-screenshots.json` SHA-256 + 文本文件零 CRLF）。
2. **`gitee` `/similar/gitee.com` 死链真修 + 真站核验（先红后绿）**：
   - 真站 `https://gitee.com/` 返回 **HTTP 200**；生产 `https://www.58q8.com/api/similar?q=gitee.com` 返回 **200**（`matchType: exact-site`, `status: active`, `health.ok: true, httpStatus: 200`）；`https://www.58q8.com/site/gitee`（200，`已失效: false`）与 `https://www.58q8.com/similar/gitee.com`（200）均正常。
   - 真站 `https://www.58q8.com/site/photoroom` 返回 **200**（`已失效: true`），但仍发射 `/similar/photoroom.com`；而 `https://www.58q8.com/api/similar?q=photoroom.com` 返回 `matchType: topic-discovery, items: 0`（旧生产无 `detail-gate` 时呈软 404，部署后变真 404）。
   - 本地备份库 `navhub-20261226-104158.db` 中 Gitee 被标为 `broken` 系本机 Clash/TUN fake-IP `198.18.3.82` 触发受保护地址拦截 + 1 次 10s 超时（不篡改备份库真实状态）。
   - 真正根因：`packages/core/src/similar-sites.ts:585`（`resolveSiteByLookupQuery`）只匹配 `status === "active"` 站点作为 lookup 目标，而 `apps/web-overlay/src/components/site-detail-view.tsx:473` 无条件发射 `similarTopicHref(site.url)`（未像同文件 `822` 行 `/tags/` 那样对非 `active` 站抑制）。已做单行最小修复（零增行、零撞 A4/A5/A6/CSP 文件）：非 `active` 站返回 `null`，`active` 站保持 #844 平替内链。
3. **重采全套证据绑定 `0925adaa4`**：RED→GREEN 守卫日志、12 个定向套件（137/137 过）、12 项静态门禁、官方前后端 `typecheck`、Web `eslint`、隔离 `next build --webpack` + `bundle-budget` + `isr-routes`、API `br` 运行时实测（10 端点 + 5 边界探针）、12 条 SSR/XML、3 条 404 探针及 16 张 1920/390 真栈截图。

### 验证结果（全部绑定代码 head `0925adaa4`）

#### 1. 先红后绿、定向测试、静态门禁、typecheck、eslint 与构建产物门禁

原始日志：[guard-red-to-green.txt](./guard-red-to-green.txt) · 构建摘要：[next-build-webpack-summary.txt](./next-build-webpack-summary.txt)

| 检查项 | 结果 | Exit | 说明 |
| --- | --- | ---: | --- |
| 新增 2 条守卫 **RED**（修复前） | **2 failed / 6 passed (8)** | 1 | 精准命中 `site-detail-view.tsx` `similarHref` 未门控与 `guard-red-to-green.txt` 含 CRLF |
| 12 个定向 vitest 套件 **GREEN**（修复后） | **12 passed (12) · 137 passed (137)** | 0 | `int11-trust-gate-1226` (8/8) / `seo-similar-topic-link` / `broken-detail-notice` / `longtail-topics-1225` / `similar-soft404` / `mobile-touch-targets` / `homepage-slim-1212` / `http-compression` / `archive-anon-guard` / `coverage-critical-routes` / `graph-archive-api` / `precompress-static` |
| `csp-policy` / `en-html-lang-changelog-1224` / `speculative-hash-calc` / `site-sub-links` / `check-icon-coverage.test.ts` | **全过** | 0 | 59/59（含 similar 回归批）与 38/38（图标覆盖+子站） |
| `check-import-boundaries` / `check-client-node-imports` / `check-core-mirrors` / `check-generated-consistency --source-only` / `check-quarantine --strict` / `check-no-explicit-any` / `check-public-asset-size` / `check-pseudo-guards` / `check-comment-only-assertions` / `check-icon-coverage` | **10/10 全部通过** | 0 | 另有 `check-hooks-fresh` / `check-syntax --staged` / `check-deps-integrity` (934 包) / `fix-mock-hygiene` 全过 |
| `check-file-line-ratchet` | **FAIL（20 项违规）** | 1 | `main` 存量红；`site-detail-view.tsx` 保持 `1784 → 1784`（+0 行） |
| `check-no-raw-palette` | **FAIL（1 项可收紧）** | 1 | `main` 存量红：仅 `search-palette-presentation.tsx` `138 → 111` |
| `fullscan-a8-visit-reporting.test.ts` | **FAIL（7 项违规）** | 1 | `main` 存量红：7 处全在非 int11 文件（`home-task-capsule-hub` / `search-palette-presentation` / `spotlight-presentation` / `components/site-sub-links` / `task-intel-bar`） |
| 官方后端 `typecheck`（`scripts/typecheck.mjs`） | **6 个包通过，0 错误**（25.5s） | 0 | TypeScript 7.1.2 native |
| 官方前端 `typecheck`（`scripts/check-frontend-typecheck.mjs`） | **0 错误（阈值 0）** | 0 | — |
| 定向 `eslint` / 全量 Web `eslint . --max-warnings 316` | **0 错误 / 154 警告** | 0 | 定向 3 文件 0 错误 / 2 既有警告（`site-decision-kit.tsx:297`、`site-detail-view.tsx:205`） |
| 隔离 `next build --webpack`（`NEXT_DIST_DIR=.next-int11-close`） | **BUILD_EXIT=0**（214/214 页） | 0 | 构建后已删 `.next-int11-close` 并清理 `tsconfig.json` |
| `check-bundle-budget` / `check-isr-routes` | **全过** | 0 | 全部路由在预算内；9 条收录型路由全部通过 |
| 文档生成物三件套 diff vs `github/main` | **空（零差异）** | 0 | 符合方案 B2；Commit A 仅因 B2 与 `pre-commit` 的 `gen-docs-index/metrics --check` 死锁使用 `NAVHUB_SKIP_PRECOMMIT=1`（`0 --no-verify`） |

#### 2. API 运行时 `br` 端点原始日志 & Payload 实测

- 原始日志：[br-endpoint-raw.txt](./br-endpoint-raw.txt) · JSON 指标：[api-payload-metrics.json](./api-payload-metrics.json)
- 真实 SQLite `.backup()` 副本（`navhub-20261226-104158.db`：6,760 站 / 6,520 active / 239 broken / 1 pending / 77 plugins / 66 favorites / 17,486 health_checks），进程内 `buildServer(ctx) + registerCompression(app)` + Fastify `app.inject()`。
- 10 端点全部 `200`，8 个 >1KB 端点均返回 `content-encoding: br` 且 `localBrQ5MatchesWire: true`，全部解压校验为 `exact-byte-match` 或 `struct-match-ignoring-dynamic-ts`；2 个 <1KB 端点（`/api/health` 622 B、`/api/sites/.../decision` Gitee 633 B）按阈值保持 `identity`；5 项边界探针全部符合预期。

#### 3. Web 真实栈 SSR HTML / XML Payload 度量（离线 `node:zlib` 参照）

完整数据：[web-ssr-and-screenshots.json](./web-ssr-and-screenshots.json) · [sitemap-index.xml](./sitemap-index.xml) · [sitemap-topics.xml](./sitemap-topics.xml)

| 路由 | 状态 | Raw (B) | Offline gzip6 (B) | Offline br q5 (B) | `br` vs `raw` | `br` vs `gz` | 关键断言 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `/` | 200 | 582,761 | 134,147 | 114,701 | -80.32% | -14.5% | 页脚 `/topics`、`agg=false` |
| `/topics` | 200 | 122,378 | 20,150 | 14,122 | -88.46% | -29.92% | `ItemList`、`agg=false`、页脚 `/topics` |
| `/topics/free-bg-remover` | 200 | 137,850 | 21,472 | 15,541 | -88.73% | -27.62% | `FAQPage`+`ItemList`、`agg=false`、`pSim=false` |
| `/topics/free-ai-writing` | 200 | 137,620 | 21,168 | 15,360 | -88.84% | -27.44% | `FAQPage`+`ItemList`、`agg=false`、`sub=true` |
| `/topics/paper-writing-sites` | 200 | 138,408 | 21,494 | 15,597 | -88.73% | -27.44% | `FAQPage`+`ItemList`、`agg=false` |
| `/topics/track-express` | 200 | 121,569 | 19,777 | 14,955 | -87.7% | -24.38% | `FAQPage`+`ItemList`、`agg=false` |
| `/topics/drama-recommendations` | 200 | 135,119 | 20,378 | 15,301 | -88.68% | -24.91% | `FAQPage`+`ItemList`、`agg=false` |
| `/site/synthesia` | 200 | 147,560 | 28,363 | 19,765 | -86.61% | -30.31% | `核验充分 · 6/7`、`sSim=true`、`agg=false` |
| `/site/capcut` | 200 | 153,788 | 29,925 | 19,923 | -87.05% | -33.42% | `FAQPage`、`agg=false` |
| `/site/gitee` | 200 | 152,039 | 28,639 | 19,533 | -87.15% | -31.8% | `brk=true`（`该站点已失效`）、**`gSim=false`**、`agg=false` |
| `/sitemap.xml` | 200 | 2,739 | 449 | 380 | -86.13% | -15.37% | **19 个子片**（含 `topics.xml`） |
| `/sitemap/topics.xml` | 200 | 1,746 | 377 | 318 | -81.79% | -15.65% | **21 个 `<loc>`**、0 假 `lastmod` |

#### 4. 1920×1080 & 390×844 真实栈截图与 console / broken 审计

共 16 张 PNG 入仓（8 张首屏 + 8 张整页；`totalApiBridgeCalls=267`，**8/8 全部 `consoleErr=0`、`pageErr=0`、`hydration=0`、`overflowX=false`、`missingLocal=0`**；`/api/hub/*` 经进程内 Fastify 真实桥接）：

| 截图 | 视口 | `brokenWithSrc` | `emptySrc`* | `consoleErr` | `pageErr` | `hydration` | `overflowX` | `missingLocal` | `similarLinks` |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | ---: | --- |
| `topics-1920.png` | `1920x1080` | 0 | 3 | 0 | 0 | 0 | false | 0 | `[]` |
| `topic-free-bg-remover-1920.png` | `1920x1080` | 0 | 3 | 0 | 0 | 0 | false | 0 | 4 存活站（无 `photoroom.com`） |
| `site-synthesia-deep-1920.png` | `1920x1080` | 8† | 3 | 0 | 0 | 0 | false | 0 | `["/similar/synthesia.io"]` |
| `site-broken-gitee-1920.png` | `1920x1080` | 0 | 3 | 0 | 0 | 0 | false | 0 | **`[]`**（已清零死链与 404） |
| `topics-390.png` | `390x844` | 0 | 3 | 0 | 0 | 0 | false | 0 | `[]` |
| `topic-free-bg-remover-390.png` | `390x844` | 0 | 3 | 0 | 0 | 0 | false | 0 | 4 存活站（无 `photoroom.com`） |
| `site-synthesia-deep-390.png` | `390x844` | 0 | 3 | 0 | 0 | 0 | false | 0 | `["/similar/synthesia.io"]` |
| `site-broken-gitee-390.png` | `390x844` | 0 | 3 | 0 | 0 | 0 | false | 0 | **`[]`**（已清零死链与 404） |

* `emptySrc=3` 为 `xiaomaomao.min.js` 运行时创建的无 `src` 属性占位节点（`hasSrcAttr: false`），非坏链。
† `site-synthesia-deep-1920.png` 的 8 项均为 `loading="lazy"` 的 `/brand-icons/*` 在 150ms 步进快照瞬间尚未解码完结（`missingLocal=0`、`consoleErr=0`，同组 `390` 为 `0`，且只读视觉 QA 确认 `site-synthesia-deep-1920-full.png` 全部图标清晰显示）。

- `/topics`：[1920](./topics-1920.png) / [1920-full](./topics-1920-full.png) / [390](./topics-390.png) / [390-full](./topics-390-full.png)
- `/topics/free-bg-remover`：[1920](./topic-free-bg-remover-1920.png) / [1920-full](./topic-free-bg-remover-1920-full.png) / [390](./topic-free-bg-remover-390.png) / [390-full](./topic-free-bg-remover-390-full.png)
- `/site/synthesia`（`核验充分 · 6/7`）：[1920](./site-synthesia-deep-1920.png) / [1920-full](./site-synthesia-deep-1920-full.png) / [390](./site-synthesia-deep-390.png) / [390-full](./site-synthesia-deep-390-full.png)
- `/site/gitee`（`该站点已失效` + 平替，0 死链 / 0 控制台 404）：[1920](./site-broken-gitee-1920.png) / [1920-full](./site-broken-gitee-1920-full.png) / [390](./site-broken-gitee-390.png) / [390-full](./site-broken-gitee-390-full.png)

> 只读视觉 QA 摘要（12 张关键图纯文本子代理审查，零破图 / 零乱码 / 零整页溢出 / 零假星级）：
> - `/topics`（1920/390 全页）：`共 20 个专题`、5 组 20 卡（`AI效率` 3 + `图片设计` 4 + `办公学术` 7 + `生活查询` 3 + `开发开源` 3）及页脚 `探索 -> 任务专题` 清晰齐全。
> - `/topics/free-bg-remover`（1920/390 全页）：`免费在线抠图（8 个真实入口）`、6 列 8 行对比表（390px 内置水平滚动）、3 条 FAQ、相关专题与页脚 `任务专题` 齐全；`Photoroom` 在 1920/390 均无 `同类平替` 死链。
> - `/site/synthesia`（1920/390 全页）：`核验充分 · 6/7`、6 条 `官网核验` + 1 条蓝色 `实测`、`Synthesia 平替与相似网站` 正常保留，全部图标清晰。
> - `/site/gitee`（1920/390 全页）：琥珀色 `该站点已失效` 横幅、`GitHub`（`官方认证平替`）及 8 张相似卡/6 同类卡/6 KNN 卡图标全部清晰；1920/390 均已无 `Gitee 码云 平替与相似网站` 死链。既有样式观察：390px 整页拼接图上 `position: fixed` 底部导航栏叠在首屏底沿（非本次改动引入）。

### PR #1709（`724f287d6`）CI 终局回读与覆盖率基线局限（诚实披露）

- 公开 REST API 当前匿名限流（HTTP 403 `x-ratelimit-remaining: 0`，重置戳 `1798301469`），未碰 secrets / 无 `gh` CLI；通过单次公开网页抓取解析 `PR #1709@724f287d6` 全部 31 项 check-runs（11 绿 / 1 跳过 / 19 红）：
  - **`覆盖率门禁（W1 ratchet · coverage-thresholds.json）`**：子步骤「覆盖率阈值判定」**0 条错误**（仅 10 条 `criticalFiles` `<1pp` 近线预警：`audit.ts` lines 100.00%、`ai-find.ts` / `ai-chat.ts` / `aliases.ts` / `config.ts` functions 100.00%、`auth.ts` branches 92.86% / functions 100.00% / lines 100.00%、`server.ts` branches 86.82% / lines 96.26%）；job 标红来自前置步骤「全量测试（含覆盖率插桩）」退出码 1（含多项 `main` 存量测试红）。
  - **对 `main` 逐名 delta 局限**：`coverage-summary` artifact（52.5 KB）需登录下载，且 `github/main@fc9b51f4e` 的 CI run `51925352208` 仍处于 `queued` 状态（前两提交 `e5db4f443`/`cbe6839d0` 无公开覆盖率明细），因此无法从公开面读取 `main` 基线逐名 delta；待 CI 终局且产物可下载后补齐。
  - **分支可归因红定性**：`test-sqlite`（3 分片）中已确认 `og-metadata`（3 项：`locale`/ `changelog` / `en`）、`route-state-coverage`（2 项：`en`）、`fullscan-a8`（7 处非 int11）、`content-json-strict`（`changelog.json` 短转义 `\\u`）等多项属 `main` 存量；`test-web` 拦在 `no-raw-palette`（`search-palette-presentation.tsx 138→111`）；`verify-gates` 拦在 `file-line-ratchet`（20 项违规，`site-detail-view.tsx` 本轮零增行）；`test-e2e` 8 分片全部因 `config.webServer` 启动失败（`changelog.json` Turbopack 报错）；`links-pr` 为 `lychee` exit 2（本分支 3 个 `.md` 共 25 条站内相对链接实测 0 死链）。
- **推送后新 head CI 状态**：本证据提交推送后将单次低频回读新 head 状态（若仍在排队/运行，如实标注 `NOT VERIFIED`）。

### 合并 `main@1ef2bcecb` 复验（`2a1358c91`）

- **15 个定向 vitest 套件**：**15 passed (15) · 187 passed (187)**（exit 0，含 `sitemap-deadline.test.ts` 与 `int11-trust-gate-1226.test.ts`）。
- **静态门禁**：9/12 PASS（含 `check-generated-not-in-pr` 检查 53 路径 0 生成物与 `check-comment-only-assertions`）；其余 3 项均系 `main@1ef2bcecb` 存量/新引入（`check-generated-consistency` 因 `main` 改 `driver.ts`、`check-no-raw-palette` 因 `main` `sites-directory-filterable-grid.tsx` +4、`check-file-line-ratchet` 20 项且 `site-detail-view.tsx` 零增行）。
- **双端官方 `typecheck` 与定向 `eslint`**：后端 6 包 0 错（143.5s）、前端 0 错、4 文件 `eslint` 0 错 / 2 既有警告。
- **证据绑定说明**：16 张 1920/390 截图、API `br`、隔离 webpack 构建与 SSR JSON 采集于 `0925adaa4`；`fc9b51f4e..1ef2bcec` 未改 `topics` / `site-detail-view` / `site-decision-kit` / `footer` / `http-compression` / `archive` / `collections`（`navigation.json` 仅本地化 17 站外链 favicon）。
