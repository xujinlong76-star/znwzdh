# 每小时维护 2026-12-22 07:28 CST 周期——首页 meta description 160 上限与空兜底收口（#844）

SEO/流量第一优先。切片：续 06:28 登记漏网「首页 rawDesc ≥60 字原样用
无上限」。认领评论 7930316787。采集 2026-12-22 07:28–07:40 CST；
流量/收录无数据源标无。

## 实测状态

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 296、
  open issue 4；dependabot 0；CodeQL open 11；runner 4/4 online 空闲。
  main 最近 push CI failure（2026-12-20，继承红）；health-probe /
  video-harvest failure 为 CRON_SECRET 不一致已知用户项；IndexNow
  success 实为缺 secret 0 提交（用户项）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`；apex 301→www；
  www 首页/health/hub 均 200。main 与线上分叉未裁决，禁止互覆。
- 并发避让：fixall 07:17 队列审计认领在途；rawDesc 在途 PR 0 条、
  description 160 仅 #1215/#1219（动态页），本轮首页不重复。

## 本轮修复

首页 description 三条路径此前均无 160 上限（site/category/动态页已有
口径，首页是最后一处漏网）：

1. 后台文案 ≥60 字「原样用」路径：超长被搜索引擎截半句。
2. 计数取不到退回原文案路径（homeMetaDescription <=0 分支）：同无上限。
3. 后台文案为空且计数取不到：产出空 description，搜索引擎自行摘句、
   分享卡无摘要。

修法：`homeMetaDescription` 的 <=0 分支退回原文案时截
`SITE_DESCRIPTION_MAX=160`，原文案为空/纯空白时用品牌通用文案兜底
（不含数字，不编造计数）；合成文案同截 160。`app/page.tsx`
loadHomeSeo 收口统一截断 + 空兜底，覆盖 ≥60 原样用路径。
`displayed-counts-truth` 守卫由钉旧字面量改为钉新语义
（<=0 分支 + 截断退回），断言不降。

登记不凑单：mirror:web 实测 main 上 overlay→web 有三处既有漂移
（navigation-content.tsx、lib/github.ts、html-metadata-context.test.ts，
与本轮无关），已回退不卷入，留后续轮次核在途 PR 后处置。

## 验证

- 干净 worktree（HEAD=a231a70d）改动：overlay page.tsx、
  site-description.ts、两测试 + 镜像 apps/web/src/app/page.tsx
  （mirror:web 同步）+ 本报告 + 生成物三件套重生成。
- `vitest run site-description/a10-count-consistency/displayed-counts-truth`
  （镜像路径）：3 文件 30/30 passed（新增 2 用例：退回/合成守 160、
  空文案品牌兜底无数字）。
- apps/web 生成目录未手改，镜像走 mirror:web；以 CI 门禁为准。

## 用户项（不变）

#1019 逐单验收（队首，合后盯 regen 并给 github-actions 开 bypass）；
#1109 宜 12-23 促销价 stale 线前验收；P0-CD-0 生产只读取证回传与
迁移台账 CSV；部署三门解锁与服务器重部署；CRON_SECRET 对齐；
IndexNow secret；AUTH_SECRET 轮换；站长平台验证与 sitemap 提交；
llms.txt #860 裁决。

八态：研究/方案完成（首页三路径复核 + 在途 PR 去重）；开发完成；
测试完成（30/30）；已创建 PR（本单，未合并等逐单验收）；
独立复核即本轮在途覆盖核查；用户验收待。下一轮：main 前进则
滚动解锁新 dirty；未前进则核 mirror 三处既有漂移的在途覆盖。
