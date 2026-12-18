# 战略研发轮次51（2026-12-18）单数/直觉别名 308 收口

## 状态实测与遗留债务（开工 checkpoint，2026-12-18 10:28–10:47 CST）
main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba` 未变；open PR 105→107（并发线推进）、issue 4（#844/#752/#720/#202）；dependabot 0、CodeQL 9；runner 4 台 online idle。线上旧部署 `b3c421dc`，apex 301→www，www 首页 200/813,907B，health ok，sitemap 7,652 loc。流量无数据源，标无。原候选 scenes 详情降级 noindex 已被 #869 覆盖、pub/compare 降级已被 #869/#879 覆盖，本轮不重复；pub/compare 分享卡等 #869/#879 验收后排（同文件冲突）。本切片取 fixall 10:17 登记的零占用储备候选，#844 认领评论 7828379663。

## 多线程分线
A 线占用核查（105 open PR 全量 changed-files）；B 线深研（Google noindex/OG 一手口径与同行）；主线代码审计、别名实测、价值门与落地。串行点：占用结论决定切片、认领后开发。

## 知识掌握（采集 2026-12-18）
事实：Google 口径永久服务端重定向（301/308）是把用户与搜索导向正确页的最佳方式、为强 canonical 信号且不损失 PageRank；应一跳到最接近的等价页，大批旧 URL 倾倒首页可能被判 soft 404；重定向至少保留一年。Next.js `permanent: true` 即 308 并保留请求方法。仓内既有教训：配置层 redirects 依赖 routes-manifest，standalone 产物陈旧会静默失效，故 proxy 运行时判定 + 配置双保险、守卫同时盯两边（lib/public-alias-redirects.ts 文件头，2026-12-13 实测）。现网实测（2026-12-18）：`/tag/ai`、`/collection/x`、`/scene/edit-video`、`/feed`、`/rss` 均 404。同行同日响应头实测：ai-bot.cn `/tag/ai` 404、aigc.cn 同路径 200、Toolify 410——三家别名口径不一致，官方流量数据全部缺失（估算不写官方、不宣称超越）。

## 价值门（过）
服务对象：按单数拼 URL 的访客、收藏/外链与订阅工具；规范路由是复数形（/tags、/collections、/scenes），单数拼法是最自然叫法，现全撞 404，等于把已产生的发现意图丢弃。八条别名全部一跳到最接近等价页（/tag→/tags、/tag/:slug→/tags/:slug、/collection→/collections、/collection/:slug→/collections/:slug、/scene→/scenes、/scene/:slug→/scenes/:slug、/feed→/feed.xml、/rss→/feed.xml），不倾倒首页；改动面 3 文件、纯判定可测、可逆。不宣称收录/流量增量，收益口径只看部署后别名命中与 404 减少。反方已吸收：308 被浏览器长期缓存，目标写错难纠正——故只收等价关系无歧义的八条，/video、/plugin 等语义有分叉的候选本轮不做。

## 本轮交付与八态
研究/方案/开发/测试/PR 见 PR 回链；独立复核/用户验收/部署/收录未完成。proxy 运行时判定（EXACT_ALIASES + PREFIX_ALIASES，源带尾斜杠防复数误命中）与 next.config.js redirects 双保险同口径；守卫 test/public-alias-redirects.test.ts 扩运行时、配置层与负例（规范复数形/feed.xml 不跳转、防自环）。报告入 docs/strategy，docs 三件套重生成。

## 下一轮候选
pub/compare 分享卡（等 #869/#879 验收）；/weather sitemap 孤儿（等 sitemap-entries.ts 占用 PR）；/graph 补 Footer（等 #883）；/cn-direct 导航入链（等 #854）。复查 2027-01-18。

## 用户项（不变）
约 107 个 PR 验收合并顺序；生产基线裁决后重部署；密钥对齐 #752 与 AUTH_SECRET 轮换；站长验证/IndexNow/GA；生产台账 CSV。
