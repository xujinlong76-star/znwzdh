# 每小时维护 2026-12-22 09:28 CST——动态 title 长度收口（#844）

SEO/流量第一优先第 3 项（title 漏网核查，承 08:28 下轮计划；OG 已由
fixall #1230 覆盖）。认领评论 7933115022。
采集 2026-12-22 09:28–09:45 CST；流量/收录无数据源标无。

## 实测状态

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 308、
  open issue 4；dependabot 0；CodeQL open 11；runner 4/4 online 空闲。
  main 最近 health-probe/video-harvest failure 为 CRON_SECRET 不一致
  已知用户项。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`，apex 301→www，
  www 首页 200（TTFB 8.8s 偏慢，旧部署）、/api/hub/health 200 ok
  （11.7s）。main 与线上分叉未裁决，禁止互覆。
- 并发避让：fixall 09:17 #1233（sw.js 离线壳）、战略轮次142 #1229，
  均不重复；title 相关在途 #886/#1165/#869/#847/#854 均非长度守卫。

## 审计结论与处置

静态字面量 title 都很短（route-titles 守卫覆盖）；description 有
SITE_DESCRIPTION_MAX=160，**title 一直无上限**。动态 title 拼运行时
数据：站点详情拼 DB/采集 site.title、相似页拼最长 120 字符域名参数、
合集/公开页/插件/视频拼用户自填标题，超长原样进 `<title>` 与分享卡，
且根 layout 还要再拼「 - 站点名」。种子库 1759 个站名最长 30 字符，
正常标题远低于上限。

处置：新增 `apps/web-overlay/src/lib/seo/meta-title.ts`
（`clampMetaTitle`，META_TITLE_MAX=60，压缩空白/换行、超限省略号收尾、
空输入不编造），接到 12 个动态 title 路由（site/similar×2/collections/
pub/pub-compare/marketplace×3/tags/videos×2）与 categoryMetaTitle/
sceneMetaTitle 合成函数；新增守卫测试 `test/meta-title.test.ts`
（helper 单元 + 动态路由接线清单）；同步更新两处既有结构锁正则
（site-description、tag-metadata，断言强度不变）。
mirror:web 已同步 apps/web 镜像；既有 mirror 漂移三文件
（navigation-content/github/html-metadata-context，属 draft #980）
已还原不卷入本单。

## 验证

- vitest 10 文件 76 测试全绿（meta-title/route-titles/site-description/
  scene-meta/og-metadata/tag-metadata/sitelist-metadata-honesty/
  seo-marketplace-preview-share/seo-pub-compare-share/scenes-detail-page），
  exit 0。
- 生成物三件套按 metrics→docs-index→file-index 顺序重生成。
- CI 以推送后终局为准，未终局不算通过。本单未合并等逐单验收。

## 用户项（不变）

#1019 逐单验收（队首，合后盯 regen 并给 github-actions 开 bypass）；
#1109 宜 12-23 促销价 stale 线前验收；P0-CD-0 生产只读取证回传与
迁移台账 CSV；部署三门解锁与服务器重部署（线上 TTFB 8.8s 亦待重部署
后复测）；CRON_SECRET 对齐；IndexNow secret；AUTH_SECRET 轮换；
站长平台验证与 sitemap 提交；llms.txt #860 裁决。

八态：研究/方案完成（title 审计）；开发完成；测试完成（本地 76 绿，
CI 待终局）；已创建 PR（见 #844 回链，未合并）；用户验收待。
下一轮：main 前进则滚动解锁新 dirty；未前进则续 SEO 漏网核查
（description 动态拼接口径/内链锚文本，与 fixall 去重后）。
