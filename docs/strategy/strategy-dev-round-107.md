# 战略轮次107报告（2026-12-20 20:28 CST）

## 实测状态（20:28–20:40 CST，事实）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 154、open issue 4（#844/#752/#720/#202）；runner 1/4 online（Windows online，3 台 Linux offline，CI queued 不算通过）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www、www 200、/api/health ok、/api/hub/sites 200。流量无数据源，标无。main 与线上分叉未裁决，禁止互覆。
- #844 认领 7886757861。#1019 clean 居验收队首；#833 为堆叠单（base 非 main），dirty 相对其 base，待 base 单验收后处理。

## 本轮落地：滚动解锁四单（只推原分支，不合并）
全队列 mergeable 扫描（154 单逐单实测）：ready 且 base=main 的单绝大多数已 blocked（已解锁）；dirty 集中在 #1020/#1022/#1025–#1037 与 draft/堆叠/停登记单。手工整合（生成物三件套 delta 重算、merge commit 双亲、head 守卫非强推）：
- #1022（LCP 规格+P0 安全红队基线）：新 head `b8bd15fcb756b4aad0412a9d1d2a1f21585086d0`，dirty→blocked、behind 0、diff 恰 3 文件（两 deliverables 文档+文件索引 delta；metrics/docs-index delta 为零已与 main 对齐）。
- #1025（轮次71 docs）：新 head `fc2f99e81b4e17867ee63bf2b69c87a4abb17d17`，dirty→blocked、behind 0、diff 恰 4 文件（docsMd 246→247 三件套 delta）。
- #1026（fixall 复核 docs）：新 head `a1cdf4130a31d51be69721209c427b3ac2c41c7c`，dirty→blocked、behind 0、diff 恰 4 文件。
- #1027（轮次72 docs）：新 head `bd81b3ee819f01bf3b1f95d67ab398ed2907690e`，dirty→blocked、behind 0、diff 恰 4 文件。
- 四单 CI 均 6 queued+1 skipped，不算通过，未合并等用户逐单验收。
- 登记：#1020 dirty 但 8139 文件巨型单，停登记留专轮（同 #826 口径）；draft dirty 单 #503/#759/#760/#763/#768/#770 待定性不解锁。

## 同行深研：FutureTools.io（采集 2026-12-20 20:30–20:32 CST，只学方法不抄内容）
- 身份：Matt Wolfe 个人品牌+小团队，2022 年末起；工具库实测 4,758 个（广告页自报 4,758+ 一致，底部文案仍写 4,500+ 未同步）；sitemap 9 分片（tools×5），索引 lastmod 停在 2026-11-12；在营证据成立（新闻流 12-17/18 条目、12 月新入驻工具）。
- P0 五簇：国内直连无（全英文、无地区/中文/支付字段）；平替弱（仅分类/短名单间接找，无平替区块/专页）；免费额度商用弱（四档定价标签，额度/水印/商用/绑卡无字段，价格仅 AI 摘要偶提）；对比弱（Top 20 月更短名单+评测，无并排对比表）；中文场景无（英文分类+副业玩法库，后者与已判不做冲突）。
- 核验呈现：准入人工审核、公开 75%+ 拒绝率与拒因（可学）；详情仅定价/分类/upvotes/入驻月份+AI 摘要，无核验日期/来源/作者/待核实/续核，纠错靠用户上报——弱于我方 tool-facts。Top 20 月更并显示 last updated 是其唯一日期化承诺。关停处置一手未述（第三方称有 Recently Removed 列表，C 级）。
- 商业化：提交免费；Featured 置顶每周最多 2 个且标识、横幅、newsletter 赞助，价格询价；公开承诺赞助买不到 Top 20/Matt's Picks/评测、联盟链接逐页标注不改排名——付费防火墙文案可学（学隔离与标识，不学卖位）。出站走 /go/<slug> 302、robots 禁 /go/；rel 未核实，不下卖链结论。
- SEO：/tools/<slug>、robots 克制、sitemap 分型；4,758 详情页 AI 摘要+标签有程序化薄页风险，其对冲是人工准入+向短名单收缩；sitemap 索引 lastmod 滞后约 5 周。
- 流量：官方核验数据缺失；站方自报 60k+ 月访客/25 万订阅（无工具与时间窗）；第三方 C 级估算 104K–335K/月互相冲突，只记十万级、不写官方、不宣称超越。
- 可学：①付费防火墙公开承诺（标识/限量/买不到编辑榜）映射未来商业化口径；②短名单优先于全目录（映射场景包/决策卡，我方带核验日期更强）；③公开拒绝率与拒因映射收录准入说明；④最近移除/待核实公开呈现（复用探活数据，部署后候选）。
- 不学：AI 摘要充详情、无核验元数据、只有定价标签、英文副业玩法库、新闻流扩张。

## 价值门
研究过门；新开发不过门：FutureTools 强项是个人品牌+newsletter 分发（不可复制），功能面 P0 五簇与核验呈现我方已覆盖或更强；唯一保留项「最近移除/待核实呈现+防火墙文案」待部署后复用探活数据再过门（须先核我方是否已有同类呈现）。瓶颈仍在逐单验收→部署→收录回路；本轮产出为解锁四单+全队列 dirty 定位（剩余 dirty 面已收窄到 #1028–#1037、#1020 巨型单与 draft/堆叠单）。

## 八态与用户项
研究/方案/独立复核：完成（双线并行：解锁+FutureTools 深研）；开发/测试：手工整合+三件套 delta+compare 核对（API 实测），CI queued 待终局；已创建PR：本报告入仓 PR（回链 #844）；批准实施按用户滚动解锁拍板；用户验收待（#1019 队首）。
用户项：逐单验收（#1019 合后 regen bypass；仓库变量 NAVHUB_SITE_URL/HEALTH_PROBE_URL 改 www）；恢复 3 台 Linux runner；P0-CD-0 取证+迁移台账 CSV；部署密钥/基线裁决/重部署；站长验证+sitemap、IndexNow/GA；llms.txt 保留/下线一句话裁决；#1020/#826/#837/#926/#933 专轮或关单裁决；draft dirty 单定性。
下一轮：读 #844 防重复；继续滚动解锁 #1028–#1031（docs 小单）；同行轮换未研对象；不新开词簇页。

## 来源（采集 2026-12-20）
https://futuretools.io/ ；https://futuretools.io/about ；https://futuretools.io/faq ；https://futuretools.io/submit-a-tool ；https://futuretools.io/advertise ；https://futuretools.io/tools?page=88 ；https://futuretools.io/robots.txt ；https://futuretools.io/sitemap.xml ；第三方 C 级：semrush.com/website/futuretools.io、saascity.io/directories/future-tools、fruitpunch.ai/review/future-tools
