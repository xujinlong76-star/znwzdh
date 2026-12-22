/**
 * 遥测事件字典与上报请求体契约（ADR-0010 阶段 A 样板：请求体单源）。
 *
 * 为什么住在 core：事件字典此前只定义在服务端路由闭包里（telemetry.ts 的
 * 局部常量，不导出），前端只能手写一份联合类型去对齐，两侧无任何机械校验——
 * 前端类型里有、服务端白名单没有的 kind 会被静默 400 丢弃，守卫测试只能靠
 * 正则刮服务端源码字符串（改名/注释掉一行都发现不了，注释里写个 kind 名还会假绿）。
 * 现在字典与请求体 schema 只在这里定义一次：服务端从这里 import 做校验，
 * OpenAPI 的 requestBody 从同一份 schema 生成（REST_SCHEMA_BINDINGS），
 * 守卫测试直接 import 契约跑 schema 断言。前端是 vendored 底座、生产镜像
 * 不含 packages/*，不能直接 import 本文件（vendored-no-workspace-pkg 门禁），
 * 故客户端在 apps/web-overlay/src/lib/telemetry-contract.ts 持一份逐字镜像，
 * 两侧相等由 home-diy-vault-telemetry-guard 的 parity 断言机械钉死。
 *
 * 语义与迁移前逐字一致：本文件只是把 telemetry.ts 路由内的定义搬了位置，
 * 不收紧、不放宽任何校验（ADR-0010 不做清单第 2 条）。
 */

import { z } from "zod";

/**
 * 事件 kind 白名单：防止脏 kind 污染画像聚合与统计 —— 这就是事件字典的
 * 唯一真相源，客户端的联合类型从它派生（TelemetryEventKind），逐字一致
 * 由类型系统保证，不再靠人肉对齐。
 * click 事件联动 visit_count（热度排序的原始信号）。
 *
 * vault_*（首页 DIY 云端金库面）：此前这条链路零埋点 —— 实测 events 791 行里
 * kind LIKE '%vault%'|'%diy%'|'%backup%'|'%conflict%'|'%p2p%' 命中 0 行、
 * user_vault_sync 0 行，所以「有没有人真的在用云端金库」「有多少人撞到 VAULT_CLEARED」
 * 都无从回答。分支不拆成多个 kind（同一行为在不同版本叫法不一致会让漏斗对不齐），
 * 而是 kind + outcome + code 三段：outcome 是有界枚举（成败本身），
 * code 是原因码（长度受限，禁止塞内容/密码/条数）。
 */
export const EVENT_KINDS = [
  "click", "favorite", "unfavorite", "impression", "dismiss",
  // 插件市场漏斗（浏览 → 安装点击 → 安装成功/卸载在服务端路由补记）
  "plugin_view", "plugin_install_click", "plugin_uninstall_click", "plugin_rollback_click", "plugin_share",
  // 云端金库漏斗：对表（分母）/ 推送 / 拉取解密 / 永久删除
  "vault_status", "vault_sync", "vault_pull", "vault_delete",
  // DIY 入口漏斗（U-155）：外观点击=分母、开启=分子、Ctrl+E=快捷键使用占比
  "diy_appearance_click", "diy_open_click", "diy_shortcut_e",
  // 登录后「本机偏好 → 云端」交接：只在交接被尝试时上报，
  // 云端已有行的正常运行不发消息（否则分母会被每次页面加载灌满）。
  "settings_handoff",
  /**
   * 点击投递的失败/修复面（低基数、只在「差点丢了」时发）：
   * click 成功送达本身就是事件，不需要再报一次；这个 kind 只记
   * 入队（failed/enqueued）、补送成功（success/drained）、按同意删除（deleted/consent_off）。
   * 有了它，「点击 → 落库」的分母才不再只能靠 visit_count 为 0 反推。
   */
  "click_delivery",
  /**
   * 首访成功导航率（北极星，PRD:14 / SPEC:19）：一个会话一条基线 + 成功后一条，
   * 用既有 outcome 的 'empty'（基线）/ 'success'（成功导航）区分；不新增布尔字段。
   */
  "first_visit_navigation",
  // 场景工作流漏斗（2026-12-16 战略落地）：启动=分母、步骤完成/出站/收藏=分子，
  // 有效工具发现次数 ETD = scene_outbound + scene_favorite（7 天按身份去重，见 sceneEventSummary）
  "scene_start", "scene_step_done", "scene_outbound", "scene_favorite",
  // 场景完成漏斗四步（2026-12-21）：进入 scene_start → 选工具 scene_tool_select
  //（点场景步内工具标题进详情）→ 看对比/平替 scene_compare_view（code=similar|graph，
  // 从场景页点平替/图谱入口）→ 完成发现 scene_outbound/scene_favorite（ETD 去重）。
  // 只带 sceneId/stepIndex/siteId/code，不带查询原文与个人内容；字典见
  // docs/strategy/scene-completion-funnel-20261221.md。
  "scene_tool_select", "scene_compare_view",
  // AI 找站漏斗（2026-12-16 战略轮次9）：ai_find_query=分母（outcome 记成败、
  // code 记 mode ai/local/none，不带查询原文）；分子复用 click + source=ai_find 归因，
  // 不另设出站 kind，避免与 visit_count 联动重复计数。
  "ai_find_query",
] as const;

/** outcome 词表（有界）：每条分支的成败，与各 kind 组合后仍能一笔画出漏斗 */
export const EVENT_OUTCOMES = [
  "success", "failed", "conflict", "empty", "deleted", "absent", "no_identity",
] as const;

export type TelemetryEventKind = (typeof EVENT_KINDS)[number];
export type TelemetryEventOutcome = (typeof EVENT_OUTCOMES)[number];

/**
 * 事件上报请求体（POST /api/events）。
 *
 * 公开写端点：字段一律有界。
 *
 * 此前 siteId/query/categoryId 没有长度上限——匿名调用方可以用 4MB 的 query 把
 * events 表与画像聚合撑爆（全局 bodyLimit 只拦字节，不拦「一条事件写多长」）。
 * 限流 120 次/分钟：正常前端一次交互最多几条事件，批量埋点走的是离线出箱而不是这里。
 */
export const TelemetryEventBody = z.object({
  kind: z.enum(EVENT_KINDS),
  siteId: z.string().max(128).optional(),
  query: z.string().max(512).optional(),
  categoryId: z.string().max(128).optional(),
  /** 插件事件归属（plugin_view / plugin_install_click / plugin_uninstall_click / plugin_share） */
  pluginSlug: z.string().max(80).optional(),
  channel: z.enum(["exact", "fts", "pinyin", "semantic", "personal"]).optional(),
  /** 结果名次（1 起）：点击归因需要位置，才能区分「第一命中」与「翻到第五个才点」 */
  position: z.number().int().min(1).max(200).optional(),
  dwellSeconds: z.number().min(0).max(3600).optional(),
  interactionType: z.enum(["click", "copy", "bounce"]).optional(),
  /**
   * 点击来源：搜索结果与 AI 回复里的引用是两种不同的行为。
   * 没有这个字段，「引用点击率」的分子与普通站点点击混在一起，永远算不出来。
   */
  source: z
    .enum(["search", "copilot_citation", "ai_find", "detail_main", "detail_alt_list", "detail_alt_answer"])
    .optional(),
  /** 业务分支结果（vault_* 必带；其余 kind 可选） */
  outcome: z.enum(EVENT_OUTCOMES).optional(),
  /** 原因码：conflict 的成因、HTTP 状态、失败类别。长度受限，不是内容字段 */
  code: z.string().max(32).optional(),
  /** 身份标识（登录 userId 或匿名 anonId），用于归属画像聚合 */
  userId: z.string().max(64).optional(),
  anonId: z.string().max(64).optional(),
  /**
   * 客户端幂等键：端侧「点击出箱」会在回到线上后重放同一条证据，
   * 没有这个键，重放就会给 `visit_count` 多加 1（该列本机实测 99.8% 为 0，
   * 是排序的次键，重复计数会被小分母放大成错误排名）。
   * 字符集与长度必须受限：它会被拼进 `meta LIKE ?` 的匹配模式。
   */
  eventId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  /** 首访会话级标识（sessionStorage，关标签即失效）；不能用设备级 anonId 代替 */
  sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  /** 场景工作流归属（scene_* 事件）：场景 id 与步骤序号（0 起），有界防脏维度 */
  sceneId: z.string().max(64).optional(),
  stepIndex: z.number().int().min(0).max(31).optional(),
  /** 客户端事件时刻（毫秒）：重放时保住真实点击时间，不被服务端 now() 抹平 */
  clientCreatedAt: z.number().int().positive().optional(),
});

export type TelemetryEventBodyInput = z.infer<typeof TelemetryEventBody>;

/** Web Vitals 指标名（POST /api/vitals） */
export const VITAL_NAMES = ["LCP", "INP", "CLS", "TTFB", "FCP"] as const;

export type TelemetryVitalName = (typeof VITAL_NAMES)[number];

/**
 * Web Vitals 上报请求体（POST /api/vitals）。
 * 同样是无鉴权公开写：限流 + 小体积上限，防止被当免费的 events 写入通道刷表。
 */
export const TelemetryVitalsBody = z.object({
  name: z.enum(VITAL_NAMES),
  value: z.number().finite().min(0).max(600_000),
  rating: z.enum(["good", "needs-improvement", "poor"]).optional(),
  path: z.string().max(200).optional(),
});

export type TelemetryVitalsBodyInput = z.infer<typeof TelemetryVitalsBody>;
