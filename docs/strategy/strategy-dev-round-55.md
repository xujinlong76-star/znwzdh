# 战略轮次55（2026-12-18）静态页收录口径审计 + /weather、/submit 裁决

## 周期与状态实测
- 周期 strategy-dev-hourly，2026-12-18 14:28 CST 起，SEO/流量第一优先，先读 Issue #844 认领（评论 7832513696）。
- main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba` 未变；open PR 134、open issue 4。134 个 open PR changed-files 全量扫描：563 个文件被占，docs 三件套各被 91–113 单占。
- 线上旧部署：apex 301→www，www 首页/health/hub/sitemap/robots 均 200（2026-12-18 14:29 CST curl 实测）。流量无数据源，标无。

## 审计方法
main 原文逐路由对照三方口径：sitemap `STATIC_PATHS`（15 页）× 页面/layout metadata 的 `index:false` × canonical 存在性，共 26 个顶层路由。条件式 noindex（/brief、/marketplace、/scenes 按数据状态切换）单独标注，不误判为恒定 noindex。

## 审计结果（不一致项）
1. **/weather**：默认可索引（metadata 只有 title/description，无 robots）、不在 sitemap、main 无 canonical（#866 在途补 canonical）。页面是客户端组件薄壳（数据客户端调 /api/weather，首屏骨架），内容为 Open-Meteo 通用天气，与「AI 工具选型与工作流」定位无关，无独有可索引内容。线上旧部署实测 200、已有 canonical、无 robots meta。
2. **/submit**：可索引、有 canonical（#892 在途补面包屑 JSON-LD 与 metadata 对齐），但不在 sitemap STATIC_PATHS；首页有静态内链「网站投稿」。投稿页是供给侧入口，可索引口径本身成立，缺 sitemap 申报。
3. **/similar**：可索引、不在 sitemap（main），已由 #903（进 STATIC_PATHS）+ #884（canonical/?q= noindex）+ #863 在途覆盖，不重复。
4. 其余路由三方口径一致或已由在途单覆盖（/about、/drama、/privacy、/terms canonical 由 #866 覆盖；noindex 页 /ask、/compare、/custom、/favorites、/import、/offline、/pack、/search 均不在 sitemap，正确）。

## 深研证据（采集 2026-12-18）
- 官方口径转引交叉核对（非直读原页，如实标注）：robots.txt 管抓取、noindex 管收录；Disallow 后爬虫读不到页面 noindex，已收录 URL 可能以裸链接形态残留——本站 robots.ts 注释已确立同一分工（私密/工具页走页面级 noindex、刻意不 Disallow）。
- 同行（只学方法，官方流量缺失、第三方估算 C 级）：搜选 sxuan 以「国内直连+真免费」清单页承接 P0 词簇（129 款、46 款国内直连，页面明示口径与更新时间）；aigongjuwang.cn/cn、toolifai.com/cn-tools 均以独立「国内可用」承接页 + 口径说明页做收录面。共同点：收录面只给与定位相关的承接页，工具型薄页不进收录面。本站 /cn-direct 已由 #854/#871 在途承接同一词簇，不重复建页。

## 价值门裁决
- **/weather 改 `noindex, follow`**：过门。理由：客户端薄壳无 SSR 独有内容、与定位无关、通用天气词簇无胜算且稀释主题；follow 保留内链传递；不 Disallow（保 noindex 可读，与本站分工一致）；不进 sitemap。#866 给它补 canonical 本身无害（noindex 页 canonical 可保留），但验收 #866 时应知悉 weather 后续将转 noindex。
- **/submit 进 sitemap STATIC_PATHS**：过门。理由：可索引口径已定（#892），sitemap 申报与口径对齐，零新页。
- **本轮不硬开代码 PR**：weather/page.tsx 被 #945/#866 占（同 generateMetadata 区）、sitemap-entries.ts 被 6 单占（#903/#856 同 STATIC_PATHS 数组区）。在 134 个 open PR 下再叠同 hunk 冲突单，合并成本高于收益；裁决与实施规格先行，排队串行。

## 排队实施规格（下一轮/合入后第一动作）
1. #866 合入后：weather/page.tsx generateMetadata 加 `robots: { index: false, follow: true }` + 守卫测试断言（仿 seo-submit-indexation.test.ts 形态），一文件一单。
2. #903 或 #856 任一合入后：STATIC_PATHS 加 `/submit`（不加 /weather），同步 indexation-policy 守卫断言。
3. 验收时复核：部署后 curl /weather 应见 noindex meta、sitemap 应含 /submit 不含 /weather。

## 八态与用户项
研究/方案完成；开发/测试/PR（代码）排队未做；本报告 PR 已创建未合并等用户验收；独立复核/部署/收录读数未完成。用户项不变：验收合并在途 PR（134 单，共享基线红待先解）、服务器重部署、密钥对齐 #752、站长平台验证与 sitemap 提交、IndexNow/GA 配置、runner 恢复。下一轮第一动作：先读 #844 最新认领防重复，查 #866/#903/#856 是否已合入，合入则按上规格串行实施。
