# 战略轮次60（2026-12-18 20:28 CST 起，SEO/流量第一优先）

## 实测状态（2026-12-18 20:28–20:35 CST）

- main `e99045dcb63f8a2aa6be0af4bac8f40a790278c0`（#956 marketplace 可抓取分页合入）；open PR 166、open issue 4；dependabot 0、CodeQL open 9；runner 4/4 online。
- 线上仍旧部署 `b3c421dcf2dcf4b647338e6a4f7e55dfa0ac492f`（/api/health build sha 实测）：apex 301→www，www 首页 200/813,907B/TTFB 1.60s，canonical `https://www.58q8.com`，/api/hub/sites 200/112,634B。main 与线上分叉不变，禁止互覆。
- 流量：无站长/GA 数据源，标无，不编造。

## 并发避让

批量解锁 batch2（#965/#966/#967/#971/#972/#975，20:28 CST 已回链完成）、batch3（#976/#977/#981/#983/#987/#767）、batch5（#838/#839/#849/#865/#911）在途，本轮不碰。认领评论：#844 issuecomment-7840432681。

## 深研（采集 2026-12-18 20:33 CST）

- canonical 信号一致性：Google 口径下 canonical 是提示而非指令，rel=canonical、sitemap 收录、内链三信号须指向同一 URL 才不互相拆票；sitemap 只放 canonical URL，参数变体（如 `?q=`）应 noindex 且不进 sitemap。来源：Search Central 口径二手汇总（ourseo.tools、forgeos.digital，C 级转述，官方原文部署后在站长平台复核）。
- 同行平替承接：AlternativeTo/SaaSHub 以「{工具} alternatives」目的地页承接平替搜索意图，靠竞品页内链图分发；第三方估算 DR 约 80–81（DirPilot 2026-10 检查，C 级估算，非官方流量），无官方流量数据，不宣称超越。只学方法（目的地页先行、内链分发），不抄内容。
- 与我方约束关系：/similar 是 P0 平替词簇主承接页，#884（canonical 归一+`?q=` noindex+SSR 内链）与 #903（进 sitemap STATIC_PATHS）正是三信号一致的两半；两单 dirty 阻塞用户验收，解锁优先于新叠切片。

## 价值门结论

过。理由：P0 承接链两单互补、代码面与 main 零重叠（见下三方核对），解锁后可逐单验收；不重开已判不做项（付费卖排名、投票榜、llms.txt 专项等）。

## 落地切片（已完成，未合并等用户逐单验收）

- PR #884 解锁：head `d20d7e004cf9` → `31fdc4bbdc341e25a1b960e3c3d07339887e7c71`（merge commit，parents=[原 head, main e99045dc]，推回原分支 `fix/seo-similar-hub-canonical-ssr-20261218`，非强推）。mergeable=True/blocked；相对 main 仍原 6 文件 +156/−17；checks 初查 9 个（8 queued+1 skipped，不算通过）。
- PR #903 解锁：head `8da488961c06` → `4ee10062b4a83903102b7e0908d3cb0c04ecc20f`（同法，推回 `fix/seo-similar-sitemap-20261218`）。mergeable=True/blocked；相对 main 6 文件 +60/−11；checks 同上。
- 三方核对：两单非生成物文件在 main 与各自 merge-base（#884: 9a295695；#903: 6937dc3c）blob 逐一相同，代码面零重叠，冲突仅生成物三件套。
- 生成物等价重生成：tree 以 main 为底叠加各单非生成物原样 blob；CODEBASE_FILE_INDEX/docs-index/metrics 按 gen 口径增量重算（#884：web-overlay 9650→9651、docs 254→255、合计 12011→12013、similar/page 58→102、docs-index 1748→1754 行、metrics src 315273→315317/testFiles 1690→1691/collected 1623→1624/docsMd 236→237；#903：docs 254→255、合计 12011→12012、sitemap-entries 251→254、indexation-policy 47→57、docs-index 1748→1754、metrics src 315273→315276/docsMd 236→237）。
- 更正一处旧口径：#903 上轮等价重生成把 docs-index 写成 docsMdGitTracked 88/entry tracked=true，与生成器常量（GIT_TRACKED_DOCS 87 份、新文档 disk-extra）不符；本轮两单均按生成器口径（87、tracked=false、source=disk-extra）重算。
- 未本地执行仓库代码（Git Data API 机械解锁+等价重算），以 CI 为准；queued 不算通过。

## 任务八态

研究✅ 方案✅ 独立复核（三方 blob 核对）✅ 批准实施（用户 20:23 批量解锁拍板+本轮认领）✅ 开发（解锁推送）✅ 测试（CI 待跑，未通过）⏳ 已创建 PR（#884/#903 续推+本报告 PR）✅ 用户验收⏳（未合并）。

## 阻塞与用户项（不变）

逐单验收 open PR 队列；生产基线裁决后重部署 main；P0-CD-0 只读证据与迁移台账 CSV 回传；站长平台验证+sitemap 提交；IndexNow/GA 配置；密钥对齐（#752）；仓库变量 NAVHUB_SITE_URL 改 https://www.58q8.com（#911 合并后）。部署/密钥/站长账号只能用户做。

## 下一轮计划

查 #884/#903 CI 定型；P0 dirty 余单（#871/#854/#915/#866/#856/#864 等）按同法逐单解锁（先查并发认领）；#885 首页 page.tsx 真冲突须人工解，不机械解锁。
