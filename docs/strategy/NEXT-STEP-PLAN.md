# 下一步方案（唯一维护件）

> 2026-12-25 用户转向令：战略研究已跑到轮次213、结论收敛，不再每轮拆一个同行/开报告 PR。
> 本文件是唯一方案，原地更新；每轮只推进最高优先级未阻塞项，报告写方案增量。
> 证据源：`competitor-learning-ledger.md`（轮次213止）、`seo-keyword-opportunities.md`、Issue #844、线上实测。
> 核心指标：有效工具发现次数。流量/收录无数据源时标「无」，不编造。
> 已判不做不重开：付费卖排名/跳队/卖链、每日投票榜/首发榜、LTD/优惠榜、BetaList 预发布、
> 大而全目录扩张、信息流、站内社交、独立稍后读、新建课程、搬运星级、意向售卖、
> 新标签页组件/CPS/搜索劫持、通用 MCP/agent 目录与托管网关、超级羊毛整包移植、llms.txt 专项。

## 当前实测基线（2026-12-26 16:28 CST，轮次246；main 8eae6a66 未真部署、open PR 245、runner 1/4；线上旧 build 7ba899c0 flapping、首页 25s 零字节超时；部署基底变量与线上 build 不一致为新硬门，解锁包 v2 见 docs/strategy/server-unlock-pack-20261226.md）

- 轮246 实测：main `8eae6a66775f`（#1704 合入+regen，Deploy 51922045922 部署 job skipped 未真部署；15:28 后新开 #1700–#1708、新合并 #1702/#1703/#1704 授权来源未核）；open PR 245（draft 81）、issue 18、runner 1/4（Linux 全 offline）、main checks queued/in_progress 不算通过、CodeQL open 3；#844 最新 fixall 16:17 回链无用户新指令。线上串行：health 200 ok 旧 build、首页 25s 零字节超时、sitemap 25s 只传 48,386B、feed 200、robots 静态影子、apex 301。**新硬门**：`DEPLOY_BASE_SHA=aa2e2587` 与线上 build `7ba899c0` 不一致（基底旧 40 提交），部署前用户须核对/更新；真部署走手动 dispatch+production 审批、GitHub-hosted 构建，不依赖自托管 runner。解锁包 v2 修正：首部署载荷只记基线、#1674 绑部署窗口、#1557 并行关（残值已复核）、#1662 阳性对照、robots 备份同窗口删、GA 硬验、冻结 SHA+回滚件+根因处置前置。tool-facts 30/10 direct、141 verified 零缺源、即梦 promo 已 stale、Vidu 12-28 到期，#1674 精确覆盖。流量/收录无数据源标无。以下轮239 基线保留作沿革。

- main `f8cbe58c700622f66399249bf2ea11f6a55214a9`（轮239 实测：用户 09:20 拍板后 #1656 09:21、#1662 09:22 按序逐单复核合入，main ca479c87→84b12faf→31bb3a23→regen f8cbe58c；**合并≠部署**：Deploy run 51876905575 部署 job skipped 实证，线上仍旧构建 7ba899c0；#1662 部署前硬门已清除，阶段2 只剩阶段0 服务器/真部署）；open PR 227（draft 76，最新 #1683 changelog 分享卡、#1682 arithmetic 深嵌套，均 ready/checks 19 failure/12 success/1 skipped 基线红、不进关键链）、open issue 18；runner 1/4 online（Windows，Linux 3 台 offline）；main head checks：CodeQL actions success、javascript-typescript in_progress、CI pending 零终局，均不算通过。#1525 保留为 #1491 未部署验证前的同文件唯一回退路线。必需检查=「CI 整体通过」+links-pr+CodeQL，基线红普遍，验收须分开基线红与本单增量红。
- **#1652 集成巨单标记（轮224 线⑨）**：ready、262 文件 +14840/−4048，碰 `.github/workflows/deploy.yml`（high: workflows）+ docker + 鉴权面（auth 页）；不进关键链验收序、不插队、排除 safe-merge，验收须按 high+巨单口径独立审（与 #826/#1020 巨型树同类风险），不得因 ready 优先于剩余关键链单。
- 线上（轮239 09:29–09:30 CST 低频串行复测）：**旧构建、未真部署、慢体流仍在**——health 200 ok 自报 `7ba899c0` v1.6.0（TTFB 1.42s）、首页 200/1,133,251B（TTFB 1.41s/总 15.31s，navigationData/NavigationContent 各 2 份、无 gtag）、sitemap 200/802,766B/7,624 loc（总 13.41s 慢）、feed 200/24,290B、robots 200/200B 静态影子（Disallow /search）、apex 301→www。五端点全 200 不等于恢复/部署；服务器容器/反代/boot 日志+真部署仍第一阻塞，新 main（含 #1656/#1662）用户不可见。流量/收录无新数据源标无。
- fixall 08:17 已证（#844 评论 8050628856）：sitemap 分片 #1547 与 lastmod 纪律 #1550 只在 main 未上线，线上 `/sitemap/core.xml` 404，500 来自旧构建而非 main 代码。再开 sitemap PR 即重复。
- 研究收敛结论（轮次213止）：tool-facts 逐字段 source/verifiedAt/TTL/探活强于绝大多数同行；国内直连/国内可用结构化呈现是反复确认空位；可迁移项均为并入既有切片（平替短名单表、不可核实专节、额度变更追踪、类目×定价切面绑字段、决策卡可引用句、TTL 降权），无独立新功能过价值门。瓶颈在逐单验收→服务器排查→真部署→收录回路。

## 阶段队列（依赖顺序，阶段未解锁不跳级开新功能）

### 阶段0 服务器/部署解锁【阻塞：用户项，第一阻塞；与阶段1 并行解锁，非阶段1 前置——验收合并可先行，部署须等本阶段】

- 目标：线上跑 main、health 稳定 ok（现抖动）、sitemap 200（已自行恢复、待部署后复测分片）。
- 证据：上节实测；12-24 假回滚根因（探针 301 误判）已由 #1500 合入 main 未部署。
- 前置/用户项：查旧实例/容器/反代/boot 日志；删静态 `/robots.txt` 让 Next 路由接管；GA_ID 入服务器部署环境；百度准入密钥入 GitHub Secret `NAVHUB_BAIDU_PUSH_TOKEN`；CRON_SECRET 对齐；AUTH_SECRET 轮换；runner 恢复。
- 最小切片：无代码切片（等用户项）；我方每轮复测留证。
- 验收：部署后 health 与 main 一致（多端点交叉判，不单看 SHA）、sitemap 分片 200、gtag 出现。
- 预期指标：收录回路可读数（当前无）。状态：研究/方案完成，批准/实施在用户。

### 阶段1 关键链 PR 验收序【六单已合并 2026-12-25；#1656/#1662 已合并 2026-12-26 09:21–09:22 CST；剩余单等逐单验收】

预检实测（轮次214）+ 决胜/过期审计（轮次215）+ 差异刷新（轮次216）：六单已于 17:47–17:49 合并（见增量日志），下表保留审计结论、behind 已按 18:28 compare 刷新（轮227 清死文）。顺序冻结：无用户验收/服务器解锁/线上症状新事实时不再重排（轮次217 线⑩）；轮227 线⑩指出队首 #1416 被 Linux runner 卡死不可刷新、#1662 隐私修复被压序，已提请用户拍板先行验收 behind0 两单（见剩余验收序），方案不自行重排。

| 序 | PR | 状态 | 审计结论 |
|---|---|---|---|
| 1 | #1491 storage 体流总超时 | **已合并** | 轮222 升队首：首页已恢复 200 但总耗时 28.4s 慢体流，与本单体流总超时最对症（轮221 线⑩已建议互换，当时无新事实未动，首页 45s/0B→200/28.4s 为新事实）；与 #1525 二选一首选（同改 `storage-adapter.ts`+同一测试）；fixall 11:17 独立复核通过（#844 8054519247），可逐单验收。注：合并≠部署，线上改善须等阶段0/2 |
| 2 | #1598 health 两处探测 1s 超时 | **已合并** | 轮222 降至第二（线⑩+首页恢复新事实）：只改善 health 有界等待，对首页慢体流/sitemap 500/feed 503 零改善，不得包装成治 degraded；验收须核超时语义不掩盖根因（服务器日志仍第一阻塞）、超时可观测地区分于真实故障、慢而健康的依赖（>1s）不得误报、两处探测一超时一正常时聚合口径须定死；正常探测耗时分布无数据，1s 阈值依据验收时须问清 |
| 3 | #1499 sitemap 双核心抛错保旧快照 | **已合并** | 增量真实、未被 #1547 取代：改的正是 #1547 新建的 `sitemap-server.ts`（+19/−1）；checks failure 为基线红；独立复核齐（维护 13:28） |
| 4 | #1416 旧页 308 承接 | behind93/blocked | 直接 SEO 承接、低风险；fixall 13:47 独立复核逻辑通过（8057683882）；验收前须刷新基线，但 Linux runner 全 offline 时刷新=旧 checks 证据作废且新 checks 无法终局，净负——runner 恢复后再刷新（轮227 线⑧） |
| 4b | #1604 sitemap 分片撞名守卫 | behind13/blocked | 轮221 降序（线⑦+⑩一致）：轮220 因新开插 3b 违反轮217 冻结规则（新开 PR 不是解锁新事实），且无已观测撞名、不治当前 sitemap 500、CI 未终局仅 fixall 自证；降至 #1416 之后，部署复测时随 sitemap 族验收，除非先证 main 已实际撞名 |
| 5 | #1452 E2E 堆内存 OOM【high: workflows】 | behind77/blocked | 改 `.github/workflows/ci.yml` 仅抬 `--max-old-space-size=4096`、注释自认只抬上限；按 high 口径审，验收须核是修泄漏还是只抬堆上限（后者掩盖） |
| 6 | #1595 feed last-good 兜底 | **已合并** | 降序：503 变陈旧 200 属卫生项；fixall 12:47 独立复核通过（8056337001） |
| 7 | #1557 Regen manifest 同步【迁移闭包相邻，按 high】 | behind15/blocked | 轮216 降至关键链末尾/真部署前再生：非必需检查解锁项，价值=manifest 与 main 对齐，后续每合代码单可能再过期，越早合越易再过期；维护轮 10:28 独立复核通过（#844 8053612516），按「对齐单」判不按「解红单」判 |
| 末 | #1414 百度 SEO【安全敏感：CSP 放宽】 | **已合并** | 状态订正（轮216），内容口径不变：不因 mergeable 提前——sitemap 块已被 #1547+#1499 覆盖、百度 JS 自动推送给 script-src 放行 `zz.bdstatic.com` 且已有 API 推送路线；拆分评估、末位，等部署+百度密钥解锁后再议；维护 13:28 独立复核通过（8057286169，CSP 仅加精确域名+守卫断言）；轮221 线⑨：验收口径按 high 执行（script-src 放宽属安全配置变更），防后续按普通单处理 |
| 末 | #1415 百度 API 推送 workflow【high: workflows】 | behind93/blocked | 真正执行百度 API 推送的单（`.github/workflows/baidu-push.yml`+`.env.example`+`scripts/baidu-push.mjs`）；不合此单则用户填完 `NAVHUB_BAIDU_PUSH_TOKEN` 百度推送仍不上线、阶段3 百度读数无从产生。独立末位（与 #1414 绑定已解除，#1414 已合并）、等密钥入 Secret 后按 high 口径验收；若判不合须在此写明理由；验收项：触发方式/最小 permissions/失败与配额处理/canonical www URL 来源/token 不入日志/`.env.example` 只占位符未动 `.env` 本体 |

- 移出验收序（轮222 线⑩，防误验收）：#1411 现版不可验收（behind82，白名单已被 main 追平过期、合入即永久误报，fixall 8059532437）→刷新重做后再议；#1493 sitemap 瘦身（behind42，分片后价值下降）→合前复核、证不出增量提请关闭；#1526 GA_ID 守卫（behind32）→绑定 GA_ID 入服务器环境时同步合，单独合无效果。非关键链已复核 CI 卫生单：#1600 search-results 真提取清棘轮（**已随六单合并**）、#1601 清 web-lint 未用变量（ready/blocked，复核证据见基线），排关键链之后、按基线红削减价值验收，不插队。
- 剩余验收序（沿原序删已合单、不重排，最终等用户逐单验收；behind 为 2026-12-26 02:28 实测（main 再前移 4 提交后全单再 +4））：#1416（验收前须刷新基线，behind 随 main 前移再增、验收时复测）→ #1604 → 【#1656/#1662 已于 2026-12-26 09:21–09:22 用户拍板按序逐单复核合入、暂不部署，移出剩余序；#1662 硬门清除】→ #1452（high: workflows，behind85，排除 safe-merge）→ #1557（**已被 main 吸收、提请关闭**：轮231 实测其 manifest 两条目 hover-seo-copy-1224.json/hover-seo-fields.ts 哈希已逐字在 main manifest 中，残值仅 docs 记录；behind23）→ #1415（high: workflows，behind101，等百度密钥入 Secret，排除 safe-merge；独立末位）；#1601（behind21）非关键链殿后；#1525（behind53）保留为 #1491 回退路线，阶段2 复测通过后再提请关闭。behind 单旧 checks 不可套 CI 降级判据，须等 runner 恢复刷新分支后重判。**轮227 提请用户拍板已裁决（2026-12-26 09:20）**：#1656/#1662 破序先行逐单复核合入、暂不部署（#844 评论 8081208771）；#1416 仍待 Linux runner 恢复后刷新再议。#1557/#1452 改事件触发（部署窗口/runner 恢复时再议），不占线性序诱使提前合并。#1599 本方案 PR 本身不在验收序内：材料性门槛（轮234 线⑩补丁）=①main 前移②出现足以改变验收序/阶段顺序的证据③阻塞解除或部分解除到改变下一步动作④用户新指令⑤线上状态机跃迁经复测互证（health/sitemap/feed 类别、整站可用性、线上 build、robots 接管；单样本耗时波动不算）⑥验收对象状态跃迁（关键链新单/high/同文件冲突/head 变更/checks 终局/被吸收）⑦期限跨越或新增安全告警；纯状态刷新只记本地台账。并请用户定其合入条件，否则唯一方案永远只活在分支上。
- 目标：按序逐单验收合并，队列降下来（产出远超验收，战略线不新开切片；dsh 批次 28 单所有权审计已完成，结论见基线）；#553/#690/draft/#826/#1020 不动。关单判据（轮次215 补）：增量被 main 取代且文件级证实、或与已合单二选一落败且复测无增量者，提请用户关闭，不 rebase 续命。
- 验收：每单合前复测 behind/冲突/checks（基线红单独标注，不冒充全绿）；合后 main CI 复测再合下一单。CI 降级判据（轮218 预写死，六单验收已执行完毕，保留为历史判据；剩余单均为 behind 单，不得直接套用放行，须等 runner 恢复刷新分支后重判）：runner 全 offline 或 main CI 合后 2 小时仍 pending/零 job 时，不无限等——下一单放行证据=该单 checks 失败集 ⊆ 基线红集（以 #1491 失败集为基线、逐项 diff 留 #844；轮221 线⑩补：须下钻到失败测试/日志条目级 diff，只比检查名会放过同名检查内新增失败；每合一单后由谁更新下一单分支、更新后旧 checks 证据作废重跑，执行前定死）且 behind0/mergeable 且已有独立复核；任一新增红（非已证 flaky）即停。本判据只适用于 behind0 单（轮222 线⑩）：behind 单（#1416 behind93、#1452 behind77 等）旧 checks 与当前基线红集不可直接子集比较，Linux runner 全 offline 时无法重跑，须等 runner 恢复刷新分支后重判，不得套用降级判据放行。降级只放行「逐单验收顺序」，不改变合并须用户逐单验收、不自动合并的规则。
- 预期指标：无流量指标；剩余单不是阶段2 部署前置（阶段2 只阻塞阶段0；#1662 硬门已于 2026-12-26 合入清除）。状态：方案完成，用户验收待。

### 阶段2 真部署与部署后复测【阻塞：仅阶段0 服务器/真部署；#1662 硬门已清除；其余剩余验收单进下一批、不是部署前置】

- **部署前硬门已清除（2026-12-26 09:22）**：#1662 百度自动推送门控已合入 main（31bb3a23，regen 后 f8cbe58c），#1656 sitemap core- 缓存分档同批合入；部署当前 main 不再有私有页 URL 外发百度的已知回归。服务器解锁后先部署当前 main 并按清单复测（含 #1662 负向验证，合入≠线上生效）。
- 复测清单（轮237 线⑧补判定项，骨架→可执行）：**首项核 #1662 已合入部署版本，并做负向验证**——`/search?q=`、`/admin/*`、`/me/*` 等私有/带参页不得出现百度自动推送脚本或外发（硬门验收证据，只核合入不够）；首页载荷 ≤600KB 预算且 `navigationData`/`NavigationContent` 各 1 份（现线上各 2 份/1,133,251B 为已知症状）、TTFB 多样本（间隔复测全过才定论，单样本不判恢复）；sitemap 分片冷 TTFB 与 loc 数（#1656 若随批部署另验 `core-` 分片 `Cache-Control` 落 300s 档，不随批标「本批不验」）；feed 200；health 与 main 一致（多端点交叉、不单看 SHA）；robots 须断言静态影子已除（无旧 `Disallow: /search` 影子文案、为 Next 路由版，不只看 200）；apex 301→www、hreflang。条件式预期：gtag 仅 GA_ID 已入服务器环境才必过、否则标预期缺失不判失败，百度 API 推送同理（等 Secret+#1415）；#1416 未合时旧 `/topic`、`/workspace` 仍 404 属预期不误报回归。失败判据：#1662 负向验证失败或 health/首页多样本仍超时/零字节→停推并回滚上一可用构建、保留日志待服务器侧根因，观察窗口至多样本全过为止。
- 验收：清单全过且留实测记录；部署 job 须看 job 级（run success 可能是 skipped）。状态：方案完成。

### 阶段3 收录回路读数【阻塞：阶段2】

- Google Search Console sitemap 已重交（发现 2,773 页，12-23 读数）；IndexNow 已推 7,640 条。部署后回填收录/查询读数。
- Bing 暂停口径不变（等用户先完成 Google 改密码）；百度 sitemap 配额 0，靠 API 推送（等密钥入 Secret）+移动首屏优化。
- 预期指标：收录页数、查询量（当前无新数据源标无）。状态：方案完成。

### 阶段4 P0 词簇一簇一主页面【阻塞：阶段2/3】

- 顺序：国内直连（空位最明确，tool-facts 现 30 条/10 direct）→ 平替 → 免费额度商用 → 对比 → 场景。
- 纪律：切面页必须绑结构化字段、无字段不建页；一簇一主页面防内耗。
- 证据：五簇顺序为方案综合判断（空位+证据强度+事实层就绪度），非关键词文件评分——`seo-keyword-opportunities.md` 无五簇评分、只有逐簇优先级（轮次215 线⑤核正）。限定：①国内直连现仅「精选短名单」(/cn-direct) 可推进，品类清单簇触发条件（单品类 direct≥8）未满足；②平替落地形态为详情页嵌入、独立平替页延后观察；④对比限「核验五字段对比」，泛对比簇为 P1；⑤场景限短视频/小红书/PPT 具体簇，泛任务词 P1。文件另有 P0 的 GEO/AI 答案引用、约束型任务词、平替归因读数未映射五簇，归阶段5/6 不视为降级。搜索量数据源：无。状态：研究完成，开发未运行。

### 阶段5 研究可迁移项落地【阻塞：阶段4 或并入既有切片】

- tool-facts 续核（硬期限：首批 73 字段 2027-01-15 到期、次批 32 字段 2027-01-16 到期（轮238 实算补全），续核 01-14 前完成；轮次215 线⑥实测 main 口径 30 条/10 direct、141/210 字段 verified 且 source/verifiedAt 全覆盖、即梦促销价原 verifiedAt 12-16 已 stale、Vidu 原 12-21 将于 12-28 stale——轮234 已官网复核并开续核 PR #1674（head 08dc9f16、behind0、本地 22/22、checks 终局 19 failure/12 success/1 skipped 与基线红同集，等逐单验收；未合并前线上/main 仍旧 verifiedAt，不冒充已续核）与 TTL 降权；不可核实专节；平替短名单表（Signals 换核验信号：verifiedAt/探活/额度，非人气，轮次213）；额度变更追踪；决策卡可引用句（字段+数值+verifiedAt+来源，轮次212）；类目×定价切面绑字段（轮次213）。
- 每项过价值门后最小切片开 PR。状态：促销续核已创建 PR #1674 待用户验收，其余研究/方案完成、开发未运行。

### 阶段6 埋点读数迭代【阻塞：阶段2/3】

- 场景完成率埋点（#1132 已合入上线）读数回填后，按有效工具发现次数迭代阶段4/5 顺序。状态：方案完成，读数无。


## REA 竞品研究口径与首测记录（2026-12-25 用户令）

- 工具：REA（Reverse Engineer Anything）CLI 7.2.0 锁版本装于本机 `~/workspace/tools/rea/bin/rea`（不在 PATH；无 Ghidra 等原生引擎，JS/Electron/网站静态分析可用；Muse 不是其 MCP 客户端，只用 CLI）。工具本体不入仓。
- 口径：只分析公开可访问同行网站/公开包的页面结构、路由、字段、接口形态与转化路径；好功能借结构方法、用我方代码与数据（tool-facts 等）重新实现，改得更适合中文创作者/小微与国内直连空位；不复制对方代码、文案、数据、品牌与视觉资产；不绕过登录/付费墙/反爬，不抓取对方数据库内容；已判不做功能（付费卖排名/投票榜/卖链等）不克隆；每个候选过价值门、进本方案队列排序，阶段顺序不变。
- 首测记录（2026-12-25）：对象 chooseai.io，本机 headless Chrome 开 CDP loopback，`list-browser-targets` 正常，`analyze-web-bundle` 报 `target_not_allowed`。定性：origin 范围校验、非反爬；下次按需用时省略 `--allowed-origins` 或填精确 origin 先验证一例，不绕过其安全门。
- 现状：本地 research 输出为空，REA/克隆候选未过价值门（阶段0/2 未解锁、无能改变顺序的证据缺口）；原始 bundle 只留本地，结论提炼进本方案，不上传同行源码片段。

## 挂账清单（散落复核结论合并收录，2026-12-25）

- decision-kit 裸 `<a>` 4 处候选（维护 09:28）。
- #1499 双核心空数组不抛残余、/hot 死按钮（维护 12:28）；#1499 已合并，残余待复核是否仍在 main。
- #1414 connect-src 未放百度、keywords 空值残余；video-seo escapeXml 不剥控制符（维护 13:28）；#1414 已合并，残余待复核。
- clipboard.ts 异常泄漏 textarea；#1411 现版失效（维护 16:28，#1411 已移出验收序）。
- #1557 manifest 33/33 哈希重算通过（维护 10:28）；#1604 harness 5 类对抗用例（维护 14:28）；#1416 逻辑通过但须刷新基线（维护 15:28）。
- collections 无上限核实属实，降级挂账，不单独开 PR。
- fixall 17:47 登记 sitemap `core-` 缓存分档潜伏 bug，已由 fixall 18:17 认领并开 PR #1656（head fdd894af85eb，2 文件，守卫 10/10 自证，等逐单验收）；维护线勿重复碰同一切片。
- clipboard.ts:86-99 异常泄漏 textarea、video-seo.ts:652-663 escapeXml 不剥 C0 控制符（对照 feed.ts 已有正确实现）：2026-12-25 18:28 维护线⑧已证实（克隆形态+台账 main 复核互证，修复须 web/web-overlay 双份镜像），待队列下降打包一单，不单独开 PR。

## 增量日志

- 2026-12-26 16:28 CST 轮次246：解锁包 v2+部署基底硬门。main 8eae6a66 未真部署（Deploy job skipped）、open PR 245、线上 flapping（首页 25s 零字节、sitemap 传不完）；实测部署机制=手动 dispatch+production 审批+GitHub-hosted 构建（不依赖自托管 runner），`BASELINE_CONFIRMED=true` 但 `DEPLOY_BASE_SHA=aa2e2587`≠线上 build 7ba899c0（旧 40 提交），部署前用户核对/更新。线⑩修正 v1 口径八处（见基线节）。零新 PR/零新切片，方案+解锁包推 #1599 既有分支、#844 回链。下一项：用户服务器根因处置+基底核对+真部署后阶段2 复测；#1557 并行关、#1674 绑部署窗口。阻塞在：用户（服务器+部署+验收）。
- 2026-12-26 09:28 CST 轮次239：**材料性变化**——用户指令执行+验收对象跃迁（门槛④⑥①③）。#1656（09:21）/#1662（09:22）按用户 09:20 拍板逐单复核合入、暂不部署，main ca479c87→f8cbe58c（regen），Deploy 51876905575 部署 job skipped 实证未真部署；**#1662 部署前硬门清除，阶段2 下一步只剩阶段0 服务器日志/删静态 robots/GA_ID 等用户项+真部署复测**。open PR 227（draft 76，新增 #1682/#1683 checks 19/12/1 基线红不进关键链）、open issue 18、runner 1/4（Linux 全 offline）、main CI pending/CodeQL 在跑不算通过、#844 最后为 fixall 09:17 回链无新用户指令。线上串行五端点全 200 仍旧 build 7ba899c0：首页 1,133,251B 双份总 15.31s、sitemap 7,624 loc 总 13.41s、feed 200、robots 静态影子、无 gtag——慢体流未解。增量=方案基线/阶段1 剩余序/阶段2 硬门状态同步+tool-facts 73+32 搭车补全；无新切片/新 PR（瓶颈在服务器部署，线⑦⑩反方成立），方案更新推 #1599 既有分支并 #844 回链。REA/克隆不过价值门不查；P0 五簇不改序；tool-facts #1674 待验收（12-28 Vidu 到期事件）。下一项：用户服务器侧解锁（容器/反代/boot 日志、删静态 robots、GA_ID 入环境）后真部署 main f8cbe58c 按阶段2 清单复测；或逐单验收剩余序 #1416（待 runner）/#1557 关闭。阻塞在：用户（服务器+Linux runner+验收）。
- 2026-12-26 07:28 CST 轮次237：**材料性变化**——部署复测清单判定缺口（门槛②，改变阶段2 执行动作）。main `ca479c8719cf990e0c762f3421f5549592be78c4` 未前移、未真部署；open PR 225（draft 76，fixall 新开 #1677/#1679 ready 不进关键链）、open issue 18、runner 1/4（Linux 3 台 offline）、main CI pending 不算通过、#844 无用户新批示。线上 07:30 串行五端点全 200：首页 1,133,251B 双份（与轮236 逐字节同量，529KB 单份读数定性为不代表现行线上）TTFB 1.32s/总 10.40s 慢体流仍在、health 回 ok 旧 build 7ba899c0（06:28 degraded，抖动未稳单样本不报恢复）、sitemap 200/7,624 loc TTFB 1.28s、feed 200/50、robots 静态影子、无 gtag——阶段0 服务器日志+真部署仍第一阻塞，#1662 硬门不变。增量=线⑧⑩解锁准备：阶段2 复测清单补四类判定项（载荷预算/双份断言+多样本、#1662 私有页负向验证、robots 内容断言、gtag/百度条件式预期与回滚判据、#1416 未合预期 404）；线⑩指出阶段1 线性序把 #1662 压在 #1416/#1604/#1656 后与硬门逻辑张力，建议 #1662 事件触发第一顺位、#1656 降为可选随批（仍等用户拍板、方案不自行重排）。线④⑤无增量（REA 不过价值门不查、P0 五簇不改序、收录无新数据标无）；线⑥ tool-facts main 口径 30 条/10 direct、verified 141/210 source/verifiedAt 零缺失、即梦 promo stale 待 #1674、Vidu 12-28 到期、1月波次 73+32 字段 01-14 前续核。无新切片/新 PR，方案更新推 #1599 既有分支。下一项：用户拍板 #1662 事件触发先行（#1656 随批或下一批）+#1557 关闭，或服务器/Linux runner 解锁后（先处置 #1662）部署 main 按新清单复测。阻塞在：用户（服务器+Linux runner+验收）。
- 2026-12-26 06:28 CST 轮次236：**材料性变化**——方案自身口径矛盾（门槛②，足以改变部署动作）。main `ca479c87` 未前移、未真部署；open PR 222（新增 #1676 /search 索引口径守卫 ready）、open issue 18、#1662/#1656/#1599 head 全不变。线上串行：首页 200/1,133,251B TTFB 5.24s、health 200 但 status 回 degraded（05:28 轮 ok，抖动未稳）旧 build 7ba899c0、sitemap 200/802,766B、feed 200、robots 静态影子——阶段0 服务器日志+真部署仍第一阻塞。增量=线⑧抓到阶段2 正文「服务器解锁后先部署当前 main」+复测清单未列 #1662，与阶段1「#1662 部署前硬门」自相矛盾，照字面执行会部署带 #1414 无门控百度推送的 main；本轮补正：#1662 为「剩余单非部署前置」唯一例外，未处置（合并或用户明确豁免）不部署，写进阶段2 标题/硬门段/复测清单首项；#1656 无隐私面不构成硬门、不捆绑阻塞。线⑨：无 high 路径误排自主项；线⑥ tool-facts 30条/10 direct、即梦 promo 已 stale 待 #1674 验收、1月波次 01-14 前续核不变；线④⑤⑦⑩：REA/克隆不过价值门不查、P0 五簇不改序、新切片反证成立、不催推验收序。无新切片/新 PR，方案更新推 #1599 既有分支。下一项：用户拍板 #1662/#1656 先行或部署硬门事件触发+#1557 关闭，或服务器/Linux runner 解锁后（先处置 #1662）部署 main 复测。阻塞在：用户（服务器+Linux runner+验收）。
- 2026-12-26 05:28 CST 轮次235：**材料性变化**——验收对象同文件冲突（门槛⑥）+线上抖动同轮互证（门槛⑤）。main `ca479c87` 未前移、未真部署；open PR 221（draft 76，新增 #1675）、open issue 18、runner 1/4（Linux 全 offline）、main checks 4 success/1 failure/1 skipped/1 in_progress、CodeQL open 3、dependabot 0、#844 无用户新指令。线上首测首页/health 25s 零字节、复测 health ok 旧 build 7ba899c0/首页 200/1,133,249B 双份，sitemap 200/7,624 loc 但 TTFB 20.70s，feed 200/50、robots 静态影子、apex 301——抖动未稳，阶段0 服务器日志+真部署仍第一阻塞，#1662 部署前硬门不变。增量=解锁准备冲突预检：#1672/#1673/#1674 checks 终局同为 19 failure/12 success/1 skipped（基线红集）、#1675 checks 在跑（2 failure links-pr/门禁接线、4 in_progress，不算通过）；四单均无 high，文件面互不重叠，唯 #1673×#1675 同改 `docs/CODEBASE_FILE_INDEX.md`、#1675×关键链 #1604 同改 `apps/web-overlay/src/lib/seo/sitemap-shards.ts`（任一先合，另一单验收前须刷新基线/解冲突并重跑 checks），与 #1656/#1662 无同文件重叠。REA/克隆不过价值门不查（research 空）；P0 五簇不改序（无搜索量/收录新数据）；tool-facts 续核 #1674 待验收。无新切片/新 PR，方案更新推 #1599 既有分支。下一项：用户拍板 #1662/#1656 先行或部署硬门事件触发+#1557 关闭，或服务器/Linux runner 解锁后部署 main 复测。阻塞在：用户（服务器+Linux runner+验收）。

- 2026-12-26 04:28 CST 轮次234：**材料性变化**——线上状态机跃迁（门槛⑤）+期限跨越（门槛⑦）。main `ca479c87` 未前移、未真部署；open PR 217（draft 76）、open issue 18、runner 1/4（Linux 全 offline）、main checks 4 success/1 skipped/1 waiting、CodeQL open 3 不变、#844 无用户新指令。线上 04:29 串行：首页 200/1,133,251B、health ok 旧 build 7ba899c0、sitemap 200、feed 200、robots 200、apex 301；但 fixall 04:17 health degraded+首页首测超时——抖动未稳，不报「已恢复」定论，阶段0 服务器日志+真部署仍第一阻塞，#1662 部署前硬门不变。增量：①tool-facts 两 promo 字段到期（即梦 12-16 核验已逾 7 天 TTL stale、Vidu 12-28 到期），官网 04:33 一手复核两价仍成立（即梦 ¥33/4.8折/续费¥69/725积分、Vidu $8.25/划线$10/年付$99/800积分），续核切片 PR #1674（head 08dc9f16、本地 tool-facts 22/22、无 high、等逐单验收）；其余字段最近到期 2027-01-15 波次（73 字段）宜提前排期。②#1656/#1662 head/behind8 全不变、验收包仍有效；线⑦反方：不推进线性验收序（队首 #1416 runner 卡死、合入只扩大未部署归因面）、无新功能过价值门。③材料性门槛补丁入正文（线⑩）。REA/克隆不过价值门不查（research 空）；P0 五簇不改序（无搜索量/收录新数据）。下一项：用户拍板 #1662/#1656 先行或部署硬门事件触发+#1557 关闭，或服务器/Linux runner 解锁后部署 main 复测。阻塞在：用户（服务器+Linux runner+验收）。
- 2026-12-26 03:28 CST 轮次233（本地台账补记）：main 未前移、open PR 215（新增 #1669）、线上 03:30 仍 degraded/sitemap 500/feed 503、首页 529,049B；无材料性增量，只记本地、未推 #1599。
- 2026-12-26 02:28 CST 轮次232：**材料性变化**——main 再前移 4 提交至 `ca479c8719cf990e0c762f3421f5549592be78c4`：#1663 任务智能A1（01:34）+#1666 首页局部重构（02:20）合入+两次 regen，执行线 #844 无记录；Deploy 51828296473 部署 job skipped 未真部署，新功能用户不可见。open PR 215→214（#1663/#1666 合入、fixall 新开 #1668 feed pubDate 归一 ready 不进验收序）、draft 76、open issue 18、runner 1/4 不变（Linux 全 offline）、main head 仅 CodeQL 2 success、CI pending 零 job。线上整站恢复快回（首页 200/2.37s、health degraded 旧 build 7ba899c0、sitemap 500、feed 503、robots 静态影子、apex 301），01:29 零字节超时自行恢复、根因仍待服务器日志。增量：剩余验收单 behind 全再 +4 刷新（#1656/#1662 behind8，验收包 checks 证据继续过期）；#1663/#1666 同改 navigation-content 已合入、所有权待核项关闭，但其与 #1656/#1662 无同文件重叠（维护轮231 已证 layout/sitemap shard 不覆盖）；顺序不重排。REA/克隆不过价值门不查（research 空）；P0 五簇不改序；tool-facts 无新到期（Vidu 12-28 条件式）。无新切片、无新 PR，方案更新推 #1599 既有分支。下一项：用户拍板 #1662/#1656 先行或部署硬门事件触发+#1557 关闭，或服务器/Linux runner 解锁后部署 main 复测。阻塞在：用户（服务器+Linux runner+验收）。

- 2026-12-26 01:28 CST 轮次231：**材料性变化**——main 前移 4 提交至 `be01358ae997dec1846ec3957c40856cb5cf6e0a`：#1664 migration manifest 解锁（01:05 合入）+#1665 sitemap origin 收敛503+/en lang（01:09 合入）+两次 regen，执行线在 #844 无记录（merged_by 仅账号名）；Deploy 51819577597 部署 job skipped 未真部署。open PR 212→215（新开 #1663 任务智能A1/#1666 首页胶囊/#1667 研究包入库闸门均 ready 不进验收序，#1663/#1666 同改 navigation-content.tsx 且碰 apps/web 侧、所有权待核）、draft 76、open issue 18、runner 1/4 不变（Linux 全 offline）、新 head checks 仅 CodeQL 2 success、CI pending 零 job 不算通过。线上部分恢复又波动：fixall 01:17 报 health degraded 旧 build 7ba899c0/sitemap 500/feed 503，本轮 01:29–01:31 串行 www 五端点仍 20s 零字节超时、apex 恢复 301（TTFB 4.56s 偏慢）导向无响应 www，用户侧仍不可用，根因仍待服务器日志。增量：①#1557 manifest 改动已被 main 完全吸收（两条目哈希逐字一致实测），移出验收序、提请用户关闭；②剩余单 behind 全 +4 刷新（#1656/#1662 behind0→4，验收包 checks 证据随之过期、验收前须刷新重判）；③#1665 同改 layout.tsx 与 sitemap/[shard]/route.ts，#1662/#1656 验收时须复核与新 main 的文本/语义重叠（mergeable 仍 True/blocked）；④死文搭车修正随本轮材料性推送（behind 口径、#1557/#1452 事件触发与线性序、基线标题）。REA/克隆不过价值门不查（research 空）；P0 五簇不改序；tool-facts 无新到期（Vidu 12-28 条件式）。无新切片、无新 PR，方案更新推 #1599 既有分支。下一项：用户拍板 #1662/#1656 先行或部署硬门事件触发+#1557 关闭，或服务器/Linux runner 解锁后部署 main 复测。阻塞在：用户（服务器+Linux runner+验收）。

- 2026-12-25 21:28 CST 轮次227：main 未前移（38363734）、open PR 212 不变（draft 76、无 >#1662 新单）、open issue 18、runner 1/4 不变（Windows online、Linux 全 offline）、main checks 6 success/3 failure/2 skipped/21 queued 不变；#844 无用户新指令（fixall 20:47/21:17 只读复核、safe-merge 无动作）。线上恶化：首页/health/apex 三端点 45s 零字节、sitemap 500、feed 503、robots 静态影子 200——服务器层，阶段0 紧迫性再升。增量=①#1656 独立复核补齐（逻辑通过、无双份、守卫字符串断言残余）+#1656/#1662 checks 终局（均 12/19/1、失败集逐项相同=基线红）；②线⑩反方成立：队首 #1416 被 runner 卡死、#1662 隐私修复被压序，提请用户拍板 behind0 两单先行验收，方案不自行重排；③清表内死文/过期 behind（+13 系统性过期）、补 #1557/#1652/#1662 high 标注、#1557/#1452 改事件触发、#1599 设材料性推送门槛并请定合入条件。REA/克隆不过价值门不查；P0 五簇不改序（无搜索量数据）；tool-facts 无到期（Vidu 12-28 条件式不变）；桌面首屏 fullCardsInView=0 只登记不开发。无新切片、无新 PR，方案更新推 #1599 既有分支。下一项：用户拍板 #1662/#1656 先行验收，或服务器/Linux runner 解锁后部署 main 复测。阻塞在：用户（服务器+Linux runner+验收）。

- 2026-12-25 20:28 CST 轮次226：main 未前移（38363734）、open PR 212 不变（draft 76、无 >#1662 新单）、open issue 18、runner 1/4 不变（Windows online、Linux 全 offline）、main checks 新增一红（响应式矩阵 in_progress→failure，共 3 failure/21 queued）。线上恶化复现：首页 45s 超时 0B、feed 503/28.6s、robots 静态影子 11.9s、health degraded 7ba899c0、sitemap 500、apex 301；流量/收录无新数据源标无。剩余验收序 9 单 behind 全零变化（线⑧⑨逐单实测）、#1599 behind0、#844 无用户新指令（fixall 20:17 占用 #1662/#1411/#1416/#1526 刷新，本轮避让）。增量=恶化证据入基线（阶段0 服务器排查紧迫性上升，静态文件亦慢指向服务器层而非应用单点），无新切片、无新 PR，方案更新推 #1599 既有分支。REA/克隆不过价值门不查；挂账打包否决（队列未降、一半未证实、零解锁价值）；P0 五簇不改序；tool-facts 无到期（Vidu 12-28 条件式不变）。下一项：用户服务器/Linux runner 解锁后部署 main 复测，或剩余单逐单验收。阻塞在：用户（服务器+Linux runner+验收）。

- 2026-12-25 19:28 CST 轮次225：main 未前移（38363734）、open PR 206→212（draft 76）、open issue 18、runner 0/4→1/4（Windows online、Linux 全 offline）、main checks 6 success/2 failure/2 skipped/21 queued/1 in_progress、CI queued、Deploy 部署 job skipped 非真部署。线上首页 200/529,049B 但 TTFB 20.9s/总 35.8s 慢体流复现，health degraded 7ba899c0、sitemap 500、feed 503、robots 静态影子、apex 301 不变；流量/收录无新数据源标无。增量=①fixall #1662（百度自动推送门控，behind0/ready，修 #1414 回归）入验收序 #1656 后、#1452 前，不插队；②口径收敛回写正文：阶段2 只阻塞阶段0、#1525 保留回退路线、#1415 绑定死文作废、#1452/#1557/#1415 明标排除 safe-merge（线⑨⑩）；③新增 PR 中除 #1662 外无 #844 认领记录，去重缺口待核。REA/克隆不过价值门不查；P0 五簇不改序；tool-facts 无到期（Vidu 12-28 条件式不变）。无新切片、无新 PR，方案更新推 #1599 既有分支。下一项：用户服务器/Linux runner 解锁后部署 main 复测，或剩余单逐单验收。阻塞在：用户（服务器+Linux runner+验收）。

- 2026-12-25 18:28 CST 每小时维护轮（十线）：main `3836373474ab604082278eaf15d5efac9b380a41` 未前移（六单合入点）；open PR 206（draft 71，最新 #1656 fixall sitemap core- 修复）、open issue 18、CodeQL 3（#359/#358 high、#252 medium）、dependabot 0、runner 0/4 全 offline。main head check-runs 7/7 completed：4 success、2 failure（重出文档生成物三件套、E2E desktop-chromium，均为基线红延续）、1 skipped（部署，skipped 不算通过）；CI workflow run 51765699997 pending 零 job，不算通过。线上串行复测：首页 200/529,057B 总 8.04s（较 17:28 的 36.16s 改善但仍慢）、health degraded 自报 7ba899c0 v1.6.0、sitemap.xml 500、feed.xml 503、robots 200 静态影子、apex 301→www。流量/收录无新数据源标无。增量修正四项：①阶段2 依赖订正——真部署只阻塞于阶段0（服务器/runner），剩余验收单不是部署前置，服务器解锁后先部署当前 main 复测、剩余单进下一批；②#1525 不提前关闭——#1491 未部署验证前它是同文件唯一现成回退路线，阶段2 复测通过后再提请关闭（线⑦实测 #1525 behind45、增量未被 main 吸收）；③剩余单实测 behind：#1601/#1604 各 13、#1557 15、#1525 45、#1452 77、#1416/#1415 各 93，七单均 mergeable/blocked、增量均未过期；runner 恢复后建议先刷新重跑 #1601（纯删未用变量、清基线红减噪）→#1604，#1557 改事件触发（部署窗口确定后再生→合→立即部署），#1452 在 runner 恢复时跳队评估、#1415 与百度密钥入 Secret 绑定；④新增 #1645–#1656 中仅 #1652 触 high（workflows+docker+鉴权面，262 文件），排除自动合并，#553/#690 不动。本轮不新开 PR（线⑩反方：瓶颈在验收→部署，队列 206），只更新本文件既有 #1599 分支。下一项：用户服务器/runner 解锁后部署 main 复测，或逐单验收 #1601/#1604 起。阻塞在：用户（服务器+runner+验收）。

- 2026-12-25 18:28 CST 轮次224（六单合并后首个战略轮）：main 未前移（38363734）、open PR 198→206、open issue 18、runner 0/4 全 offline、main checks 4 success/2 failure（Regen、E2E desktop）/1 skipped（部署 job skipped 实证未部署）、CI pending。线上首页单样本总 2.94s（17:28 为 36.16s 慢体流，旧构建下恢复、原因未证，不改未部署口径）、health degraded 7ba899c0、sitemap 500、feed 503、robots 静态影子未变。增量=①剩余验收单 behind 精确刷新（#1416 93/#1604 13/#1452 77/#1557 15/#1415 93/#1601 13/#1525 45）；②#1656（behind0）入 sitemap 族验收位（#1604 后，不插队）；③#1652 集成巨单（262 文件、碰 deploy.yml）标 high 防插队。REA/克隆无新证据缺口、不过价值门，不查；P0 五簇不改序；tool-facts 无新到期（Vidu 12-28 条件式不变）。无新切片、无新 PR，方案更新推 #1599 既有分支。下一项：阶段0 用户解锁（服务器/runner）后真部署复测，或剩余单逐单验收。阻塞在：用户（服务器+runner+验收）。

- 2026-12-25 17:47–17:49 CST 关键链六单合并：用户拍板「六单按序逐单验收，逐单复核后合、暂不部署」，#1598→#1491→#1499→#1595→#1600→#1414 全部合入，main `898b606c`→`38363734`，#844 评论 8062723969 回链。#1414 复核抓 CSP 双份漂移并补修复提交。未部署，线上症状口径不变；下一项=阶段0 服务器/runner 解锁后真部署复测（阶段2），或剩余单逐单验收。阻塞在：用户（服务器+runner+验收）。

- 2026-12-25 17:28 CST 轮次223：main 未前移（898b606c）、open PR 189→200（draft 62，新增 #1634–#1644 全 draft）、open issue 18、**runner 0/4 全 offline**、main head checks 8 failure/4 success/1 skipped（probe/harvest/regen/E2E 红，基线红）。线上首页 200/529,049B 总 36.16s 慢体流、health degraded 7ba899c0、sitemap 500、feed 503、robots 静态影子。增量=新增 draft #1637–#1644 所有权审计补齐（全 deliverables+1 脚本，与关键链零重叠、无 high，不进验收序）；队首 #1491 head c8224d289b17 未变、blocked，等逐单验收；runner 全 offline 使 CI 降级判据（behind0 子集比对）成为验收放行唯一证据路线，behind 单仍须等 runner。REA/克隆无新证据缺口、不过价值门，不查；P0 五簇不改序；tool-facts 无新到期。下一项：用户逐单验收 #1491 起，或服务器/runner 解锁。阻塞在：用户（验收+服务器+runner）。

- 2026-12-25 16:28 CST 轮次222：main 未前移（898b606c）、open PR 181→189（draft 51，新增 #1626–#1633 全 draft）、open issue 18、runner 1/4、main CI 仍 pending。线上部分恢复：首页 45s/0B→200（TTFB 3.44s/总 28.41s/529,049B 慢体流）、health degraded TTFB 2.19s、sitemap 500、feed 503。增量=①dsh 批次 #1606–#1633 所有权审计完成（27 draft/1 ready docs；与关键链仅 #1621×#1557 manifest 重叠且 #1621 迁移相邻按 high、批内 navigation-card 三单/head-twin 两单同改待去重，其余不撞关键链）；②队首互换 #1491 升第一、#1598 降第二（首页恢复慢体流新事实，线⑩）；③#1411/#1493/#1526 移出验收序单列重做/关闭候选/绑定等待，#1600/#1601 补入非关键链已复核；④CI 降级判据限定 behind0；⑤阶段0 标注与阶段1 并行解锁非前置。REA/克隆仍不过价值门（research 空、无改变顺序的证据缺口）；P0 五簇不改序；tool-facts 无新到期（Vidu 12-28 条件式）。下一项：用户逐单验收 #1491 起，或服务器/runner 解锁。阻塞在：用户（验收+服务器+runner）。

- 2026-12-25 15:28 CST 轮次221：main 未前移（898b606c）、open PR 161→181（draft 24→43，新增 #1606–#1625 二十个 dsh-* 为主、#844 未见认领）、open issue 18、runner 1/4、main CI 仍 pending。线上继续恶化：首页 45s 超时 0B（整页无响应）、health degraded TTFB 6.13s、sitemap 500、feed 503。增量=①#1604 降序 3b→4b（线⑦+⑩：轮220 插队违反冻结规则、无已观测撞名）；②#1411 现版不可验收入表（fixall 8059532437）；③验收判据补三处（#1598 超时可观测、CI 降级下钻条目级、#1414 按 high/#1415 拆分判据）；④#1452 复核通过维持序5 入账（fixall 8058917125）。队首 #1598→#1491 不变（线⑩建议互换，单线意见且两单均未部署、首页 0B 更像服务器侧，不 churn 冻结序，异议留痕）。REA/克隆仍不过价值门；P0 五簇不改序；tool-facts 无新到期。下一项：用户逐单验收 #1598 起，或服务器/runner 解锁；新增二十单认领核对。阻塞在：用户（验收+服务器+runner）。

- 2026-12-25 14:28 CST 轮次220：main 未前移（898b606c）、open PR 157→161（draft 21→24，新增 #1602/#1603/#1605 draft、#1604 非 draft）、open issue 18、runner 1/4（Linux 全 offline）、main CI 仍 pending 零 job。线上停滞恶化：首页 40s 超时仅 194,224B、health degraded TTFB 8.71s、sitemap 500、feed 503。增量=①六单复核证据入表（此前 #1595/#1600/#1414/#1416 复核未入方案，用户验收时无据可查）；②#1604 独立复核通过并入序 3b（sitemap 族）；③基线刷新同步 #1599 既有分支。不新开切片/PR。REA/克隆仍不过价值门（阶段0/1 未解锁，research 空）；P0 五簇不改序；tool-facts 无新到期（Vidu 12-28 条件式）。下一项：用户逐单验收 #1598 起（六单复核齐），或服务器/runner 解锁。阻塞在：用户（验收+服务器+runner）。

- 2026-12-25 13:28 CST 轮次219：main 未前移（898b606c）、open PR 157、open issue 18、关键链各单仍 blocked。变化两项：①runner 0/4→1/4（Windows online），CI 降级判据暂不触发但 Linux 仍全 offline、main CI 仍无终局；②首页体流停滞实测（TTFB 1.37s/总 32.97s/529,057B，首测 25s 截断），health 仍 degraded 7ba899c、sitemap 500、feed 503、robots 静态影子、无 gtag。增量=新证据入基线并同步 #1599 既有分支，关键链序不变（#1598→#1491→#1499），不新开切片/PR。REA/克隆仍不过价值门（阶段0/1 未解锁）；tool-facts 无新到期（Vidu 12-28 stale 条件式维持）。下一项：用户逐单验收 #1598 起，或服务器/runner 解锁。阻塞在：用户（验收+服务器+runner）。
- 2026-12-25 12:28 CST 轮次218：实测 main 未前移、open PR 157、线上无变化，但 runner 1/4→0/4 全 offline（main CI pending 零 job）。增量=线⑩反方抓到方案三漏洞并当轮修复同步 #1599 既有分支：①#1415 百度 API 推送 workflow 此前漏表（不合则填密钥也不上线），绑 #1414 末位入表标 high；②#1452（workflows）/#1557（迁移 manifest）补 high/相邻标注、#1414 标 CSP 安全敏感；③预写 CI 降级判据（合后 CI 2 小时未终局时以失败集⊆基线红集+behind0+独立复核放行下一单验收序）。另入账 #1598 独立复核通过、fixall 联合预检 15 单、#1601 MCP 红 flaky 定性。REA/克隆本轮仍不过价值门（research 空、无改变顺序的证据缺口）；P0 五簇不改序；tool-facts 无到期续核（Vidu 12-28 stale、条件式维持）。无新切片、无新 PR。下一项：用户逐单验收 #1598 起（队首三单复核证据齐），或服务器/runner 解锁。阻塞在：用户（验收+服务器+runner）。
- 2026-12-25 11:28 CST 轮次217：实测无变化（main 未前移、open PR 157、runner 1/4、线上 degraded/sitemap 500/feed 503）；本轮增量=把轮216 排序修订（#1598 起、#1557 降末、#1414 状态订正、促销续核条件式）同步进本文件并推 #1599 既有分支，消除文件与 #844 口径漂移，防旧文误触发提前续核。REA/克隆候选本轮不过价值门（无能改变顺序的证据缺口，research 目录空，target_not_allowed 已查清为 origin 范围校验）；P0 五簇不改序。无新切片、无新 PR。下一项：用户逐单验收 #1598 起（#1491/#1557 已有独立复核证据），或服务器解锁后阶段2 复测。阻塞在：用户（验收+服务器项）。
- 2026-12-25 10:28 CST 轮次216：关键链差异刷新+两处排序修订（#1557 降末、促销续核条件式、#1414 dirty→blocked 订正），决策回链 #844 评论 8053558404，文件同步当时受阻、轮217 补齐。

- 2026-12-25 09:28 CST 轮次215：关键链决胜/过期审计完成并修订阶段1 验收序（见上表）：#1491/#1499 已由 fixall 修复 dirty、#1491 与 #1525 二选一首选 #1491、#1499 增量真实未被 #1547 取代、#1557 非必需检查解锁项、#1414 不整单 rebase 改拆分降序、补关单判据；阶段4 证据出处核正、阶段5 续核硬期限与促销价定向续核入表。REA 本轮未用（线④：阶段0/1 阻塞下无能改变顺序的证据缺口；target_not_allowed 为 origin 范围校验、非反爬，下次按需用时省略 --allowed-origins 或填精确 origin 先验证一例）。无新切片、无新 PR（方案更新推 #1599 既有分支）。下一项：用户逐单验收 #1557 起（按新序），或服务器解锁后阶段2 复测；12-28 前促销价定向续核。阻塞在：用户（验收+服务器项）。
- 2026-12-25 08:28 CST 轮次214：方案首建（转向首轮）。阶段1 预检完成（上表）；无新功能切片（阶段0/1 阻塞，跳级开切片边际收益为零）。下一项：用户逐单验收 #1557 起，或服务器侧解锁后进阶段2 复测。阻塞在：用户（验收+服务器项）。
