# 每小时维护 2026-12-21 21:28 CST 周期报告

SEO/流量第一优先（Issue #844 认领 7913633582）。本轮切片：线上 sitemap 质量深查（URL 总数/重复/域名协议口径/lastmod//search 混入/子 sitemap），与 fixall 21:17 基础面复核（#1182，robots/canonical/www 301）不重复；成品度攻坚即此项。结论：结构面健康，问题面全部已有在途单覆盖或属部署后口径，本轮不新开重复代码切片。

## 实测（21:28–21:40 CST）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 257（draft 10）、open issue 4（#844/#752/#720/#202）；dependabot 告警 0、CodeQL open 11。
- runner 4/4 online，workflow queued/in_progress 0。#1019 仍 clean 居验收队首未合入；#1182 终局 6 success/2 failure/12 skipped（纯 md 门禁结构红，与 20:47 机制结论一致），auto_merge 关闭。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/813911B，/api/health 200，/api/hub/sites 200/112707B。流量/收录无数据源，标无。main 与线上分叉未裁决，禁止互覆。

## sitemap 深查（线上旧部署，21:31–21:38 CST 抓取）
- 主 sitemap.xml：200，895462B，7643 URL，唯一 7643、重复 0；host 全 www.58q8.com、协议全 https；非首页尾斜杠 0；/search、/admin、/api/、带 query 的 URL 混入 0。构成：/site 6771、/tags 472、/category 255、/marketplace 79、/scenes 25、/collections 16、其余静态/枢纽页。
- lastmod：6007/7643 有值，范围 2026-10-22 至 2026-12-17；1636 无值，其中 /site 1129、/tags 472、其余静态页。tags 全量无 lastmod 与 #873（静态列表页降级壳 noindex 统一）在途口径相关，部署后复测。
- 视频 sitemap（robots 第二条）：200，7923144B（gzip 传输、cache s-maxage=3600），6063 URL、重复 0、全 www/https；Google 视频必填字段 thumbnail/title/description/player_loc 均 6063/6063 齐全，publication_date 6027/6063、view_count 6055/6063；无 lastmod。7.9MB 单文件未超 50MB/5 万 URL 上限，但生成耗时与假 rating/family 标记已有 #963（生成层缓存）/#868（诚实性）在途覆盖，不重复开单。
- 观察项（未开单）：/marketplace 下 4 个 seed-* 合集页（seed-data-workbench 等，页面 200 有真实标题）与 1 个 /marketplace/author/<hash> 页在 sitemap 中；seed 为生态种子数据（仓库 seed 测试可证），是否保留收录属产品口径，登记待验收时一并裁决，不擅自下线。
- 在途 sitemap 相关 open PR 13 个（#868/#873/#900/#904/#906/#910/#963/#983/#1025/#1054/#1120/#1134/#1165），本轮发现无一漏网项需新开修复。

## 阻塞与用户项（不变）
- 验收队首 #1019（合后给 regen job 开 bypass）→#1097→#831→#1092；#1109（12-23 前）、#854/#871 A/B（宜早于 2027-01-01）。
- 只能用户做：P0-CD-0 只读证据回传、生产台账 CSV、部署三门解锁、CRON_SECRET 对齐、IndexNow secret、AUTH_SECRET 轮换、站长验证与 sitemap 提交、llms.txt 裁决。瓶颈仍在验收→部署→收录回路，SEO 代码面饱和。

## 下一轮
- 继续实测增量（main/PR/CI/runner/线上），无新红不重复开单；部署后按 #900 脚本做收录验收并复测本报告 sitemap 口径（lastmod/tags/seed 页）。
