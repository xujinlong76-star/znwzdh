# 战略轮次45：站点详情页 WebPage 主实体 + dateModified（#844）

采集时间：2026-12-18 04:28–04:45 CST。基线 main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`；线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（apex 301→www，www 首页 200/812,992B/TTFB 1.54s，sitemap 896,559B/7,652 loc）。流量无数据源，标无；不宣称超越同行。

## 缺口与价值门（过）

#844 P0 代码侧登记「详情页结构化数据缺 dateModified（仅面包屑 + FAQ 呈现）」。源码核实：`site/[id]/page.tsx` 只渲染 Breadcrumbs（BreadcrumbList），决策区 FAQPage 在客户端组件内；页面本身无 WebPage 主实体、无 datePublished/dateModified。详情页是 sitemap 主体，新鲜度信号此前只有 sitemap lastmod 一路。Google 官方 byline 日期规范（Search Central，2025-12-10 更新，2026-12-18 采集）：可见日期与结构化日期须一致、不得写未来日期、日期须描述页面本身的发布/更新；提交/标记不保证收录与展示。

## 落地切片

- `lib/seo/json-ld.ts` 新增纯函数 `siteWebPageLd`：WebPage + @id/url/name/description/inLanguage/isPartOf(WebSite)；datePublished/dateModified 只取中枢真实 createdAt/updatedAt（与 sitemap lastModified 同源同口径：秒/毫秒兼容、非法或未来 >24h 省略、updatedAt 早于 createdAt 省略 dateModified）；不写 aggregateRating/offers/review。
- `site/[id]/page.tsx`：仅取数成功时经 `configuredSiteOrigin()` + `JsonLd` 渲染（降级壳不输出；不读 headers，不拖动态渲染，与 Breadcrumbs 同口径）。
- `site-detail-view.tsx`：档案区新增可见「更新时间」行，与 dateModified 同源同守卫（未来/非法/早于收录整行不渲染），满足可见与结构化日期一致。
- 守卫测试 `test/json-ld.test.ts` +5 条（真实日期、秒级兼容、非法/未来省略、脏行省略、编码/回退/截断）。

## 八态

研究/方案/开发/测试/PR 见 PR 回链；独立复核、用户验收、部署、收录读数未完成。PR 保持未合并等用户验收，不自动合并。部署后验收：详情页源码含 WebPage JSON-LD 且 dateModified 与 sitemap lastmod、可见更新时间三者一致；站长平台收录读数以部署后数据为准，不承诺流量数字。

## 用户项（不变）

重部署当前 main、站长平台验证与 sitemap 提交、IndexNow/GA 配置、runner 恢复（3 台 linux offline）。本切片无新增用户项。
