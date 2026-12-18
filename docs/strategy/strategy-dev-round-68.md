# 战略轮次68（2026-12-19 04:28 CST）解锁储备序 #883（/graph 平替图谱页 SSR 内链枢纽）

## 实测状态（04:28–04:32 CST，三线并行：状态/台账/同行深研）
- main `df7c95e463b28ceab868ad6abd2415464c98a420` 未前进；open PR 196、issue 4（#844/#752/#720/#202）；dependabot 0、CodeQL 9（high5/medium4）。
- runner 仅 Windows online、3 台 Linux offline，CI 大面积 queued，不算通过；main health-probe 最近 failure（#752）。
- 线上旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`：apex 301→www，www 首页 200/813913B/TTFB 1.25s，/api/health 200 degraded，/api/hub/sites 200。流量无数据源，标无。
- 认领评论 7852508479（#844）。

## 切片与价值门（过门：解锁既有单，不新叠功能 PR）
轮次67登记储备序 #925→#924→#883→#901；#925（fixall 03:47）、#924（fixall 04:17）已解锁，本轮接 #883。台账扫描结论：P0 五簇（国内直连/平替/免费额度商用/对比/场景）已被在途单覆盖，瓶颈是 CI 队列与用户逐单验收，不是缺新切片；继续新开功能 PR 只加深队列。#883 内容为 /graph 客户端图谱页补 SSR 内链枢纽（平替 /similar、对比 /compare 等任务锚文本），是平替簇的内链发现面，解锁后可进验收队列。

## 本轮改动（随 #883 原分支推送，force=false，未合并等用户逐单验收）
- 分支 `fix/seo-graph-ssr-internal-links-20261218` 原 head `1a90091784836dab16c9febfd11eafc2179c5c7d` 同步 main df7c95e4：干跑冲突仅生成物三件套（CODEBASE_FILE_INDEX/docs-index/metrics），无真代码冲突。
- 生成物三件套真重生成（gen-docs-index/gen-docs-metrics/gen-file-index），三 --check 与 check-generated-consistency 全过（exit 0，推送前实测）。
- 本报告 docs/strategy/strategy-dev-round-68.md 随分支同步；净 diff vs main 为原 6 文件 + 本报告。
- 验证：seo-graph-internal-links 定向守卫测试本地实跑 3/3 通过（exit 0，临时同步 apps/web 镜像后还原、镜像未入提交，主克隆工作区干净）。

## 同行深研（采集 2026-12-19 04:28 CST，只学方法不抄内容）
- 一簇一主页面、不做筛选组合爆炸：国内直连主页给可核验字段（直连结论/核验日期方法/中文界面/注册支付门槛/免费额度）；平替页只在有真实差异数据时建，无差异批量页是 doorway 风险；免费额度标数值周期商用条款水印核验日期官网出处，过期降级；对比只做有意图且字段可比组合；场景以工作流包为主页面。
- 同行方法：AI工具集（ai-bot.cn）类目+专题合集，第三方审计称 sitemap 3,441 URL、首页内链 574、缺 canonical/结构化数据（第三方估算/审计，2026-12-05）——首页链接农场是反例；TAAFT 任务树+免费筛选（自述 56,000+ 工具，站点自述）；Futurepedia 类目+编辑评测/优缺点/定价/平替对比（第三方称 sitemap_tools 2,491 URL，2026-11-26）；Toolify 类目榜单多语言+第三方流量信号。以上均为站点自述或第三方估算，无官方流量数据，标缺失，不宣称超越同行。
- 结构化数据克制：BreadcrumbList 安全；SoftwareApplication 富结果要求 offers.price+评分/评论，我方已判不搬运星级、无自有评分宁可不标；ItemList 工具列表不保证富结果。
- 收录通道分引擎：Google 靠 sitemap+GSC；IndexNow 仅 Bing/Yandex/Naver 等，Google 与百度不参与，百度用自有推送/资源平台；IndexNow 只加速发现、不保证收录。
- 与我方约束：部署分叉未解前 main 切片不产生收录，不提前提交未上线 sitemap；www 四信号统一 https://www.58q8.com；/search noindex,follow 且不进 sitemap；llms.txt 下线与证据一致（Google AI 功能忽略 llms.txt），不重开专项；tool-facts 30 条上限+核验 TTL 即程序化质量门。
- 关键未知：中文词簇真实搜索量无一手数据（待百度指数/GSC/站长读数）；同行真实流量/排名/收录率无官方数据；部署后收录速度需上线后 2–4 周小批验证。

## 八态
研究/方案/开发/测试完成（本地定向）；独立复核未完成；PR #883 更新待 CI 定型与用户验收；部署/收录读数未完成。本轮不关单、不合并。

## 用户项（不变）
1. open PR 196 单逐单验收（clean 全绿先行；#883 解锁后进队列，储备下一单 #901）。
2. 3 台 Linux runner 恢复（CI queued 主瓶颈）。
3. 生产基线裁决后重部署（线上仍 b3c421dc）；NAVHUB_SITE_URL 改 https://www.58q8.com；站长验证 + sitemap 提交、IndexNow/GA；密钥对齐 #752。

下一轮第一动作：先读 #844 最新认领防重复；复核 #883 新 head checks 与 runner 状态，未定型则继续储备解锁 #901 或重复单仲裁（动手前先认领）。
