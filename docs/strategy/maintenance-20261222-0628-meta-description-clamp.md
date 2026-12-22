# 每小时维护 2026-12-22 06:28 CST 周期——动态详情页 meta description 160 上限收口（#844）

SEO/流量第一优先。切片：续 05:28 审计登记漏网「视频/相似页 description
无 160 截断」，全动态页型复核后收口三处。认领评论 7928837131。
采集 2026-12-22 06:28–06:40 CST；流量/收录无数据源标无。

## 实测状态

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 292、
  open issue 4；dependabot 0；CodeQL open 11；runner 4/4 online 空闲。
  #1019 仍 open/clean（24 success+1 skipped）居验收队首未合入，
  regen 未触发；#1109 blocked（18 success/12 failure/1 skipped）不变。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`；apex 301→www；
  www 首页 200/813,911B，/api/health 200（status degraded，build
  b3c421dc），robots 200/200B，sitemap 200/895,331B。main 与线上
  分叉未裁决，禁止互覆。
- main 最近 workflow：health-probe / video-harvest failure
  （CRON_SECRET 不一致已知，用户项）、响应式夜间 failure、
  CodeQL success、IndexNow success（缺 secret 实为 0 提交，用户项）。
- 并发避让：fixall 06:17 #1217、05:47 #1216（brief nofollow）、
  战略139 #1214、维护 05:28 #1215（标签/合集 description）。
  05:28 登记的「降级壳 noindex」续审项经核已有 #869 在途覆盖
  （collections/marketplace/scenes 三详情失败分支），不重复开单；
  /vm canonical 已有 #863；seo-index-loop 基线 15→16 已有
  #1120/#1165（main 上该测试现红属既有继承红，本轮 stash 对照确认）。

## 本轮修复

全动态 generateMetadata 页型复核：详情/分类/场景/标签/合集（#1215
在途）已有 160 口径；剩余直用原始/合成字段无上限三处：

1. `/videos/v/[id]`：`vc.seoDescription || item.description` 直用，
   超长被搜索引擎截半句；纯空白字符串 truthy 还会产出空 description
   顶掉分享卡兜底。
2. `/pub/[slug]`：发布者自填 `page.description` 直用无上限/空白兜底。
3. `/similar/[domain]`：合成文案含目标站名+4 个平替名，长标题叠加
   可超 160。

修法：`lib/seo/site-description.ts` 新增 `clampMetaDescription(raw,
fallback)`——trim 后非空才用、空/纯空白退回调用方真实字段合成兜底、
统一截 `SITE_DESCRIPTION_MAX=160`，与 site/category 同口径；三页
generateMetadata 接线，`test/site-description.test.ts` 新增 3 用例
（正常 trim、超长截 160、空/空白/null/undefined 退兜底且兜底同截）。

登记不凑单：首页 rawDesc ≥60 字时原样用无上限（后台配置口径，
改动面在首页大文件，留后续轮次核在途 PR 后再动）；/search、
/similar?q=、/marketplace?q= 为 noindex 变体，description 含查询词
超长不影响收录，不动；作者页 description 仅作者名可撑长，概率低。

## 验证

- 干净 worktree（HEAD=a231a70d）改动 5 文件（site-description、
  videos/v、pub、similar 三页、测试）+ 本报告 + 生成物三件套重生成。
- `vitest run test/site-description.test.ts`：24/24 passed（新增 3）。
- 相邻 `seo-invariants/seo-similar-hub/seo-pub-compare-share` 全过；
  `seo-index-loop` 1 红（STATIC_PATHS 基线 15 vs 实测 16）经 stash
  对照在干净 main 上同红，属既有继承红且已有 #1120/#1165 在途，
  非本轮引入。
- apps/web 生成目录未手改，镜像同步走 vendor 流程；以 CI 门禁为准。

## 用户项（不变）

#1019 逐单验收（队首，合后盯 regen 并给 github-actions 开 bypass）；
#1109 宜 12-23 促销价 stale 线前验收；P0-CD-0 生产只读取证回传与
迁移台账 CSV；部署三门解锁与服务器重部署；CRON_SECRET 对齐；
IndexNow secret；AUTH_SECRET 轮换；站长平台验证与 sitemap 提交；
llms.txt #860 裁决。

八态：研究/方案完成（全动态页型 description 口径复核 + 在途 PR
去重）；开发完成（三页接线）；测试完成（单测 24/24，相邻套件
除既有继承红外全过）；已创建 PR（本单，未合并等逐单验收）；
独立复核即本轮在途覆盖核查；用户验收待。下一轮：main 前进则
滚动解锁新 dirty；未前进则审首页 description 上限/空兜底
（先核在途 PR 防重复）。
