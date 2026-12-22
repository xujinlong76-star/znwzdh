# fixall 2026-12-22 11:47 周期报告

## 实测状态（11:47–12:05 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 327、open issue 4、draft 10、dependabot 0、CodeQL 11、runner 4/4 online。
- 线上 www 首页 200（旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`，与 main 分叉不变）；流量/收录无数据源，标无。
- #1019 open、mergeable clean、24 success + 1 skipped，居验收队首未合（CI/门禁类，不进自动合并）；#1109 blocked（18 success / 12 failure / 1 skipped）零变化——即梦/Vidu 促销价 2026-12-23 起 stale，宜此前验收。
- 近单 CI：#1247/#1249/#1250 blocked（存量红集），#1251/#1252 尚有 in_progress，未终局不算通过。
- 认领评论：#844 issuecomment-7936340946。

## 本周期两切片（三线并行扫描：SEO / API / CodeQL，各亲验、无在途覆盖）
1. **SEO：/pub/[slug] og:image 指向不存在的路由必 404**（SEO 第一优先）：`pub/[slug]/page.tsx:115` ok 态传 `imageUrl: ogImageUrl(canonical)`，即 `/pub/{slug}/opengraph-image`，但该目录无 `opengraph-image.tsx`（全仓仅 category/collections/marketplace/scenes/site/tags 六家族有）；`pageShareMetadata` 把这张 404 图写进 og/twitter 压过品牌卡，降级分支不指图反而正常。守卫 `og-share-image.test.ts` 清单手写、pub 从未入册（scenes 有文件也未入册）。#1230 diff 已核只动 og-metadata 测试与三件套，未覆盖。修复：新增 `pub/[slug]/opengraph-image.tsx`（仿 collections 先例，hubGetProbe 同端点、ogShareCard 统一构图、取不到出通用卡不编造）；守卫 ROUTES/PAGES 补 pub 与 scenes 两家族。
2. **API：插件六处路由 offset 无上界直达 SQL**：`p1-market-browse.ts` 五处 + `p3-versions-and-reviews.ts` 一处手写 `Math.max(0, parseInt(q.offset) || 0)`，绕过 `shared.ts parsePagination` 的 100_000 钳制，仓储层 `listPlugins/listPluginReviews` 同样只钳下界；`offset=999999999999999999999`（parseInt → 1e21）原样进 SQL OFFSET，PG bigint 溢出 / SQLite REAL 绑参 datatype mismatch → 500（shared.ts 注释明文警告口径）。#1247/#1249 文件清单已核未触及插件路由。修复：六处统一 `Math.min(100_000, …)`，回显钳后值；新增回归 `apps/api/test/plugin-offset-clamp.test.ts`。
3. **CodeQL 11/11 已有在途覆盖**（#829/#831/#1085/#1092/#1102，标题级核对），不重复开单；建议验收时优先核 #829/#831 两张 12-17 旧单 mergeable/CI。

## 本地验证
- `pnpm install --frozen-lockfile`：依赖装齐，prepare 钩子因 hooksPath=/dev/null 已知环境差异失败（不改全局安全设置）。
- vitest 定向：`plugin-offset-clamp` 2 passed；mirror:web 生成镜像后 `apps/web/test/og-share-image.test.ts` 30 passed（新增 pub/scenes 守卫用例）。
- 新 OG 文件 esbuild 语法校验通过；`check:overlay` 报 3 处漂移，为 main 存量（apps/web 三个已跟踪文件与 overlay 不一致，本轮 mirror 实测同集），非本轮引入，未卷入本 PR。
- 生成物三件套重生成（CODEBASE_FILE_INDEX / docs-index / metrics）。

## 队列与用户项（不变）
- PR 默认不自动合并等逐单验收（safe-merge 例外不属本任务）；部署三门、CRON_SECRET 对齐、P0-CD-0 取证、生产台账 CSV、站长验证/sitemap 提交、llms.txt 裁决、#854/#871 A/B 均为用户项，只登记不代做。
- 下周期候选：验收/解锁 CodeQL 五单（#829/#831 先核）；#1109 赶 12-23 stale 前；继续 SEO 词簇与全仓深挖轮换。
