# 战略轮次106报告（2026-12-20 19:28 CST）

## 实测状态（19:28–19:45 CST，事实）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 150、open issue 4；runner 1/4 online（Windows online，3 台 Linux offline，CI queued 不算通过）。GitHub pulls 接口 19:32–19:36 实测 503 后恢复。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www、www 200、/api/health ok、/api/hub/sites 200。流量无数据源，标无。main 与线上分叉未裁决，禁止互覆。
- #844 认领 7885872743、调整 7885937801。

## 本轮落地：滚动解锁（只推原分支，不合并）
- #995 已被并发线解锁（blocked，head 63d07cde），不重复。
- #926/#933 停登记留专轮：API 三方合并均 409，与 main 重叠文件 15/24 个、behind 125、merge-base 9a295695，main 疑已超集多处，需逐文件残值判定（同 #826/#837 口径）。
- 转解锁老 dirty 小单，手工整合（文本三方合并+生成物三件套 delta 重算，merge commit 双亲、head 守卫非强推）：
  - #833（轮次34 docs）：新 head `6c297377221a311bba81e6b412c8a4e7b07cda7f`，compare 实测 behind 0、diff 恰 7 文件（台账两份三方合并+round33/34 两新文档，docsMd 246→248）；PR mergeable_state 仍显示 dirty/539 文件为 GitHub 缓存未刷新，以 compare 为准待刷新核对。
  - #771（CI 预览凭据掩码，high: workflows）：新 head `a541f1510aeffb49fda4b3b53e971ca9364a602f`，dirty→blocked，diff 3 文件（ci.yml 三方合并 1511→1517 行，metrics ci.lines/steps delta，steps 正则计数与 metrics 口径 155 一致校验）。
  - #772（ISR 预览端口隔离，high: workflows）：新 head `3e086febb6324f813fa5386b324c2fb281127018`，dirty→blocked，diff 5 文件（ci.yml 1511→1557 行+两脚本测试三方合并行数不变）。
- CI queued+skipped 不算通过，未合并等用户逐单验收。

## 同行深研：dang.ai（采集 2026-12-20 19:31–19:32 CST，只学方法不抄内容）
- 身份：英文 AI 目录，2022 年起，自述 7,000+ published tools（口径未含关停对账）；About 无公司主体/团队/编辑政策，主体透明度低。分类 105、集成 70，尾部有 4–6 工具分类与 1 工具集成页。
- P0 五簇：国内直连弱（全英文、无中国可用字段）；平替中（Graveyard 关停指向平替+详情平替模块，无程序化平替页簇）；免费额度商用中弱（定价四档可筛，额度/商用仅厂商 FAQ、无结构化字段）；对比弱–中（多轴筛选强，无并排对比表，Top/Verified 前排被 18+ 工具稀释）；中文场景弱（英文通用类目+海外工作栈）。
- 核验呈现：详情首屏前置 Pricing/Category/Listed/Updated，Verified/Pro 徽章、认领状态、关停标日期保留页指向平替，Graveyard 附 data-as-of 与计数方法——全站最扎实；缺作者/来源/独立核验日期/待核实标识，Updated 批量同日不能当核验日期读，正文模板化 FAQ、关停工具仍留旧营销话术。
- 商业化：Free 须回链+审核最长 4 周；Basic $49 排名 Boosted；Pro $19/月 Featured-first 置顶+可隐藏平替；广告 Promoted $150/月（NSFW $249/月）。广告位标识清楚，但分类/榜单内付费排名加成不逐条标识，透明度一半。出站 rel 未核实，不下卖链结论。
- SEO：/tool/<slug>、robots 干净克制、单 sitemap 带 lastmod；程序化薄页风险高（slug 关键词堆砌、重复收录、尾部薄分类/集成页、模板 FAQ、18+ 混排污染主题）。
- 流量：站方自述 590K+/月（GA 2026-11，销售口径）；第三方 C 级估算 194K–805K/月差 2–4 倍不可靠，不写官方、不宣称超越；Similarweb 缺失标缺失。
- 可学：①多轴筛选带计数（我方对应场景/国内可用/免费额度/商用四轴）；②关停保留+平替指向+计数方法（与探活核验同向）；③详情首屏事实前置（再补核验日期/来源/待核实即代差）；④商业数字带来源与统计窗；⑤changelog+newsletter 留存回路。
- 不学：付费排名/隐藏平替、免费收录换回链、18+ 混排、slug 堆砌与重复收录薄页、厂商 FAQ 冒充核验。

## 价值门
研究过门；新开发不过门：dang.ai 强项（多轴筛选/关停库/首屏事实）我方已有对应物或已在切片，弱项恰是我方差异化（核验可追溯、国内可用、免费额度商用结构化、付费隔离）；仅并入对照清单三条——Updated≠核验日期须分字段、付费加成逐条标识、关停页保留+平替+计数方法。瓶颈仍在逐单验收→部署→收录回路；本轮产出为解锁三单+停登记两单推进验收队。

## 八态与用户项
研究/方案/独立复核：完成（双线并行：解锁+dang.ai 深研）；开发/测试：手工整合+三件套 delta（API 实测），CI queued 待终局；已创建PR：本报告入仓 PR（回链 #844）；批准实施按用户滚动解锁拍板；用户验收待（#1019 队首）。
用户项：逐单验收（#1019 合后 regen bypass；仓库变量 NAVHUB_SITE_URL/HEALTH_PROBE_URL 改 www）；恢复 3 台 Linux runner；P0-CD-0 取证+迁移台账 CSV；部署密钥/基线裁决/重部署；站长验证+sitemap、IndexNow/GA；llms.txt 保留/下线一句话裁决；#926/#933/#826/#837 专轮或关单裁决。
下一轮：读 #844 防重复；先复核 #833 mergeable 刷新；验收队继续滚动解锁（老 dirty #775 与 #771 关联、#759/#760 等 draft 单待定性）；同行轮换未研对象；不新开词簇页。

## 来源（采集 2026-12-20）
https://dang.ai ；https://dang.ai/about ；https://dang.ai/pricing ；https://dang.ai/advertise ；https://dang.ai/categories ；https://dang.ai/integrations ；https://dang.ai/top ；https://dang.ai/verify ；https://dang.ai/ai-graveyard ；https://dang.ai/robots.txt ；https://dang.ai/sitemap.xml ；第三方 C 级：gappsy.com/directories/dang-ai/、sigpik.com、rankmeter.io/site/dang.ai、toolmage.com/en/tool/dangai/
