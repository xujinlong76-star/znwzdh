# 指标基线（产品 / 数据 / SEO / 商业）

> 基线：main `99f86ad4`，2026-12-17 18:05–18:15 CST 实测。线上为旧部署 `b3c421dc`，线上值单独标注。
> 原则：可测值给实测数+来源；不可测明确标缺口（缺埋点/缺数据源/未部署），不估算冒充。核心指标：有效工具发现次数 ETD。

## 1. 产品指标

| 指标 | 口径 | 来源 | 当前值 | 状态 |
|---|---|---|---|---|
| ETD 有效工具发现次数 | scene_outbound + scene_favorite，7 天按身份去重（sceneEventSummary） | telemetry 事件（core 契约单源+客户端镜像 parity 守卫） | **不可测**：埋点已合入 main（#758，2026-12-16）但未部署，线上无数据 | 缺部署 |
| 场景启动/完成步数/完成率 | scene_start 为分母，scene_step_done 漏斗 | 同上，admin 看板近 7 天卡片 | 不可测（同上）；完成标记只存本机 | 缺部署 |
| ai-find 漏斗 | 任务意图搜索启动→结果→出站 | 轮次9 补埋点（main） | 不可测（未部署；此前零埋点） | 缺部署 |
| 平替直答归因 | click source ∈ detail_main/detail_alt_list/detail_alt_answer，跨页 sessionStorage 归因 | 轮次20 最小归因（main） | 不可测（未部署；合格 PV 分母口径未核实） | 缺部署 |
| 首访成功导航率 | first_visit_navigation 一会话基线+成功条 | telemetry 契约 | 代码在 main；线上读数未取（需 admin/DB 访问，本线只读未取） | 待取数 |
| 点击/收藏/曝光 | click/favorite/impression/dismiss + channel（exact/fts/pinyin/semantic/personal） | telemetry | 同上待取数 | 待取数 |
| 插件漏斗 | plugin_view→install_click→服务端补记安装/卸载/回滚 | telemetry | 同上；插件评价 reviewCount 全 0 冷启动（台账轮次25） | 待取数 |
| PV/UV/回访/留存 | — | 无站内分析检出（GA 未验证） | **不可测** | 缺数据源 |
| 订阅量（newsletter） | 订阅表 | #757 已合入，未发信基建 | 不可测/未启动 | 缺发信基建（SMTP 用户项） |

事件词表全量（main 实测）：click/favorite/unfavorite/impression/dismiss、plugin_*（5）、vault_*（4）、diy_*（3）、settings_handoff、click_delivery、first_visit_navigation、scene_*（4）；outcome 7 值；vitals 契约在。**缺口事件**：入工作流/领优惠两类 ETD 扩展无事件（线4 文档明示）；搜索无结果率、详情页合格 PV 分母未定义。

## 2. 数据指标

| 指标 | 口径 | 当前实测值 | 来源/日期 |
|---|---|---|---|
| 站点存量（线上） | 在架活跃 / 目录可导航双口径 | **6780 / 6801** | 线上首页 meta，2026-12-17 |
| sitemap URL 数（线上） | loc 计数 | **7653** | curl sitemap.xml，2026-12-17 |
| 场景包数 | /scenes 列表链接去重 | **24**（edit-video 为 6 步短视频包） | 线上实测，2026-12-17 |
| tool-facts 记录数 | CURATED_TOOL_FACTS 条目 | **27 条** | main 代码实测 |
| tool-facts 字段覆盖 | 7 字段×27=189 格，verified 格 | **128/189 verified**（grep 实测；台账轮次26 记 126，差 2 为后续升格），pending 1 格，其余 unknown | main 代码实测 |
| cnAvailability=direct | verified 且值 direct | **7 条**（可灵/即梦/必剪/文心/智谱/万相/剪映国内版） | main 代码实测 |
| tool-facts 新鲜度 | TTL：价格/额度/地区/商用 30 天，中文/水印 90 天，促销价 7 天 | 全部 verifiedAt 在 2026-12-16/17，当前 stale=0（推算）；保鲜摘要函数已建、消费未验证 | main 代码+台账轮次15 |
| 核验覆盖率 | 27 / 站点存量 | 约 **0.4%**（27/6780）——事实层深度与覆盖的根本张力 | 推算，口径明示 |
| 代码规模 | metrics.json 生成值 | REST 路由 426、页面 105、表 96、MCP 工具 42、测试文件 1678、E2E spec 58 | main docs/metrics.json 2026-12-17 |
| 探活健康 | health 巡检 dead 档/连续失败≥2 | 线上 /api/health ok；采集新鲜度失败（CRON_SECRET 不一致，#752） | 线上实测+台账 |
| popularity 数据新鲜度 | 五源合成档位数据日期 | 停在 2026-12-03 手动版（台账轮次14），60 天 stale 规则已上屏 | 台账 |

不可测：站点级核验覆盖分母的「头部工具」清单未定版；数据错误率无抽检基线（纠错通道量未取）；采集管线成功率（CRON_SECRET 修复前无读数）。

## 3. SEO 指标

| 指标 | 当前值 | 状态 |
|---|---|---|
| 收录量（Google/百度） | 不可测 | 缺 GSC/百度站长（用户项） |
| 品牌词占位 | 2026-12-17 SERP 快照零占位、site: 无结果（单工具时点快照） | 待站长数据核实 |
| P0 词簇排名/点击 | 不可测 | 缺数据源+未部署 |
| sitemap 提交状态 | 线上 sitemap 200/7653 条；提交回执无 | IndexNow 配置未验证 |
| 技术健康 | robots/sitemap/canonical/LD 齐（main）；www 双 200 无 301；首页 812KB、TTFB 约1.9s（单次 curl 线上） | 部署后复测建基线 |
| GEO 被引 | 不可测（探针未启动）；竞品侧 AI 引荐普遍 <1%（台账多轮估算） | 缺探针（待部署） |
| 外链/域名权重 | 不可测 | 无 Ahrefs 等数据源 |

## 4. 商业指标

| 指标 | 当前值 | 状态 |
|---|---|---|
| 收入 | **0**（无变现面：不卖收录/排名，付费隔离已公开声明） | 定位选择，非缺口 |
| 付费转化/ARPU | 不适用 | 无付费产品 |
| 厂商认领/featured 询价 | 无通道（认领延后观察，触发条件见台账轮次17/26） | 待触发 |
| 成本侧 | 服务器/runner/域名为用户基础设施；CI 用 hosted+自托管 | 金额不在本线盘点范围 |
| 实验读数（羊毛最小实验等） | 未启动读数 | 前置门槛：部署+CRON_SECRET 对齐+CI 恢复（台账） |

## 5. 工程指标（附）

| 指标 | 实测值 | 来源 |
|---|---|---|
| 打开 PR / issue | 33 / 3（#752/#720/#202，台账） | API 2026-12-17 |
| CI success 时长 | 中位 22.4min、p90 37.0min（最近 50 已完成 run 中 success 12） | API 2026-12-17 |
| main push CI | pending（3 台 Linux runner offline） | API 实测 |
| CodeQL 开放 / Dependabot | 9（high5/medium4）/ 0 | API 实测 |
| 覆盖率 floor | 全局 lines 86.6（基线 2026-12-03，未全量重生成） | coverage-thresholds.json |
| flake 台账 | 22 条 open，2026-12-24 TTL 到期 | ci-red-ledger.json（2026-12-10） |
| 线上版本差 | 线上 b3c421dc vs main 99f86ad4 | /api/health 实测 |

## 6. 可测/不可测分布与解锁顺序

- **现在可测**（代码/线上只读）：数据存量、tool-facts 覆盖与新鲜度、场景包、工程指标、技术 SEO 健康。
- **部署后可测**：ETD、场景漏斗、ai-find 漏斗、平替归因、首访导航率、实验读数——埋点已在 main，全部卡在重部署一件事。
- **用户项解锁**：GSC/百度站长（SEO 全量读数）、runner 恢复（main CI 背书）、CRON_SECRET 对齐（采集/探活读数）、SMTP（订阅读数）、www 301（权重归一）。
- **结构性缺口**：PV/UV 分母（无站内分析）、竞品流量/关键词量级（无付费数据源）、GEO 被引（探针待启动）、数据错误率抽检基线未建。

## 7. 剩余队列

1. 部署后首周：ETD/漏斗/归因读数回填，合格 PV 分母口径定版。
2. admin 看板存量事件取数（首访/点击/插件漏斗历史量）。
3. tool-facts 头部工具分母清单定版，覆盖率改按头部口径报。
4. 数据错误率抽检基线（纠错量+采纳率，轮次13 实验读数）。
5. vitals 真实用户基线（部署后）。
