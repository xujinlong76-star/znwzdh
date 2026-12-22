# fixall 2026-12-22 00:47 周期：title/meta description/canonical/H1 四件套跨页一致性深查

- 周期：znwzdh-fixall-30m，2026-12-22 00:47 CST 起；SEO/流量第一优先（Issue #844）。
- 实测基线：main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 270；#1019 open/clean 居验收队首未合入；线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`，apex 301→www、www 首页 200（813911B，TTFB 2.56s）、/api/health 200。流量/收录无数据源，标无。
- 方法：线上 sitemap.xml 实测 7642 条 URL（site 6770 / tags 472 / category 255 / marketplace 79 / scenes 25 / collections 16 / similar 6 / workspace 4 / topic 4 等）；抽 18 页（首页+顶层枢纽 9 页、各族详情中位样本 8 页、/drama 复抓 1 页）解析 `<title>`、meta description、canonical、H1。main 代码口径经 GitHub API 对照。

## 结论

四件套整体健康，唯一真漏网已有在途修复单，不新开代码切片（防重复）。

### 1. canonical：17/18 自指 www，/drama 缺失（已覆盖）
- 首页、/marketplace、/hot、/brief、/tags、/collections、/category、/graph、/sites 及 site/tags/category/scenes/topic/similar/workspace/collections 详情样本 canonical 全部自指 `https://www.58q8.com/...`，www 口径统一。
- `/drama` 两次抓取均无 canonical。main 代码同病：`apps/web-overlay/src/app/drama/page.tsx` 的 `generateMetadata` 只给 title/description，无 `alternates.canonical`（全仓 33 个 app 文件已用 alternates.canonical，drama 不在内）——非单纯部署分叉。
- 已有在途修复 PR #866《fix(seo): 静态页 canonical/og:url 补齐 about/privacy/terms/drama/weather》（open/blocked，非 draft，head `81e91ad1fd0f`，2026-12-20 更新）覆盖此项；本轮不重复开单。#866 验收合入+重部署后 /drama canonical 才上线，验收时建议顺带核 /drama。
- 小不一致（只登记不修）：首页 canonical 为 `https://www.58q8.com`（无尾斜杠），sitemap 首页 loc 为 `https://www.58q8.com/`；搜索引擎会归一化，风险低。

### 2. title：18/18 唯一，长度 12–45 字
- 全部带「- 山羊胡导航」后缀（首页为品牌前置长题 34 字）；P0 承接页题面带词簇（/topic/free-ai-tools 37 字、/similar/notion.so 45 字平替词、/category/news-and-media 带年份与计数）。无重复、无缺失、无超长截断风险样本。

### 3. meta description：18/18 存在，4 页偏短
- 长度 22–140 字。偏短样本：/tags 22 字、site 详情样本 22 字、/marketplace 24 字、collections 详情样本 26 字——存在但信息量低，摘要竞争力弱；P0/场景/分类页 95–140 字健康。登记为后续可认领优化（详情页 description 模板补分类/标签/计数），本轮不单独开单，避免与在途详情族单据撞文件。

### 4. H1：18/18 恰好 1 个
- 无多 H1、无缺失；文案与 title 主题一致（个别 H1 更口语化，如 /hot、/tags，属正常分工）。

## 判定
- 价值门：研究过门；开发不过门——唯一漏网已被 #866 覆盖，新开代码单只会增加验收队列（open PR 270，瓶颈在验收→部署→收录回路）。本轮只交报告同步仓库。
- 用户项不变：#1019→#1109（12-23 前促销价 stale）逐单验收、#866 顺带验收解 /drama canonical、#854/#871 裁决、CRON_SECRET 对齐、P0-CD-0+迁移台账→基线→重部署→站长/IndexNow/GA、llms.txt 裁决。
- 下周期首选：复测 #866/#1019 状态变化；或换未覆盖面（HTTP 缓存/压缩响应头面、og/twitter 卡片面）继续深查。
