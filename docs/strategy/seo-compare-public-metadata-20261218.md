# 战略轮次44：/compare 元数据与 U-7 公开化对齐（#844）

采集时间：2026-12-18 03:28–03:45 CST。基线 main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`；线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（apex 301→www，www 首页 200/812,992B，health ok）。open PR 80、issue 4、dependabot 0、CodeQL 9、4 台 runner 全 offline（CI queued 不算通过）。流量无数据源，标无。

## 价值门（过）

- P0 词簇「X和Y哪个好 / 对比」承接工具是 `/compare`（台账轮次26 核验五格）。U-7 后匿名可公开对比（`compare/page.tsx` 头注释、CompareHeader），但 layout 元数据仍是去门槛前私人时代口径：
  - description「并排对照我收藏的 2–4 个同类站点：…与我的备注」——备注/迁移只在 favorites 模式渲染，公开分享卡与搜索摘要却宣称私人内容；
  - robots `noindex,nofollow`（全站仅 3 处 `follow:false`，另两处为插件预览 iframe、视频降级）——分享出去的对比链接向 `/site` 详情页的内链权重被挡，与 `/search`「noindex,follow 保留详情内链」先例分裂；
  - 无 canonical，`?siteIds=` 参数变体无收敛。
- 避让：审计候选 /drama canonical 已被 #866 覆盖、/scenes/[id] 降级已被 #869 覆盖、/hot 降级已被 #873 覆盖（逐 PR files 核对），本轮不碰。

## 同行与官方口径（03:30–03:40 CST 深研）

- ai-bot.cn：分类+任务专题+条目三层承接，流量无官方来源标无。
- Futurepedia：分类指南+筛选/比较+详情字段链；流量第三方估算 10.6万–54.4万/月互相冲突，不作官方。
- Toolify.ai：规模化目录+榜单，估算冲突严重，不学付费 dofollow 与薄页扩张。
- Google Search Central：canonical 为强规范化信号、sitemap 为弱信号；不要用 noindex 选 canonical；筛选组合不入索引；软 404 应真 404；ItemList 通用列表不等于轮播富结果。优先级：索引口径 > BreadcrumbList > ItemList。
  - https://developers.google.com/search/docs/crawling-indexing/consolidate-duplicate-urls
  - https://developers.google.com/crawling/docs/faceted-navigation

## 落地切片

- `apps/web-overlay/src/app/compare/layout.tsx`：robots 改 `noindex,follow`（参数组合仍不收录、不进 sitemap、不进底栏导航不变）；description 改公开核验维度（免费额度/国内可用/商用/中文/水印，缺失写“暂无”，不排名不打分）；补 `alternates.canonical: '/compare'`（同 /search 收敛口径）。
- `apps/web-overlay/test/compare-page-guard.test.ts`：守卫同步新口径，新增防回退断言（不得 `follow:false`、不得「我收藏的/我的备注」）。
- 镜像 `apps/web/` 由 vendor 同步，生成物三件套重生成。

## 八态

研究/方案/开发完成；测试见 PR 说明；已创建 PR 后等用户验收；部署/收录读数未发生。用户项不变：重部署当前 main、站长平台验证与 sitemap 提交、runner 恢复、密钥对齐。
