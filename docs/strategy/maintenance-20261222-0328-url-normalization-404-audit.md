# 每小时维护 2026-12-22 03:28 CST 周期——URL 规范化与 404/软404 面深查（#844）

SEO/流量第一优先。切片：URL 规范化（http/尾斜杠/大小写/双斜杠/.html/
点段）+ 不存在路径 404 与各动态族软404，线上实测 + main 代码对照。
认领评论 7923975915。采集 2026-12-22 03:28–03:55 CST，curl 实测线上
旧部署，流量/收录无数据源标无。

## 实测状态

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 280、
  open issue 4；dependabot 0；CodeQL open 11（js/log-injection 3、
  missing-regexp-anchor 3、file-system-race 2、其余 3 类各 1，均已有
  修复 PR 在途）；runner 4/4 online 空闲。#1019 仍 open/clean 居验收
  队首未合入，regen 未触发。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`；apex 301→www；
  www 首页 200/813,911B，/api/health 200，robots 200/200B，
  sitemap 200/895,331B（7,642 URL）。main 与线上分叉未裁决，禁止互覆。
- main 最近 workflow：health-probe failure、video-harvest failure
  （CRON_SECRET 不一致已知，用户项）、响应式夜间 failure、CodeQL
  success、IndexNow success（缺 secret 实为 0 提交，用户项）。

## URL 规范化（线上旧部署）

- http://www 与 http://apex 均一跳 301→https://www；https apex
  /hot 一跳 301→www/hot。规范主机/协议收敛一跳，无链。
- 尾斜杠 /hot/、/search/ → 308 裸路径；//hot → 308 /hot；
  /hot// → 308 /hot/ 再 308 /hot（两跳，边角形态，不凑单）。
- 大写 /HOT、/Hot、/hot.html、/index.html、编码 /%68%6f%74、
  /hot%2F、中文路径均真 404，不产生重复内容。
- 点段（--path-as-is）：/./hot、/hot/../tags 直接 200 出内容，
  但 canonical 分别回指 https://www.58q8.com/hot、/tags，
  重复内容已被 canonical 收敛，不构成漏网。

## 404 与软404（线上 vs main 对照）

真 404 族（线上已正确）：未知顶层路径、/site/<不存在 uuid>、
/category/<不存在>、/tags/<不存在>、/scenes/<不存在>、
/collections/<不存在>、/marketplace/<不存在>、/pub/<不存在>、
/videos/<不存在>、/compare/<不存在>、/sites/p/0、/sites/p/abc、
/category/ai/p/99999、/topic（无 slug）。框架 404 页：真 404、
noindex、无 canonical、H1「页面未找到」、7 条内链；线上 title 仍
纯站名，main 已修（not-found.tsx 服务端壳 metadata「页面未找到」
+ not-found-title.test.ts 守卫），重部署后生效。

线上软404（200 + noindex）逐项对照 main，全部已处置、无 main 漏网：

1. /topic/<不存在> 200「专题未找到」noindex,follow；/workspace/<任意>
   200 通用标题 noindex,follow。main 无 app/topic、app/workspace
   路由——两族是线上独有（分叉），main 重部署后将真 404。
   ⚠️ SEO 风险登记：线上 sitemap 含 /topic/* 4 条（P0 词簇承接页，
   如 /topic/cn-direct-ai「国内直连 AI 工具精选」）与 /workspace/*
   4 条；基线裁决/重部署前须确认这两族的去留（live-sync 整合或
   301 到 main 对应页，如 /cn-direct 在途 PR #854/#871），否则
   重部署即丢已收录承接页。属部署基线裁决范围，不在本轮擅自处理。
2. /vm/<任意> 200 首页标题 noindex。main 已修：detail-gate vm 族
   语法层真 404（与页面守卫同口径，注释载明线上软404实测）。
3. /sites/p/99999 200 钳制末页（第 113 页）noindex,follow。main
   已修：超末页 permanentRedirect 308 归一（注释明示防软404）。
4. /similar/<任意> 200 自指 canonical、零命中 noindex,follow。
   main 同口径且为刻意设计（任意域名可查平替的功能页，零命中
   noindex 防无限薄页，代码注释明示），非漏网，不改。

main 动态路由 25 条（公开族）与 detail-gate 覆盖对照：site/
category(+p)/collections/marketplace(+author/catalog/preview)/
pub(+compare)/scenes/tags/videos/v/vm/sites/p 均有闸；similar
刻意放行+noindex；admin 族走鉴权。无未覆盖公开族。

## 结论与产出

本面无 main 真漏网，不制造虚假修复。产出为本实测报告 PR（docs），未合并等逐单验收；生成物三件套
（CODEBASE_FILE_INDEX/docs-index.json/metrics.json）未重生成——
本地克隆触发执行风险检查未使用，待 #1019 regen job 或后续轮次补齐。成品度攻坚即本轮 404/软404 全族审计；下一轮
继续 SEO 轮换未覆盖面，main 移动或 #1019 合入后优先复测 regen
与验收队首、滚动解锁新 dirty。

## 用户项（不变）

#1019 逐单验收（队首，合后盯 regen 并给 github-actions 开 bypass）；
#1109 宜 12-23 促销价 stale 线前验收；P0-CD-0 生产只读取证回传与
迁移台账 CSV；部署三门解锁与服务器重部署（重部署前确认 /topic、
/workspace 两族去留，见上）；CRON_SECRET 对齐；IndexNow secret；
AUTH_SECRET 轮换；站长平台验证与 sitemap 提交；llms.txt #860 裁决。

八态：研究/方案完成（规范化+404 全族实测与 main 对照）；开发无
（无漏网，不凑单）；测试即线上 curl 实测证据；已创建 PR（本单）；
独立复核即本轮工作；用户验收待。
