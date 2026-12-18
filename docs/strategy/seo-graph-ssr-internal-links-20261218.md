# 战略轮次41：/graph 平替图谱页 SSR 内链枢纽（2026-12-18）

SEO/流量第一优先（#844 认领评论 7812869395）。基线 main
`9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`；线上旧部署 `b3c421dc`，
apex 已 301→www；4 台 runner 全 offline，CI queued/pending 不算通过；
流量无数据源，标无。

## 深研证据（采集 2026-12-18 00:28–00:35 CST）

- 同行：ai-bot.cn 分类大全型（1000+ 工具、付费收录 99/399 元，第三方
  目录站称 DR 72 为估算非流量；流量无官方数据标缺失）；YiceKit 平替
  筛选型（`/rankings/{tool}-alternatives/` 一簇一主页面、标题覆盖
  国内平替/免费替代/候选名、先按卡点分流后列表、内链闭环
  首页→平替页→详情→分类/对比，锚文本用任务词；流量无官方数据）。
- 一手规范：IndexNow 官方（Bing 系、单次 ≤10,000 URL、key 文件根目录、
  200 只表示收到不保证收录）；Google Search Central（sitemap 只列
  canonical、lastmod 仅持续准确时使用、301 为最强 canonical 信号）；
  百度须先验证站点再推送/sitemap，主机名口径须与规范域一致。
- 我方缺口：`/graph` 在 sitemap STATIC_PATHS 内、标题面向「平替/
  替代工具」，但 SSR 只有静态说明文字、零站内链接（图谱客户端渲染），
  爬虫与落地用户无法流向平替/对比/场景承接页。

## 价值门（过）

服务中文创作者/小微企业中从平替词落地的人；内链闭环是同行已验证的
承接方法，我方补的是 SSR 可见链接而非新页面，不扩目录、不造薄页。
风险：链接目标须为 main 现有路由（/cn-direct 未合入故不链）；锚文本
任务词不用泛词。反例：若只加页脚式链接堆砌无任务语义，不产生有效
发现——故按选型任务分组并加守卫测试。

## 落地切片

- `apps/web-overlay/src/app/graph/page.tsx`：SSR 说明区新增
  「从图谱继续选型」内链枢纽，任务锚文本链向 /similar、/compare、
  /scenes、/sites、/category。
- `apps/web-overlay/test/seo-graph-internal-links.test.ts`：解析页面
  Link href/锚文本，断言含平替/对比承接页、目标为真实路由、
  锚文本非泛词；不复制链接清单副本。
- 验证：vendor:web 后 vitest 新测试 3/3 + seo-index-loop 4/4，
  exit 0；变异（/similar 改 /sites）1 failed 被抓，复原后全绿。

## 八态与用户项

已研究、已形成方案、已开发、已本地测试；PR 创建后回链 #844；
未独立复核、未用户验收、未部署。用户项不变：重部署当前 main、
NAVHUB_SITE_URL=https://www.58q8.com、站长五变量填值与验证提交、
IndexNow key 与 GA_ID、runner 恢复、CRON_SECRET 对齐（#752）。
下一轮候选：首页载荷切片A实施（规格已备，避 #880）或部署后收录读数。
