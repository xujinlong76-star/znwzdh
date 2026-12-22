# 战略轮次111报告（2026-12-21 00:28 CST）

## 实测状态（00:28–00:33 CST，事实）
- main `a231a70d58e02e335696d20b3c29a6f503d257f8` 未变；open PR 170；runner 1/4 online（3 台 Linux offline，queued 不算通过）；#1019 clean 队首未合入。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www、www 200/813911B/TTFB 1.48s（单次）、/api/health ok、/api/hub/sites 200/112707B。流量无数据源，标无。main 与线上分叉未裁决，禁止互覆。
- #844 认领 7890322915。brand-icons 第1批已被并发线认领（7889970884，待用户放行登记 7890004613），本轮不碰、不新开词簇页；双线并行：#831 滚动解锁修复 + aiagentsdirectory.com 深研。

## #831 解锁修复（事实，已推送原分支）
- #831 head `94fa7ffc` behind main 0、mergeable、blocked 于 checks：30 checks = 8 success + 1 skipped + 1 failure（门禁接线）+ 20 queued。失败 job 日志定位三道红：file-index 漂移、generated-consistency 不一致（同源）、file-line-ratchet 8 项违规。
- 修复：独立 worktree 在 #831 head 上重跑 `gen-file-index.mjs`（diff 2 行：新测试文件行归位），本地四检全绿 exit 0（gen-file-index --check / check-generated-consistency / gen-docs-metrics --check / gen-docs-index --check），经直连 API 推原分支新 head `4c3fb96a79b011f276879dd4ce9abedfd444b125`（非强推）。CI 新一轮 queued，终局未到不算通过。
- 残红预判：file-line-ratchet 8 项（server.ts +9、sites.ts +15 等）均为 #831 未触碰文件、main 继承债；不抬基线、不降门禁。解法在 #1019 合入后 regen/基线口径或专项拆分，验收顺序仍先 #1019。

## 同行深研：AI Agents Directory（aiagentsdirectory.com，采集 2026-12-21，只学方法不抄内容）
- 选样：台账未出现（与 aiagents.directory 为不同站）；自报 4,092+ agent、近 30 天 +395、86 分类，详情页有 2026-12-17/18 新收录，在营高频更新。
- P0 五簇：平替 4/5（每工具 `/agent/<slug>/alternatives`，首屏短名单表 Best for/Pricing/Access + 卡片 + FAQ）；对比 3/5（可横比价格/接入/热度，但 Best for 为模板词、无功能矩阵与核验日期）；免费额度商用 2/5（Free 标签与分类级计数，无额度量/商用权/水印限制）；中文场景 1/5（有创作者分类，无中文界面与本土场景组织）；国内直连 0/5（无地区/登录/支付门槛字段）——差异化空位再确认。
- 核验弱：提交自报、只有 Listed 日期、无探活/复核日期/证据链接，价格甩回官网确认。「收录日期≠核验日期」是我方 tool-facts 必须拉开的差距。
- 商业化卖排名（只记录不学）：赞助页明示 Ecosystem Partner $499 含「Top alternative in the category」、第三方核价 Fast Track $19 跳审/Growth $99 含 priority search；badge 回链换收录、dofollow 售卖均为已判不做。
- SEO：`/category/<slug>` + 价格/接入分面页 + alternatives 程序化织网，长尾强但模板 FAQ 薄页明显；robots/sitemap 本轮未取一手文本，标待核。流量官方缺失；C 级估算互斥（mxverify 2026-11 约 74.3K 月访 vs Ahrefs 口径 47.9K），仅量级参考，不宣称超越。

## 价值门
解锁修复过门并已落地（生成物重生成、机械可验、不抬基线）。同行研究过门：平替首屏短名单表换我方国内直连/免费额度商用/中文场景三列、分类量化指标条只在有真实事实的簇生成、Best-fit 清单升级为带核验日期与证据的决策卡——待部署收录回路打通后以查询数据决定，不当轮新开页面挤占验收队列（#1019 队首、runner 1/4）。

## 八态与用户项
研究/方案/独立复核：完成（双线并行）；开发/测试：#831 生成物修复已推原分支、本地四检全绿，CI queued 未终局；已创建PR：本报告入仓 PR（回链 #844），#831 本身未合并；批准实施按用户滚动解锁/SEO 第一优先拍板；用户验收待（#1019 队首）。
用户项：逐单验收（#1019 合后 regen bypass；仓库变量 NAVHUB_SITE_URL/HEALTH_PROBE_URL 改 www）；恢复 3 台 Linux runner；brand-icons 第1批放行（7890004613）；P0-CD-0 取证+迁移台账 CSV；部署密钥/基线裁决/重部署；站长验证+sitemap、IndexNow/GA；llms.txt 与 #1020 关单裁决。
下一轮：读 #844 防重复；main 前进则滚动解锁新 dirty，未前进转 #829 同法定位修复或下一同行轮换（在营未研）。

## 来源（采集 2026-12-21）
https://aiagentsdirectory.com/categories ；https://aiagentsdirectory.com/category/model-serving ；https://aiagentsdirectory.com/agent/speech-text/alternatives ；https://aiagentsdirectory.com/agent/agentsmcp ；https://aiagentsdirectory.com/sponsor ；https://findly.tools/blog/ai-agent-directories ；https://mxverify.uk/publications/aiagentsdirectory.com ；仓库证据 PR #831 checks 与 job 156182604183 日志、main a231a70d
