# 每小时维护 2026-12-21 22:28 CST 周期报告

SEO/流量第一优先（Issue #844 认领 7915562529）。本轮切片：线上 /site 详情页分层样本索引/内链面深查，与 fixall 21:47 P0 承接页（#1184）、22:17 软404/重定向（#1185）、维护 21:28 sitemap（#1183）不重复。结论：样本面健康、无漏网项，不新开重复代码切片；成品度攻坚即此项。

## 实测（22:28–22:40 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 260（draft 10、auto_merge 0、最大号 #1185）、open issue 4（#844/#752/#720/#202）；dependabot 告警 0、CodeQL open 11。
- runner 4/4 online 空闲。#1019 仍 mergeable_state=clean 居验收队首未合入；#1185 终局 6 success/2 failure/12 skipped（纯 md 门禁结构红，与 20:47 机制结论一致），skipped 不算通过。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/813827B/TTFB 1.42s，/api/health 200（status ok），/api/hub/sites 200/112707B。流量/收录无数据源，标无。main 与线上分叉未裁决，禁止互覆。

## /site 详情页分层样本（线上旧部署，22:33–22:35 CST）
- 主 sitemap 200/895462B，loc 7643、/site 6771（与 21:28 深查一致）。按 /site 序列位置 0/1/10/100/500/1000/2000/3000/4000/5000/6000/末位分层抽 12 页：Facebook、YouTube、Meta for Business、Dropbox、Reuters Fact Check、Infogram、PixVerse、Project Euler、风行视频、Django 文档、JSON-RPC 2.0 规范说明、麦芽AI。
- 12/12：200、canonical 自指 www 绝对 URL、无 robots meta（可索引）、单 H1 且与站名一致、title 互异且含分类与品牌后缀、OG 十字段齐全（title/description/url/type/image 及尺寸/alt/locale/site_name）。
- JSON-LD 12/12 各 3 块全可解析：WebApplication（name/url/sameAs 官网/description/applicationCategory/inLanguage，无 aggregateRating/offers 等无据字段）+ BreadcrumbList（首页→全部站点→分类→本站，四级 item 均为 www 绝对 URL）+ FAQPage（收费/可达/使用量三问，答案带巡检状态与站内数据口径，非空模板）。抽查 Facebook 页三块原文核对无虚假评分/价格。
- 内链：每页站内链接 37–40 个、指向其他 /site 详情页去重 6 个（相关站点面存在，详情页非孤儿出口）；页面体积 125000–140160B，单次抓取 1.35–7.03s（首个样本 7.03s 为冷抓取，后续多在 3s 内；单次口径不判回归）。
- 观察项（不开单）：详情 URL 仍为 UUID/nav-hash 无 slug，21:28 前已登记为独立议题（改 URL 涉及 301 全量映射，属部署后大项）；FAQ「有多少人用」含站内访问计数，部署后随真实数据复测口径。

## 阻塞与用户项（不变）
- 验收队首 #1019（合后盯 regen 并给 github-actions 开 bypass）→#1097→#831→#1092；#1109（12-23 促销价 stale 线前）；#854/#871 A/B 裁决宜早于 2027-01-01。
- 只能用户做：P0-CD-0 只读证据回传、生产台账 CSV、部署三门解锁（production secrets、BASELINE 两变量、required reviewer）、CRON_SECRET 对齐、IndexNow secret、AUTH_SECRET 轮换、站长验证与 sitemap 提交、llms.txt 裁决。瓶颈仍在验收→部署→收录回路，SEO 代码面饱和。

## 下一轮
- main 若合入 #1019 立即盯 regen job 并滚动解锁新 dirty；未合入则继续增量实测，无新红不重复开单。

八态：研究/方案完成（分层样本实测）；开发无新代码（审计型周期，如实标注）；测试以 curl/API 实测替代，skipped 不算通过；已创建 PR（本单，纯 md 1 文件，预期门禁接线+CI 整体 2 红为机制性继承红）；独立复核即本轮工作；用户验收待。
