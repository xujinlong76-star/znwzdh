# 战略轮次46（2026-12-18）/similar 平替枢纽进 sitemap

## 周期与状态实测
- 周期 strategy-dev-hourly，2026-12-18 05:28 CST 起，SEO/流量第一优先，先读 Issue #844 认领（评论 7821730702）。
- main `9a295695d7c3c4995fa4d0caa3ac7281bd87c4ba`；open PR 85、open issue 4（#844/#752/#720/#202）；dependabot 0；runner Windows online、3 Linux offline，CI queued 不算通过。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/812,992B/TTFB 1.35s，health/hub 200。流量无数据源，标无。
- 避让：fixall 04:47 全量复核确认代码候选区被在途 PR 全覆盖；本切片取 #884 明示登记的待跟进项，不与在途切片重复。

## 知识掌握（采集 2026-12-18）
- 官方口径（Google Search Central sitemap 指南，经第三方整理转引，原文更新 2026-11-27）：sitemap 只放希望出现在搜索结果里的 canonical、可索引、200 URL；noindex/重定向/参数重复不放；priority/changefreq 被忽略，lastmod 只写真实更新时间。
- 同行：AlternativeTo/SaaSHub 的 alternatives 发现是其核心承接面（第三方 2026-11 核查：DR 约 80-82 为 Ahrefs 第三方指标、非官方流量；两站均拒绝非英文产品，中文平替意图无强占位）。同行官方流量数据缺失，标缺失，不宣称超越。
- 我方实测：`/similar` 无 ?q= 可索引、canonical 自指、?q= 变体 noindex（#884），但 `STATIC_PATHS` 15 条无 `/similar`，`sitemap.ts` 亦无此路径——P0 平替枢纽只能靠内链被发现。

## 价值门（过）
真痛点：平替是 P0 词簇，枢纽页收录口径已修（#884）却不在 sitemap，部署+站长提交后爬虫发现仍缺一环。反证：①sitemap 只是发现提示不保证收录，价值在补齐回路而非承诺流量；②只放无参数 canonical，?q= 薄页绝不进清单，守卫测试锁死；③与 #856/#881/#854 同文件不同 hunk，合入冲突一行可解。成本一行+守卫，收益为收录回路完整性。

## 本轮落地
- `apps/web-overlay/src/lib/seo/sitemap-entries.ts`：STATIC_PATHS 加 `/similar`（含口径注释）。
- `apps/web-overlay/test/indexation-policy.test.ts`：新增守卫——含 /similar、清单无 `?`、无 /search。
- 生成物三件套手工增量同步（本地检出执行被安全检查拦截，未能实跑生成器；主线 docs-index 索引行数本身已有漂移，合入前请重跑三 gen 脚本核对）。

## 决策四档
- /similar 进 sitemap：**本轮落地**。
- /weather 进 sitemap：**延后观察**，天气与 AI 工具选型定位无关，先定性再决定收录面。
- ?q= 变体/搜索结果页进 sitemap：**明确不做**（noindex 薄页）。
- 免费额度/商用承接页 /free-commercial：**先实验验证**，依赖 #871 快照合入（轮次40 规格），不另起第二套生成器。

## 八态与用户项
已完成研究、已形成方案、已开发、PR 创建后回链 #844；本地测试未实跑（执行环境拦截，守卫待 CI）、未独立复核、未用户验收、未部署。用户项不变：重部署当前 main、站长平台验证与 sitemap 提交、IndexNow/GA 配置、runner 恢复、密钥对齐。
