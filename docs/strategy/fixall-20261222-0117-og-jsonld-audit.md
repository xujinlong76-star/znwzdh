# fixall 2026-12-22 01:17 周期：OG/Twitter/JSON-LD 结构化数据跨页深查（#844）

采集时间：2026-12-22 01:17–01:25 CST。线上为旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（与 main 分叉，部署未解锁）；main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变。流量/收录无数据源，标无。

## 样本与方法

sitemap（7,642 loc）取样 11 页：`/`、`/tags`、`/scenes`、`/collections`、`/site/<uuid>`、`/tags/开源`、`/scenes/make-ppt`、`/collections/agentic-ai`、`/marketplace`、`/drama`、`/topic/cn-direct-ai`。逐页解析 og:*、twitter:*、application/ld+json 并 JSON 解析校验；og:image 抽 3 张实测可达。

## 结论：无未覆盖漏网项，不新开代码单

- OG：11/11 有 title/description/image（1200×630 声明）/type=website/site_name/locale=zh_CN；og:url 10/11 自指 www。唯一缺口 `/drama` 无 og:url，与 00:47 周期查到的 canonical 缺失同源，main 代码 `apps/web-overlay/src/app/drama/page.tsx` generateMetadata 同缺，已有在途修复 #866 覆盖，不重复开单。
- Twitter：11/11 `summary_large_image` + title/description/image/image:alt 齐全，与 OG 同源一致。
- og:image：枢纽页用 `/og-default.png`（200，image/png，134,185B）；详情/标签/场景/合集用动态 `opengraph-image`（抽测 site 详情 308,985B、scenes/make-ppt 299,421B，均 200 image/png）。动态图约 300KB，分享抓取可接受；如后续做性能面可考虑压缩，非 SEO 阻断项。
- JSON-LD：10/11 有且全部可解析。首页 WebSite（含 SearchAction，urlTemplate 指向 www `/search?q=`）+ Organization（logo 指向 `/icons/icon-512.png`）；枢纽/详情 BreadcrumbList 位置连续、item 均为 www 绝对 URL；列表页 ItemList；site 详情 WebApplication（sameAs 官网、无编造 aggregateRating/offers，口径干净）+ FAQPage（3 问，答案含巡检实测口径）。唯一无 JSON-LD 的 `/marketplace` 已有在途 #1111（主列表 ItemList + 门控守卫）覆盖。
- og:description 偏长样本：首页含双口径计数（6770/6801），分享截断无碍；不构成漏网。

## 状态快照（实测）

open PR 271（draft 10）；runner 4/4 online；dependabot 0；CodeQL open 11（均已有修复 PR 在途，沿用上周期口径）；main 最近 CI：video-harvest failure（CRON_SECRET 不一致，用户项）、health-probe failure（harvest 无成功记录的采集新鲜度闸）、CodeQL success、IndexNow success（0 提交口径见 #1108）。#1019 仍居验收队首。

## 用户项（不变）

#1019→#1109（12-23 前促销价 stale）逐单验收；#854/#871 裁决；CRON_SECRET 对齐；P0-CD-0 + 迁移台账 CSV → 基线裁决 → 重部署 → 站长验证/IndexNow/GA；llms.txt 一句话裁决；#866/#1111 验收时顺带核 /drama og:url 与 /marketplace JSON-LD。

## 八态

研究：本报告完成。方案/开发/测试/PR：无新代码切片（两缺口均在途覆盖），本 PR 仅报告存档。用户验收：待逐单。
