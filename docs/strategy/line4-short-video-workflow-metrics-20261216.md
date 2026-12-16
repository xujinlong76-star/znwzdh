# 战略落地线4：短视频创作工作流 6 步 + 场景漏斗埋点与 ETD（2026-12-16）

依据：战略落地审计（MVP 首选短视频 6 步、场景完成率埋点为零、ETD 北极星）。
交付 PR #758 `feat/strategy-line4-short-video-workflow-metrics`，已合入 main。

## 交付内容

- **6 步工作流**：`edit-video` id 不变（URL/收藏不失效），标题「剪视频」→「做短视频」，
  3 步→6 步：定选题与脚本 / 备素材与生成画面 / 剪辑成片 / 配音与字幕 / 封面与标题 /
  发布与运营；每步 purpose+衔接贴士，门控分类复用短剧口径
  （reg-ai-video-generation / reg-ai-audio-voice），其余步关键词召回、
  召回不到标相关推荐不编造；前端两处硬编码入口标题同步。
- **完成标记**：场景页每步「标记完成」勾选+进度条，进度存本机
  （不登录可用，服务端不收明细）。
- **埋点**：telemetry 契约新增 scene_start / scene_step_done / scene_outbound /
  scene_favorite + sceneId/stepIndex 有界字段（core 单源+客户端镜像 parity）；
  路由 meta 落库；前端 trackSceneEvent（遥测开关关时剥身份、会话 id 兜底去重，
  会话存储走统一 browser-storage 层）；出站经捕获包装、收藏达成才记。
- **看板最小版**：store `sceneEventSummary` 聚合启动/完成/出站/收藏、ETD
  （身份×场景×站点去重，无身份逐条计）、每启动完成步数/ETD、按场景 Top、步骤漏斗；
  接入 admin search-ai 接口与看板卡片（近 7 天，卡片已拆独立模块过行数棘轮）。
- **测试**：api 6 步断言；store ETD 去重/脏行/空库 null；事件词表扩容钉死；
  发布步查询去分发站泄漏（分发站只许出现在 make-drama 第六步）。

## CI / 合入核销

- 最终 head `c4a1ef2d`，CI run 49707133862：19 job success + 1 skipped
  （运行时线上检查非 PR 门禁），含门禁接线、SQLite 三分片、PostgreSQL 跨方言、
  前端 typecheck/lint/build、覆盖率、ISR 抽查、Playwright E2E 四分片、响应式、镜像冒烟。
- links-pr / CodeQL / DIY Layout E2E 均 success（必需检查三项全绿）。
- 合入：merge commit `ae7a1c69`（父：main `3dc8cb5c` + head `c4a1ef2d`），
  2026-12-16T04:24:22Z，分支已删除复核（404）。
- 过程真红与根治（未降阈值、未强合）：AdminDashboardClient 行数棘轮 +63→拆
  scene-funnel-card/use-trend-samples；文件索引插入错区修正；metrics testFiles
  跨生成物对齐 1672；事件词表测试扩容；edit-video 发布步查询改词去分发站泄漏；
  sessionStorage 直调改统一存储层；详情页测试 lucide 桩补 CheckCircle2/Circle。
- 本地新克隆触发执行风险检查，未在其中运行代码；验证以 CI 全量核销为准。

## 诚实边界

- 工具推荐仍是站内召回+首选标记，价格/地区/商用事实层属线2，未在本线编造。
- ETD 口径：outbound+favorite 去重；入工作流/领优惠两类尚无事件，后续补。
- 进度只存本机，换设备不互通；服务端只有匿名计数，无个人明细。
