/**
 * NavHub 中枢 API 客户端子模块：AI 效能与 Token 遥测大盘 / 分模型单价簿。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import { getJson, sendJson } from './core'

/* ------------------------------------------------------------------ *
 * Phase 4: AI 效能与 Token 遥测大盘 (AI Observability)
 * ------------------------------------------------------------------ */

export interface HubAiScenarioStat {
  scenario: string
  name: string
  count: number
  tokens: number
  avgLatencyMs: number
  errorCalls?: number
  /** 场景成本（元）；窗口内该场景一条带单价的调用都没有时为 null，不是 0 */
  costRmb?: number | null
  pricedCalls?: number
}

/** 分模型读数：多模型/备用池下成本与失败率必须能拆开看 */
export interface HubAiModelStat {
  model: string
  count: number
  tokens: number
  errorCalls: number
  costRmb: number | null
  pricedCalls: number
}

/** 成本覆盖率：有多少调用带了调用时单价快照、覆盖多少 token */
export interface HubAiCostCoverage {
  totalCalls: number
  pricedCalls: number
  unpricedCalls: number
  totalTokens: number
  pricedTokens: number
}

/** 画布生成质量（首过率）：来自 canvas_generate 事件 */
export interface HubAiCanvasQuality {
  windowDays: number
  generations: number
  cleanGenerations: number
  fallbackGenerations: number
  droppedWidgets: number
  /** cleanGenerations / generations；无样本时为 null */
  firstPassRate: number | null
}

export interface HubAiHourlyTrendPoint {
  time: string
  calls: number
  tokens: number
  latencyMs: number | null
}

export interface HubAiInvocationLog {
  id: string
  timestamp: number
  scenario: string
  model: string
  source: string
  latencyMs: number
  tokens: number
  promptTokens?: number
  completionTokens?: number
  status: 'success' | 'error'
  error?: string
}

/** 额度档位的一根计量条：limit=0 表示该档未启用 */
export interface HubAiQuotaMeter {
  limit: number
  /** null = 这一档整体用量测不出来（单身份档是按人分别限的，合并总数无意义） */
  used: number | null
}

/** 24 小时滚动额度闸门的实时状态，来自主中枢配置与 llm_usage 明细 */
export interface HubAiQuotaSnapshot {
  windowHours: number
  identity: { calls: HubAiQuotaMeter; tokens: HubAiQuotaMeter }
  anonymous: { calls: HubAiQuotaMeter; tokens: HubAiQuotaMeter }
  system: { calls: HubAiQuotaMeter; tokens: HubAiQuotaMeter }
}

export interface HubAiDailyModelPoint {
  model: string
  calls: number
  tokens: number
  /** 该模型当日已知成本（元）；无价快照为 null，绝不折算成 0 */
  costRmb: number | null
}

/** 按本地自然日分桶：日堆叠柱 + 累计花费线的数据源（day 为 YYYY-MM-DD，升序） */
export interface HubAiDailyTrendPoint {
  day: string
  calls: number
  tokens: number
  errorCalls: number
  /** 当日已知成本合计；一条带价调用都没有时为 null */
  costRmb: number | null
  pricedCalls: number
  models: HubAiDailyModelPoint[]
}

export interface HubAiObservabilityResponse {
  hasData?: boolean
  window: string
  totalCalls: number
  successCalls: number
  errorCalls: number
  thinkingCalls?: number
  successRate: number | null
  avgLatencyMs: number | null
  p95LatencyMs: number | null
  totalTokens: number
  promptTokens: number
  completionTokens: number
  /**
   * 只有在管理端显式配了 `NAVHUB_LLM_COST_PER_1K_TOKENS` 时才有数值。
   * 以前这里无条件按一个凭空写的单价折算，面板上的 ¥ 数不可信也不可变。
   */
  estimatedCostRmb: number | null
  costUnitPriceRmb?: number | null
  /**
   * 成本口径：
   *   - snapshot：调用时按「分模型单价簿」快照折算的合计（首选）；
   *   - legacy：没有快照时用旧版单一价 × 全部 token 的近似估算；
   *   - none：两档都未配置，estimatedCostRmb 为 null。
   */
  costSource?: 'snapshot' | 'legacy' | 'none'
  costCoverage?: HubAiCostCoverage | null
  canvasQuality?: HubAiCanvasQuality | null
  /** 当前真正生效的模型名；没配到就回 null，由界面写「未采集到模型名」 */
  activeModel: string | null
  quota?: HubAiQuotaSnapshot | null
  byScenario: HubAiScenarioStat[]
  byModel?: HubAiModelStat[]
  hourlyTrend: HubAiHourlyTrendPoint[]
  /** 按本地自然日×模型分桶（日堆叠柱 + 累计花费线）；旧中枢不返回时为 undefined */
  dailyTrend?: HubAiDailyTrendPoint[]
  /** 明细样本被截断：日柱/分位数只反映最近一批样本，与窗口合计对不上 */
  truncated?: boolean
  recentLogs: HubAiInvocationLog[]
}

/**
 * 拉取管理端 AI 可观测数据：指定时间窗口内的 AI 调用观测。
 * @param window 时间窗口，默认 '24h'
 * @returns AI 可观测响应
 */
export async function fetchAdminAiObservability(window = '24h'): Promise<HubAiObservabilityResponse> {
  return getJson<HubAiObservabilityResponse>(`/api/admin/ai/observability?window=${encodeURIComponent(window)}`)
}

/* ------------------------------------------------------------------ *
 * 分模型单价簿（¥/1K tokens，输入/输出分开）
 * ------------------------------------------------------------------ */

export interface HubLlmModelPrice {
  model: string
  promptPer1kRmb: number
  completionPer1kRmb: number
  updatedAt: number
}

export interface HubAdminAiPricesResponse {
  prices: HubLlmModelPrice[]
  /** 旧版单一价：单价簿没命中的模型回落到它；null = 未配置 */
  legacyUnitPriceRmb: number | null
}

/**
 * 拉取管理端 AI 价格配置。
 * @returns 管理端 AI 价格响应
 */
export async function fetchAdminAiPrices(): Promise<HubAdminAiPricesResponse> {
  return getJson<HubAdminAiPricesResponse>('/api/admin/ai/prices')
}

/** 全量替换单价簿（PUT 语义：缺席的模型会被删除） */
export async function saveAdminAiPrices(
  items: Array<{ model: string; promptPer1kRmb: number; completionPer1kRmb: number }>,
): Promise<HubAdminAiPricesResponse> {
  return sendJson<HubAdminAiPricesResponse>('/api/admin/ai/prices', 'PUT', { items })
}
