# 每小时维护 2026-12-22 05:28 CST 周期——title/description/H1 跨页型审计与标签/合集 description 合成修复（#844）

SEO/流量第一优先。切片：跨页型 title / meta description / H1 唯一性与
长度审计（线上 sitemap 分层抽样 × main metadata 代码对照），避让
fixall 05:17 安全响应头（#1213）、04:47 图片面（#1211）、战略138
SourceForge（#1209）、维护 03:28 URL/404（#1206）。认领评论
7927226301。采集 2026-12-22 05:28–05:45 CST；流量/收录无数据源标无。

## 实测状态

- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 288、
  open issue 4；dependabot 0；CodeQL open 11（log-injection 3、
  missing-regexp-anchor 3、file-system-race 2、其余 3 类各 1）；
  runner 4/4 online 空闲。#1019 仍 open/clean（24 success+1 skipped）
  居验收队首未合入，regen 未触发；#1109 blocked（18/12/1）不变。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`；apex 301→www；
  www 首页 200/813,911B，/api/health 200 ok，robots 200/200B，
  sitemap 200/895,331B（7,642 URL）。main 与线上分叉未裁决，禁止互覆。
- main 最近 workflow：health-probe / video-harvest failure
  （CRON_SECRET 不一致已知，用户项）、响应式夜间 failure、
  CodeQL success、IndexNow success（缺 secret 实为 0 提交，用户项）。

## 线上抽样（旧部署，57 条分层等距，57/57 HTTP 200）

sitemap 族构成：/site/ 6,770（88.6%）、/tags/ 471、/category/ 254、
/marketplace/ 78、/scenes/ 24、/collections/ 15、/similar/ 5、
/workspace/ 4、/topic/ 4、首页+静态 17。

- title 缺失 0、>60 字 0（最长 47）、<15 字 10/57，中位 24；
  description 缺失 0、>160 字 0（最长恰 160）、<50 字 23/57
  （40.4%），中位 61；H1 恰 1 个 57/57；title=H1 相同 0/57；
  canonical 自指 57/57。结构面健康，短板在下限不在上限。
- description 过短集中：/site/ 10/10 <50（一句话简介原样）、
  /collections/ 5/5 <50（15–34 字）、顶层静态 6/8 <50。
- sitemap 收录 noindex 通用模板页：样本 2/10 的 /site/ 页 title 同为
  「站点详情 - 山羊胡导航」、description 同为 15 字、robots=noindex
  却在 sitemap 中（旧部署口径；main 详情降级壳已带 noindex，
  sitemap 侧口径待部署后复测，不在本轮擅改）。
- H1 通用化：/similar/* 5/5 同 H1、/workspace/* 4/4 H1 为品牌名
  （后者线上独有族，见 03:28 报告部署前去留登记）。

## main 代码对照（a231a70d）与本轮修复

口径收口程度高：根 title template、OG 工厂 pageShareMetadata、
description 160 上限、详情/类目/场景合成均已统一；无 title 双拼
站名；可索引页基本单 H1。真漏网逐项处置：

1. **标签详情 description 可空/过短/超长（本轮修）**：
   `tags/[slug]/page.tsx` 旧口径 `description ?? 模板`，空字符串不
   触发兜底产出空 description；短不扩展、长不截 160。
2. **合集详情 description 直用原始字段（本轮修）**：
   `collections/[slug]/page.tsx` 短描述原样输出（线上实测 15–34 字）、
   超长不截断。
   修法：`lib/seo/site-description.ts` 新增 `tagMetaDescription` /
   `collectionMetaDescription`，与 categoryMetaDescription 同范式——
   自带描述 ≥30 字原样截 160；空/过短保留原句（≥8 字）并拼真实
   收录数与代表站点（标签 hasMore 时计数写「N+」不冒充总数），
   绝不留白、不编造评分排名。两页 generateMetadata 接线，
   `test/site-description.test.ts` 新增 4 用例。
3. 插件市场子页丢品牌后缀：已有在途 PR #886（marketplace 标题
   模板），不重复开单。
4. 其余登记不凑单：首页 description 极端可空、视频/相似页无 160
   截断、场景/合集/公开页降级壳未带 noindex、/vm 变体与首页同题、
   合集层品牌名未走 normalizeBrandName——留待后续轮次逐项核
   在途 PR 后再动。

## 验证

- 本地干净 worktree（HEAD=a231a70d）改动 4 文件（site-description、
  tags 页、collections 页、测试）+ 本报告 + 生成物三件套重生成。
- `vitest run test/site-description.test.ts`：25/25 passed（新增 4）。
- 全量 tsc 因 worktree 无 node_modules 依赖解析失败（41k 行
  TS2307 类环境错误），未冒充通过；以 CI 前端门禁为准。
- apps/web 生成目录未手改（维护规范），镜像同步走 vendor 流程。

## 用户项（不变）

#1019 逐单验收（队首，合后盯 regen 并给 github-actions 开 bypass）；
#1109 宜 12-23 促销价 stale 线前验收；P0-CD-0 生产只读取证回传与
迁移台账 CSV；部署三门解锁与服务器重部署（重部署前确认 /topic、
/workspace 两族去留）；CRON_SECRET 对齐；IndexNow secret；
AUTH_SECRET 轮换；站长平台验证与 sitemap 提交；llms.txt #860 裁决。

八态：研究/方案完成（线上 57 条抽样 + main 全页型对照）；开发完成
（标签/合集 description 合成）；测试完成（单测 25/25，tsc 环境受限
如实标注）；已创建 PR（本单，未合并等逐单验收）；独立复核即本轮
双子线交叉；用户验收待。下一轮：main 前进则滚动解锁新 dirty；
未前进则续审降级壳 noindex 口径（先核在途 PR 防重复）。
