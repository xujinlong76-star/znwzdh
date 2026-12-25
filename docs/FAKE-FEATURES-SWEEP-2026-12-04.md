# 假功能清零 U-3 排查登记（2026-12-04）

William 红线：功能必须真实，做不了真的就删。本登记覆盖深研 product-ux.md 的 G1/G2
两处未标注假功能，及全站同类占位/编造排查（mock 进生产、硬编码假内容、lorem、
写死分数/健康状态、冒充 AI 的规则逻辑、未标注的模拟数据）。

## 已修复（本分支）

| # | 问题 | 证据（旧代码） | 处置 |
|---|---|---|---|
| G1 | 视频课件编造：无章节打开即见 3 页假课件（假标题/时间戳/OCR 关键词），可导出讲义 | `video-slide-deck-viewer.tsx` 无章节分支写死 3 页 | 改为 `buildSlidesFromChapters`：无章节返回空列表，查看器显示诚实空态且无导出入口；关键词只来自章节真实 summary。`detectSlideTransitions` 同步去编造（缺省假标题/假 OCR 词/SVG 占位缩略图全删，无真实帧时 pHash/thumbnail 留空）；删除死代码 `generateSlideThumbnailSvg` |
| G2 | 卡拉OK假译文：无译文时显示「译: 原文」冒充译文行 | `video-bilingual-transcriber.ts` `item.translation \|\| '译: ' + item.text` | 无真实译文时 targetText 为空，组件不渲染译文行；播放页在双语模式无译文时明示「暂无译文字幕，仅显示原文」 |
| S1 | 采集入库写死 `healthStatus:'healthy'`（未探活冒充健康） | `video-autonomous-ai-harvester.ts:552` | 改为 `'unverified'`；巡检探活后才有真实健康状态。旧测试断言 'healthy' 已按新行为改写并注明原因 |
| S1b | webhook 入库写死 `healthStatus:'healthy'`（未探活冒充健康，S1 同型漏网，2026-12-25 补登） | `video-multi-source-connector.ts:223`（processWebhook）/`:314`（processAdminTestPayload） | 改为 `'unverified'`（巡检探活后才有真实健康状态，不写 lastVerifiedAt）；u3 守卫扩清单（harvester+connector 静态不含 healthy、unverified 计数钉 1/2）+ 双通道行为断言。同族残留未清：`video-multi-platform-harvester.ts:851` 通用兜底（甲单 A3）、`AddVideoItemForm.tsx:138` 新建默认（乙单 A4 待拍板）；已入库 webhook 假 healthy 存量不被本改洗白，等巡检回写/另单降级 |
| S2 | 关键词启发式冒充 AI 审核/大模型（控制台「AI 大模型深度审核」、日志「AI 审核通过」、Webhook 响应「已通过 AI 审核」、合成简介「由 AI 大模型深度提炼」） | harvester / console / dialog / webhook 多处文案 | 对外文案全部改「规则评分」；控制台副标题与日志改实述（趋势源发现 + 规则评分筛选）；合成简介改「示例大纲（模板生成，非视频原内容）」。内部字段名 aiQualityScore 为数据模式保留 |
| S3 | 合成章节/字幕（synthetic=true）在详情页与播放侧栏无标注，会被当成视频原内容 | `/videos/v/[id]` 章节/字幕区、侧栏章节/课件 tab | 三处加「示例大纲/示例文稿（模板生成，非视频原内容）」标注。合成元数据本身默认关闭（`video-metadata-policy.ts`），开启时才写入并打标 |
| S4 | 算法实验室 Mesh 面板宣称「WebRTC DataChannel 直连」，实际无 WebRTC 传输 | `algorithm-lab/mesh-panel.tsx` | 文案改实述：页内双节点模拟 + BroadcastChannel 同浏览器同步演示，非跨设备直连 |
| S5 | 两个无 UI 引用的假 P2P 模块（模拟 swarm 遥测 Math.random 延迟、BroadcastChannel 冒充 P2P Mesh 流） | `video-p2p-chunk-swarm.ts`、`p2p-stream-loader.ts`（仅测试引用） | 删除模块及其专属测试块（做不了真就删）；真实同浏览器同步走 `lib/p2p/airdrop-transfer`（已诚实标注） |
| S6 | API 信令端点注释宣称「去中心化 WebRTC 状态协商」 | `apps/api/src/routes/agents.ts` | 注释改实述（服务端内存中继）。端点本身为真实中继代码；未发现 Web 客户端调用，是否下线登记为后续候选（下线需同步网关策略表与账本） |
| S7 | 按时长均分的估算章节在课件/章节页标注不显眼，且免责声明文案被当关键词展示（本地实机验证发现） | `video-ai-summary.ts` 估算分支、侧栏两 tab | `VideoAISummary.estimatedChapters` 显式标记；章节/课件 tab 显示「估算大纲」标注；关键词提取跳过免责声明文案 |

## 排查后确认真实/已诚实标注（不改）

- 合成元数据开关：默认关闭，开启必打 `synthetic:true`（`video-metadata-policy.ts`）；AI 摘要已排除合成章节/字幕。
- 脑图：无真实章节时回空根且入口隐藏；弹幕：来自 videoConfig 与用户本地存储，无种子编造；字幕解析：无字幕如实为空（2026-11-10 审计已修）。
- 已标注的演示数据：生态图谱「示例数据（未接入站点库）」角标、GitHub 热力图「模拟数据」常驻标记、趋势小卡「演示数据」徽标——均为显式标注，符合红线。
- 算法实验室其余面板为模拟测试台，文案带「模拟」字样；Mesh 面板传输宣称已按 S4 修正。
- Math.random 全站用途为 ID/nonce/抖动，无随机生成展示指标（P2P swarm 的假遥测已随 S5 删除）。
- 深研报告所列死链（/api/site-config、app/middleware.ts、fetchFinancialData→/api/financial）在当前 main 已不存在（其他线已清）。
- 采集评分函数内部已诚实处理零数据（无互动数据按 0 计，不估算播放量）；本次只改对外文案与健康状态。

## 回归测试

- `apps/web-overlay/test/video-fake-features-u3.test.ts`：G1/G2/采集诚实化共 6 例。旧代码先红
  （`AssertionError: expected '译: Hello world' to be ''`），修复后绿。
- `video-auto-harvest-trial.test.ts` 两处 healthStatus 断言按新行为改写（注释注明原因，未删断言）。
- 删除的 P2P 模块测试块随模块一并移除（测试对象已不存在）。
