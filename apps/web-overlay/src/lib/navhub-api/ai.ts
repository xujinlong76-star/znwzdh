/**
 * NavHub 中枢 API 客户端子模块：AI 模型配置 / 富化审核 / Copilot 问答 / AI 插件生成。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import { getIdentity } from '../identity'
import type { PluginKind, PluginManifest } from '../plugins/plugin-manifest'
import { anonHeaders, getJson, sendJson } from './core'
import type { HubSite } from './types'

/* ------------------------------ AI 模型配置 ------------------------------ */

export type HubJsonMode = 'auto' | 'response_format' | 'prompt'

/** 备用模型视图（密钥只回显掩码） */
export interface HubLlmFallbackView {
  id: string
  enabled: boolean
  name: string
  baseUrl: string
  model: string
  hasApiKey: boolean
  apiKeyMasked: string
  timeoutMs: number
  temperature: number
  maxTokens: number
  jsonMode: HubJsonMode
  allowPrivateNetwork: boolean
  thinking?: boolean
}

/** 系统级模型配置视图（密钥只回显掩码） */
export interface HubLlmConfigView {
  configured: boolean
  source: 'db' | 'env' | 'default'
  enabled: boolean
  name: string
  baseUrl: string
  model: string
  hasApiKey: boolean
  apiKeyMasked: string
  timeoutMs: number
  temperature: number
  maxTokens: number
  jsonMode: HubJsonMode
  allowPrivateNetwork: boolean
  thinking?: boolean
  /** 观测大盘折算花费的单价（¥/1K token）；0 = 未配置，大盘写「未配置单价」 */
  costPer1kTokensRmb?: number
  fallbacks: HubLlmFallbackView[]
  updatedAt: number | null
  updatedBy: string | null
  effective?: { source: 'system' | 'env' | 'default'; name: string; model: string; baseUrl: string }
}

/** 用户级模型配置视图 */
export interface HubUserLlmConfigView {
  configured: boolean
  enabled: boolean
  name: string
  baseUrl: string
  model: string
  hasApiKey: boolean
  apiKeyMasked: string
  timeoutMs: number
  temperature: number
  maxTokens: number
  jsonMode: HubJsonMode
  thinking?: boolean
  updatedAt: number | null
  system: { source: 'db' | 'env' | 'default'; name: string; model: string }
  effective?: { source: 'user' | 'system' | 'env' | 'default'; name: string; model: string; baseUrl: string }
}

export interface HubLlmFallbackInput {
  /** 沿用已存密钥时必传（与后端 fallbacks[].id 对应） */
  id?: string
  enabled?: boolean
  name?: string
  baseUrl: string
  model: string
  apiKey?: string
  timeoutMs?: number
  temperature?: number
  maxTokens?: number
  jsonMode?: HubJsonMode
  allowPrivateNetwork?: boolean
}

export interface HubLlmConfigInput {
  enabled?: boolean
  name?: string
  baseUrl: string
  model: string
  /** 省略 = 保持原密钥；空串 = 清除；非空 = 覆盖 */
  apiKey?: string
  timeoutMs?: number
  temperature?: number
  maxTokens?: number
  jsonMode?: HubJsonMode
  allowPrivateNetwork?: boolean
  /** 观测大盘折算花费的单价（¥/1K token）；填 0 = 清除，大盘回落到「未配置单价」 */
  costPer1kTokensRmb?: number
  /** 备用模型池（整表替换；最多 3 个） */
  fallbacks?: HubLlmFallbackInput[]
}

export interface HubLlmTestResult {
  ok: boolean
  latencyMs: number
  model: string
  replyPreview: string
  error?: string
  code?: string
  status?: number
}

export interface HubAdminLlmConfigResponse {
  config: HubLlmConfigView
  effective: { source: 'user' | 'system' | 'env' | 'default'; name?: string; model: string; hasApiKey: boolean }
}

/**
 * 拉取管理端 AI 配置。
 * @returns 管理端 AI 配置响应
 */
export async function fetchAdminLlmConfig(): Promise<HubAdminLlmConfigResponse> {
  return getJson('/api/admin/ai/config')
}

/* ------------------------- 富化结果字段级审核 ------------------------- */

/**
 * `/api/enrich` 的字段级来源（AI-4c）。
 *
 * 为什么不直接写 `Partial<EnrichmentResult>`：web 侧没有 @navhub/core 的运行时
 * 依赖，类型也不能从 apps/api 拉进来；这里只声明审核界面实际消费的子集。
 * 「字段名必须与中枢一致」由 test/enrich-review.test.ts 的契约守卫钉住
 * （读 apps/api/src/enrich-fields.ts 的 ENRICH_FIELD_KEYS 做比对）。
 */
export type EnrichFieldSource = 'llm' | 'scraped' | 'heuristic' | 'missing'

export interface HubEnrichField<T> {
  value: T
  source: EnrichFieldSource
  note?: string
}

export interface HubEnrichmentFields {
  title: HubEnrichField<string>
  description: HubEnrichField<string>
  tags: HubEnrichField<string[]>
  category: HubEnrichField<string | null>
  icon: HubEnrichField<string | null>
}

export interface HubEnrichPreview {
  url: string
  httpStatus: number | null
  title: string
  description: string
  tags: string[]
  keywords: string[]
  suggestedCategory: string
  suggestedFacets: unknown[]
  suggestedRelations: unknown[]
  // P3-10：顶层 iconUrl 已去掉——它与 fields.icon.value 恒等（中枢同源），
  // UI 只读 fields.icon 渲染图标；服务端仍返回该键，客户端忽略，不影响 API 侧 favicon 逻辑。
  imageUrl: string | null
  lang: string | null
  provenance: 'llm' | 'heuristic'
  fields: HubEnrichmentFields
  warnings: string[]
  /** 额度到顶时中枢只做抓取，不调模型 */
  aiSkipped?: 'quota'
}

/** 解析一个 URL：抓取 +（可用时）AI 归纳，回传逐字段来源。会真实抓取目标站。 */
export async function enrichSitePreview(url: string): Promise<HubEnrichPreview> {
  return sendJson('/api/enrich', 'POST', { url })
}

export interface ReviewedSiteDraft {
  url: string
  title: string
  categoryId: string
  description?: string
  tags?: string[]
  iconKey?: string
}

/** 按审核结果直接建站（不带 enrich:true —— 不再二次调用模型/抓取） */
export async function createSiteFromReview(draft: ReviewedSiteDraft): Promise<HubSite> {
  return sendJson('/api/sites', 'POST', draft)
}


/**
 * 保存管理端 AI 配置。
 * @param input AI 配置输入
 * @returns 保存后的配置视图
 */
export async function saveAdminLlmConfig(input: HubLlmConfigInput): Promise<{ config: HubLlmConfigView }> {
  return sendJson('/api/admin/ai/config', 'PUT', input)
}

/**
 * 重置管理端 AI 配置为默认值。
 * @returns 重置后的配置视图
 */
export async function resetAdminLlmConfig(): Promise<{ config: HubLlmConfigView }> {
  return sendJson('/api/admin/ai/config/reset', 'POST', {})
}

/**
 * 测试管理端 AI 配置：用给定配置跑一次连通性测试。
 * @param input 待测试的 AI 配置
 * @returns 测试结果
 */
export async function testAdminLlmConfig(input: HubLlmConfigInput): Promise<{ result: HubLlmTestResult }> {
  return sendJson('/api/admin/ai/config/test', 'POST', input)
}

// 生成匿名身份请求头
function identityHeaders(identity: string): Record<string, string> {
  return { 'X-Navhub-Anon-Id': identity }
}

/**
 * 拉取用户自己的 AI 配置。
 * @param identity 匿名身份
 * @returns 用户 AI 配置视图
 */
export async function fetchUserLlmConfig(identity: string): Promise<{ config: HubUserLlmConfigView }> {
  return getJson(
    '/api/user/ai/config',
    undefined,
    identityHeaders(identity),
  )
}

/**
 * 保存用户自己的 AI 配置。
 * @param identity 匿名身份
 * @param input AI 配置输入
 * @returns 保存后的配置视图
 */
export async function saveUserLlmConfig(
  identity: string,
  input: HubLlmConfigInput,
): Promise<{ config: HubUserLlmConfigView }> {
  return sendJson(
    '/api/user/ai/config',
    'PUT',
    input,
    undefined,
    identityHeaders(identity),
  )
}

/**
 * 删除用户自己的 AI 配置。
 * @param identity 匿名身份
 * @returns 删除后的配置视图
 */
export async function deleteUserLlmConfig(identity: string): Promise<{ config: HubUserLlmConfigView }> {
  return sendJson(
    '/api/user/ai/config',
    'DELETE',
    undefined,
    undefined,
    identityHeaders(identity),
  )
}

/**
 * 测试用户自己的 AI 配置：用给定配置跑一次连通性测试。
 * @param identity 匿名身份
 * @param input 待测试的 AI 配置
 * @returns 测试结果
 */
export async function testUserLlmConfig(
  identity: string,
  input: HubLlmConfigInput,
): Promise<{ result: HubLlmTestResult }> {
  return sendJson(
    '/api/user/ai/config/test',
    'POST',
    input,
    undefined,
    identityHeaders(identity),
  )
}

export interface HubAiChatMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface HubAiChatResult {
  reply: string
  reasoningContent?: string
  model: string
  source: 'user' | 'system' | 'env' | 'default'
  usage: { promptTokens: number; completionTokens: number; totalTokens: number }
  latencyMs: number
}

/** 个人试聊与 Copilot 问答：按解析链（个人 → 系统 → 环境，含备用池）调用模型 */
export async function chatWithUserLlm(
  identity: string,
  messages: HubAiChatMessage[],
  maxTokens?: number,
  context?: { activeTab?: string; categories?: string[] },
  thinking?: boolean,
): Promise<HubAiChatResult> {
  return sendJson(
    '/api/user/ai/chat',
    'POST',
    {
      messages,
      ...(maxTokens ? { maxTokens } : {}),
      ...(context ? { context } : {}),
      ...(thinking !== undefined ? { thinking } : {}),
    },
    undefined,
    identityHeaders(identity),
  )
}

export interface HubAiCanvasGenerateResult {
  success: boolean
  layout: {
    version: number
    updatedAt: number
    title: string
    description?: string
    rationale?: string
    widgets: Array<{
      id: string
      type: string
      customTitle?: string
      colSpan: number
      rowSpan: number
      config: Record<string, unknown>
      createdAt: number
    }>
  }
  model: string
  latencyMs: number
  /**
   * 模型规划了但本部署没有对应卡片的模块类型（已丢弃、不会出现在 layout.widgets 里）。
   * 后端只返回这个字段时前端必须说出来：否则用户只会觉得「AI 少给我排了几张卡」。
   */
  droppedTypes?: string[]
  /**
   * true = 模型这次没给出任何合法模块，layout 是系统保底布局。
   * 前端必须据此标注「未按原规划生成」，不能把它当成模型规划的结果展示。
   */
  fallbackUsed?: boolean
  /** 逐条改动台账（跨度夹紧 / 配置回退 / 非法字段丢弃）；后端最多随响应给 20 条 */
  canvasIssues?: Array<{
    index: number
    type: string
    field: string
    key: string
    message: string
    action: string
  }>
  /** 台账总条数（可能大于 canvasIssues 的长度） */
  canvasIssueTotal?: number
}

/** 一句话自然语言规划并生成模块化工作台画布 */
export async function generateAiCanvas(
  identity: string,
  prompt: string,
  categories?: string[],
): Promise<HubAiCanvasGenerateResult> {
  return sendJson(
    '/api/user/ai/canvas/generate',
    'POST',
    { prompt, ...(categories ? { categories } : {}) },
    undefined,
    identityHeaders(identity),
  )
}


export interface CopilotChatResponse {
  ok: boolean
  reply: string
  reasoningContent?: string
  /**
   * 真实模型名，或哨兵 `local-heuristic-match`（本次由站内关键词匹配兜底，
   * 没有模型参与）。UI 显示来源时必须用它，不能再配一句「AI 已回答」。
   */
  model: string
  suggestions: string[]
  error?: string
  /**
   * 降级原因：quota=今日额度用尽 / unconfigured=未配置模型 / error=模型调用失败。
   * 有值时 `model` 必为 local-heuristic-match。
   */
  degraded?: 'quota' | 'unconfigured' | 'error'
  /** degraded=quota 时的额度明细（恢复时间来自后端窗口，不是前端猜） */
  quota?: {
    scope: 'identity' | 'anonymous' | 'system'
    metric: 'calls' | 'tokens'
    limit: number
    used: number
    retryAfterSeconds: number
  } | null
}

/**
 * 上游网关的「取消」哨兵（兜底用）。
 *
 * 后端 `packages/ai` 已在模型边界把这类整段输出判成 cancelled；这里再挡一次，
 * 是为了兼容旧版中枢 / 第三方网关：它们可能直接回 200 + content="用户已取消"。
 * 只认整段相等，避免把「解释用户已取消是什么意思」的长回答误判。
 */
const CANCEL_NOTICE_RE =
  /^(用户已取消|用户取消|请求已取消|本次请求已取消|user cancelled|user canceled|cancelled by user|canceled by user|request cancelled|request canceled|operation cancelled|operation canceled)[。.!！?？]?$/i

// 判断回复是否为上游取消通知（用于把取消转成可重试的失败提示）
function isUpstreamCancelNotice(text: string): boolean {
  return CANCEL_NOTICE_RE.test(text.trim())
}

/**
 * 发 Copilot 对话：支持历史上下文、思考开关与中途取消；上游取消的回复转成可重试的失败提示。
 * @param message 用户消息
 * @param history 对话历史
 * @param options 思考开关与取消信号
 * @returns Copilot 回复
 */
export async function sendCopilotChat(
  message: string,
  history?: Array<{ role: string; content: string }>,
  options?: { thinking?: boolean; signal?: AbortSignal },
): Promise<CopilotChatResponse> {
  // signal 是给「用户中途停止」用的：sendJson 早已支持（:254），此前这里没透传，
  // 抽屉只能干等到底。中枢侧是否随之断开见 copilot 取消链路（run82 只做到前端）。
  const res = await sendJson<CopilotChatResponse>(
    '/api/copilot/chat',
    'POST',
    {
      message,
      history,
      ...(options?.thinking !== undefined ? { thinking: options.thinking } : {}),
    },
    options?.signal,
  )
  // 不把「用户已取消」渲染成模型的回答：转成可重试的失败提示。
  if (res.ok && typeof res.reply === 'string' && isUpstreamCancelNotice(res.reply)) {
    return {
      ...res,
      ok: false,
      reply: '',
      error: '上游模型中断了本次回答（不是你的操作），可直接重试。',
    }
  }
  return res
}

export interface AiPluginGenerateParams {
  prompt: string
  kind?: PluginKind | 'auto'
  thinking?: boolean
  existingManifest?: any
  changelogNote?: string
}

export interface AiPluginGenerateResponse {
  success: boolean
  manifest?: PluginManifest
  summary?: any
  rationale?: string
  reasoningContent?: string
  model?: string
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
  latencyMs?: number
  error?: string
  errors?: string[]
}

/**
 * AI 生成插件：按提示词与类型生成插件清单，可带已有清单与变更说明。
 * @param params 生成参数
 * @returns 生成结果
 */
export async function generateAiPlugin(
  params: AiPluginGenerateParams,
  signal?: AbortSignal,
): Promise<AiPluginGenerateResponse> {
  const effectiveIdentity = typeof window !== 'undefined' ? getIdentity() : undefined
  const res = await sendJson<AiPluginGenerateResponse & { ok?: boolean }>(
    `/api/user/ai/plugin/generate`,
    'POST',
    params,
    signal,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
  return {
    ...res,
    success: Boolean(res.success ?? res.ok),
  }
}
