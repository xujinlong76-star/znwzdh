# 战略轮次42：/brief 每日简报 metadata 收录口径与正文统一（2026-12-18）

SEO/流量第一优先（#844 认领评论 7814724392）。基线 main
`9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`；open PR 70、issue 4；
4 台 runner 全 offline，CI queued 不算通过；线上旧部署，apex 301→www，
www 首页 200/812,992B/TTFB 1.45s、health/robots/sitemap 200；
流量无数据源，标无。

## 深研证据（采集 2026-12-18 01:28–01:35 CST）

- 同行一 AI工具集 ai-bot.cn：时效内容做独立 slug 文章页永久存档，
  标题「栏目名 - 热点词 | 品牌」，过期不删不改日期，内链锚文本用
  工具名/品类词首提链（ai-bot.cn/ai-open-source-weekly-issue-7/）。
- 同行二 Product Hunt：单日榜 `/leaderboard/daily/{yyyy}/{mm}/{dd}`
  永久归档可索引、日期进 title，sitemap 只推常青实体页、日页靠
  归档内链发现；当日未稳定页曾临时 noindex、稳定后放开（第三方
  HTML 实测，2026-12-14 复核）。两家流量均无官方数据源，标无；
  canonical/robots/JSON-LD 原文未直接取得，不冒充一手实测。
- 我方缺口（源码核实）：`/brief` 正文三态与 metadata 两态不一致——
  简报取不到但热榜有条目时正文渲染完整热榜、metadata 却 noindex，
  且 /brief 在 sitemap STATIC_PATHS 内信号冲突；简报过期（>48h，
  正文已打存档横幅）时 metadata 仍可索引且标题称「今天」。

## 价值门（过）

服务从「今日热榜/每日简报」词落地的中文创作者与小微企业：有真实
当前内容时可索引吃词，只剩存档/降级壳时 noindex 不污染索引，与
降级壳先例（#869/#873 等）及同行「未稳定先 noindex、日期诚实」
方法一致。反方：单日归档页（/brief/YYYY-MM-DD）学 PH 可吃日期
长尾，但简报以热榜标题聚合为主、编辑增量有限，批量收录有薄聚合
与信息流边界风险——本轮不建，登记观察；须有事实层核验增量才重开。

## 落地切片

- `apps/web-overlay/src/app/brief/page.tsx`：generateMetadata 三态——
  新鲜简报（isBriefFresh 48h 窗口且 hotPicks+newSites>0）可索引；
  无新鲜简报但热榜有条目可索引，描述只报热榜真实条数；只剩过期
  存档/降级壳 noindex,follow，存档标题带日期。canonical 不变。
- `apps/web-overlay/test/brief-page.test.ts`：新增守卫 3 条锁三态
  口径与 noindex 唯一兜底。
- 生成物三件套按行数增量手工同步（本机仓库代码执行被安全检查
  拦截，生成器/测试未实跑，以 CI 为准，如实标注）。

## 八态与用户项

研究/方案/开发/PR 本轮完成；独立复核、测试（CI queued）、用户
验收、部署、收录读数未完成。用户项不变：重部署当前 main、站长
平台验证与 sitemap 提交、runner 恢复、密钥对齐。下一轮：部署
解锁清单复核或 P0 词簇下一簇（对比/场景），先读 #844 避让。
