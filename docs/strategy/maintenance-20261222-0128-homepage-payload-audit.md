# 每小时维护 2026-12-22 01:28 CST 周期——首页 HTML 载荷构成深查（#844）

SEO/流量第一优先。切片区别于 23:28 资源交付、00:28 图片面、01:17
OG/JSON-LD：本轮查 HTML 载荷构成——RSC flight/内联 script/可见 DOM 占比、
gzip/br 实际传输、缓存头、枢纽页对照，并与 main 代码载荷预算口径对照。
认领评论 7920789039。采集 2026-12-22 01:28–01:45 CST，curl 实测线上
旧部署，流量/收录无数据源标无。

## 实测状态

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 272
  （draft 10）、open issue 4；dependabot PR 4（#1135–#1138）、
  dependabot alerts 0；CodeQL open 11（high 7/medium 4，均已有修复 PR
  在途）；runner 4/4 online 空闲。
- #1019 仍 open、mergeable_state=clean，居验收队首未合入（regen 未触发）；
  #1109/#1155/#1132 均 blocked。main 最近运行：video-harvest failure
  （CRON_SECRET 不一致已知用户项）、health-probe failure（采集新鲜度闸
  已知）、CodeQL success、IndexNow success（0 提交已知，待用户配 secret）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`；apex 301→www；
  www 首页 200/813,911B，/api/health 200，/api/hub/sites 200/112,541B，
  robots.txt 200/200B，sitemap.xml 200/895,331B。main 与线上分叉未裁决，
  禁止互覆。

## 载荷构成（线上旧部署，identity 原始字节）

| 页 | HTML | gzip 传输 | br | flight script | 可见文本 | 链接 |
| --- | --- | --- | --- | --- | --- | --- |
| / | 813,911B | 158,815B | 无（回 identity） | 356,409B（44%） | 6,229 字 | 313 |
| /tags | 677,665B | 57,647B | 无 | 146,040B（22%） | 7,239 字 | 813 |
| /hot | 558,211B | 87,830B | 无 | 327,307B（59%） | 2,475 字 | 81 |

- 首页 script 合计 362,705B，其中 RSC flight 3 块 356,409B 与可见 DOM
  （去 script/style 后 380,789B）基本等量重复——Next App Router 固有
  双份（DOM + flight），非异常注入；内联 style 仅 179B。
- 压缩：仅 gzip（813,911→158,815B，-80%），Accept-Encoding: br 回
  identity 无压缩。brotli/静态预压缩与「HTML 不缓存 nonce 口径」已在
  #799 登记处理（closed），属部署层（nginx）事项，不重复开单。
- 缓存头：三页均 `Cache-Control: private, no-cache, no-store` +
  X-Cache: MISS，每次全量回源；首页 gzip TTFB 三次 2.12/1.44/1.31s。
  main 代码口径已不同：首页 page.tsx 走 Cache Components 数据层分档
  （hubGet Data Cache/use cache，原 ISR 60s 段级 revalidate 已移除），
  线上 no-store 是旧部署分叉表现，部署裁决后复测，不在旧部署上改代码。
- 预算门禁：main 已有 scripts/html-budget.mjs（含 flight 预算
  --flight-max-kb）与 dom-budget.json，页面载荷预算门禁 #687、SEO 周体检
  接入 #691 均已 closed 落地；首页载荷量化回填 #849 在途。本轮实测值
  （首页 gzip 158,815B/flight 356,409B）可作部署后对照基线。

## 结论

无未覆盖高置信漏网项，不新开重复代码单。载荷大的根源是目录型首页
DOM+flight 双份与旧部署无缓存/无 brotli，main 侧预算门禁与缓存分档
均已落地，剩余收益在验收→部署→收录回路（部署后以本轮基线复测
TTFB/gzip/flight 三数）。成品度攻坚本轮以载荷构成深查充当（性能契约
核对），未发现可独立落地的非成品功能修复点，不凑单。

## 用户项（不变）

#1019 逐单验收（队首，合后盯 regen 并给 github-actions 开 bypass）；
#1109 宜 12-23 促销价 stale 线前验收；P0-CD-0 生产只读取证回传与迁移
台账 CSV；部署三门解锁与服务器重部署（部署后复测本轮载荷基线）；
CRON_SECRET 对齐；IndexNow secret；AUTH_SECRET 轮换；站长平台验证与
sitemap 提交；llms.txt #860 裁决。

## 下一轮

继续 SEO 第一优先轮换未覆盖面；main 移动或 #1019 合入后优先复测
regen job 与验收队首，滚动解锁新 dirty。

八态：研究/方案完成（载荷构成实测）；开发无新代码（审计型周期，如实
标注）；测试以 curl/API 实测替代，skipped 不算通过；已创建 PR（本单，
纯 md 1 文件，预期门禁接线+CI 整体红为机制性继承红，CI 未终局不冒充
通过）；独立复核即本轮工作；用户验收待。
