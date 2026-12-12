/**
 * NavHub 中枢 API 客户端子模块：治理 / 漏斗 / 短链 / DIY 遥测。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import type { DegradedHandler } from '../degrade'
import { getIdentity } from '../identity'
import { anonHeaders, degrade, getJson, hubUrl, sendJson } from './core'
import type { HubPluginItem, HubPluginReviewItem } from './plugins'

/* ------------------------------ 治理 / 漏斗 / 短链 ------------------------------ */

export interface HubPluginFunnelDay {
  date: string
  views: number
  installClicks: number
  installs: number
  uninstalls: number
  reports: number
}

export interface HubPluginFunnel {
  days: number
  totals: { views: number; installClicks: number; installs: number; uninstalls: number; reports: number }
  conversion: { viewToClick: number; clickToInstall: number; viewToInstall: number }
  series: HubPluginFunnelDay[]
  topInstalled: Array<{ slug: string; name: string; installCount: number }>
}

/**
 * 拉取插件转化漏斗：指定天数内的管理端漏斗数据；失败返回 null。
 * @param days 天数，默认 30
 * @param onDegraded 降级回调
 * @returns 漏斗数据或 null
 */
export async function fetchPluginFunnel(
  days = 30,
  onDegraded?: DegradedHandler,
): Promise<HubPluginFunnel | null> {
  return degrade<HubPluginFunnel | null>(
    null,
    () => getJson(`/api/admin/plugins/funnel?days=${days}`),
    onDegraded,
  )
}

export interface HubPluginGovernanceAlert {
  kind: 'pending_sla' | 'reported' | 'review_reported'
  slug: string
  name: string
  status: string
  detail: string
  value: number
  createdAt: number
}

/**
 * 拉取插件治理告警：管理端治理告警列表与生成时间；失败返回空告警。
 * @param onDegraded 降级回调
 * @returns 治理告警与生成时间
 */
export async function fetchPluginGovernance(
  onDegraded?: DegradedHandler,
): Promise<{ alerts: HubPluginGovernanceAlert[]; generatedAt: number }> {
  return degrade(
    { alerts: [] as HubPluginGovernanceAlert[], generatedAt: 0 },
    () => getJson('/api/admin/plugins/governance'),
    onDegraded,
  )
}

export interface HubAdminPluginReview extends HubPluginReviewItem {
  pluginSlug: string
  pluginName: string
  pluginKind: string
}

/**
 * 拉取管理端插件评价：按可见/隐藏状态筛选并分页；失败返回空列表。
 * @param params 状态与分页参数
 * @param onDegraded 降级回调
 * @returns 评价列表响应
 */
export async function fetchAdminPluginReviews(
  params: { status?: 'visible' | 'hidden'; limit?: number; offset?: number } = {},
  onDegraded?: DegradedHandler,
): Promise<{ items: HubAdminPluginReview[]; total: number; limit: number; offset: number }> {
  const sp = new URLSearchParams()
  if (params.status) sp.set('status', params.status)
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  return degrade(
    { items: [] as HubAdminPluginReview[], total: 0, limit: params.limit ?? 30, offset: params.offset ?? 0 },
    () => getJson(`/api/admin/plugin-reviews${qs}`),
    onDegraded,
  )
}

/**
 * 审核一条插件评价：隐藏或恢复，可附备注。
 * @param reviewId 评价 id
 * @param action 隐藏或恢复
 * @param note 备注
 * @returns 审核结果
 */
export async function moderatePluginReview(
  reviewId: string,
  action: 'hide' | 'restore',
  note?: string,
): Promise<{ ok: boolean; review: HubPluginReviewItem }> {
  return sendJson(`/api/admin/plugin-reviews/${encodeURIComponent(reviewId)}`, 'PATCH', { action, note })
}

/**
 * 设置插件是否精选及精选排序。
 * @param slug 插件标识
 * @param featured 是否精选
 * @param rank 精选排序，默认 0
 * @returns 设置结果
 */
export async function setPluginFeatured(
  slug: string,
  featured: boolean,
  rank = 0,
): Promise<{ ok: boolean; plugin: HubPluginItem }> {
  return sendJson(`/api/plugins/${encodeURIComponent(slug)}/featured`, 'PATCH', { featured, rank })
}

/** 创建分享短链（只允许 /marketplace/ 目标） */
export async function createPluginShortLink(
  slug: string,
  options: { install?: boolean } = {},
): Promise<{ success: boolean; code: string; path: string; target: string }> {
  return sendJson('/api/shortlinks', 'POST', { slug, install: options.install === true })
}

/**
 * 按目标路径创建分享短链（`POST /api/shortlinks` 的 `{ target }` 形态）。
 *
 * 与 createPluginShortLink 的唯一区别是目标由调用方直接给：DIY 分享要缩的
 * 是首页 `#diy=` 链接（`<pathname>#diy=<base64>`），没有插件 slug 可传。
 * 目标口径仍由中枢把关（路由 + 入库两层 `isInternalShortLinkTarget`）：
 * 今天只认 `/marketplace/` 内、≤500 字符的目标，首页 `#diy=` 目标会被 400
 * 拒掉——调用方（home-diy-io 的 requestDiyShareShortLink）必须把 400 翻成
 * `unsupported-target` 并回退到完整链接，绝不能替用户编一个短链出来。
 * 中枢放开首页目标的那天，这里的调用不用改，短链自动生效。
 */
export async function createShortLinkForTarget(
  target: string,
): Promise<{ success: boolean; code: string; path: string; target: string }> {
  return sendJson('/api/shortlinks', 'POST', { target })
}

/** 插件漏斗埋点：浏览 / 安装点击 / 卸载点击 / 分享（fire-and-forget，不阻塞 UI） */
export function trackPluginEvent(
  kind: 'plugin_view' | 'plugin_install_click' | 'plugin_uninstall_click' | 'plugin_rollback_click' | 'plugin_share',
  slug: string,
  identity?: string,
): void {
  if (typeof window === 'undefined') return
  const body = JSON.stringify({ kind, pluginSlug: slug, anonId: identity || getIdentity() })
  // 必须走同源代理前缀 /api/hub/*；裸 /api/events 在 Next 应用里没有对应路由
  const url = hubUrl('/api/events')
  try {
    if (navigator.sendBeacon) {
      // 返回 false 表示载荷被浏览器丢弃（配额/大小），不能当成功；落到下面的 fetch 兜底。
      if (navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }))) return
    }
  } catch {
    // 落到 fetch 兜底
  }
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: true,
  }).catch(() => {
    // 埋点数据上报失败静默忽略，绝不阻塞或影响主流程体验
    return undefined
  })
}

/**
 * 云端金库漏斗（首页 DIY）埋点的事件字典。
 *
 * 数组是唯一的声明处，类型从它派生 —— 这样守卫测试既能在运行期跟服务端白名单逐字对，
 * 也不会有「类型加了一个值、数组忘了加」这种两边各自漂移的空间。
 *
 * kind / outcome 必须与 telemetry.ts 的 EVENT_KINDS / EVENT_OUTCOMES 逐字一致：
 * 那里是白名单（不在名单里的 kind 直接 400），分支不拆成多个 kind，
 * 同一行为的不同结局用 outcome + code 表达，漏斗才连得上。
 *
 * code 有界且不含任何内容信息 —— 金库是端侧零知识加密，
 * 任何「顺手带上的字段」都会把隐私承诺变成口头承诺；服务端只限长度（max 32），
 * 这里的联合类型才是编译期那道闸。
 */
export const VAULT_TELEMETRY_KINDS = ['vault_status', 'vault_sync', 'vault_pull', 'vault_delete'] as const

export const VAULT_TELEMETRY_OUTCOMES = [
  'success',
  'failed',
  'conflict',
  'empty',
  'deleted',
  'absent',
  'no_identity',
] as const

export const VAULT_RESULT_CODES = [
  'has_vault',
  'no_vault',
  'check_failed',
  'vault_cleared',
  'version_conflict',
  'hub_error',
  'encrypt_failed',
  'decrypt_failed',
  'passphrase_rejected',
  'invalid_cipher_package',
  'validation_failed',
  'invalid_json',
  'no_identity',
  'version_unknown',
] as const

export type VaultTelemetryKind = (typeof VAULT_TELEMETRY_KINDS)[number]
export type VaultTelemetryOutcome = (typeof VAULT_TELEMETRY_OUTCOMES)[number]
export type VaultResultCode = (typeof VAULT_RESULT_CODES)[number]

/** 运行期词表视图，供守卫测试逐项与服务端白名单比对 */
export const vaultTelemetryVocabulary = {
  kinds: VAULT_TELEMETRY_KINDS,
  outcomes: VAULT_TELEMETRY_OUTCOMES,
  codes: VAULT_RESULT_CODES,
}

// 上报金库遥测事件：服务端渲染时无操作，埋点失败静默不影响金库操作本身
export function trackVaultEvent(
  kind: VaultTelemetryKind,
  outcome: VaultTelemetryOutcome,
  code?: VaultResultCode,
): void {
  if (typeof window === 'undefined') return
  const identity = getIdentity()
  const body = JSON.stringify({ kind, outcome, ...(code ? { code } : {}), anonId: identity })
  try {
    // 身份优先走 header（shared.ts 的 identityOf 是 Header 优先、body 回退）；
    // 金库动作不是页面卸载，用 fetch(keepalive) 比 sendBeacon 更能带上 header。
    void fetch(hubUrl('/api/events'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...anonHeaders(identity) },
      body,
      keepalive: true,
    }).catch(() => {
      // 埋点失败绝不冒泡：金库操作本身已经成功/失败，这一层不改变任何事实
    })
  } catch {
    // 构造请求即失败（极端环境）：静默，与 reportClick / trackPluginEvent 同口径
  }
}

/**
 * DIY 入口漏斗埋点已抽到独立模块（首屏瘦身）：保留 re-export，
 * 既有从 '@/lib/navhub-api' import 的调用方与测试一行不改即可继续工作。
 */
/**
 * 首访导航埋点（SPEC-FIRST-VISIT-WIRING-2026-12-09 · AC-V2/V3/V5/V8）。
 *
 * 北极星「首访成功导航率」的两个事件共用 kind=first_visit_navigation，靠 outcome 区分：
 *   - empty  ：任意落地页首个客户端渲染发一次（会话存在的证据，不是失败终态）；
 *   - success：首次「打开站点详情 ∨ 有结果搜索」发一次（分子）。
 *
 * kind / outcome 必须是服务端 EVENT_KINDS / EVENT_OUTCOMES 的子集（不扩服务端枚举），
 * 守卫测试逐值比对（照 vault 词表同款）。
 *
 * 两事件 eventId 必须互异（-base / -success），见 visit-session.ts 的 AC-V4 说明。
 */
export const FIRST_VISIT_TELEMETRY_KINDS = ['first_visit_navigation'] as const

export const FIRST_VISIT_TELEMETRY_OUTCOMES = ['empty', 'success'] as const

export type FirstVisitTelemetryKind = (typeof FIRST_VISIT_TELEMETRY_KINDS)[number]
export type FirstVisitTelemetryOutcome = (typeof FIRST_VISIT_TELEMETRY_OUTCOMES)[number]

/** 运行期词表视图，供守卫测试逐项与服务端白名单比对 */
export const firstVisitTelemetryVocabulary = {
  kinds: FIRST_VISIT_TELEMETRY_KINDS,
  outcomes: FIRST_VISIT_TELEMETRY_OUTCOMES,
}

/**
 * 上报首访导航事件。
 *
 * 静默约定（AC-V8）：SSR 无操作；网络/非 2xx/构造异常一律吞掉，
 * 绝不阻断或改变页面导航行为；不触发 recordFeedback（kind 不在 click/favorite/dismiss 集），
 * 不污染 LinUCB。
 *
 * @param sessionId 会话身份（visit-session.ts 的 getVisitSessionId，null 时调用方应跳过）
 * @param outcome empty=基线，success=首次成功导航
 * @param eventId 本事件独立确定性键（fv-<sessionId>-base / -success）
 * @param extras 可选附带字段（success 可带 query）
 */
export function trackFirstVisitEvent(
  sessionId: string,
  outcome: FirstVisitTelemetryOutcome,
  eventId: string,
  extras?: { query?: string },
): void {
  if (typeof window === 'undefined') return
  try {
    const identity = getIdentity()
    const payload = {
      kind: FIRST_VISIT_TELEMETRY_KINDS[0],
      outcome,
      eventId,
      sessionId,
      ...(extras?.query ? { query: extras.query } : {}),
    }
    void fetch(hubUrl('/api/events'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...anonHeaders(identity) },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => {
      // 埋点失败绝不冒泡：导航本身已经发生，这一层不改变任何事实
    })
  } catch {
    // 构造请求即失败（极端环境）：静默，与 trackVaultEvent 同口径
  }
}


export { DIY_TELEMETRY_KINDS, diyTelemetryVocabulary, trackDiyEvent } from '../diy-telemetry'
export type { DiyTelemetryKind } from '../diy-telemetry'

/**
 * 「本机偏好 → 云端」交接的埋点字典（run45）。
 *
 * 只有被尝试过的交接才上报：云端已经有行是正常运行时，每次都发会把漏斗
 * 分母灌成噪声、也违反自己的遥测最小化承诺。
 * kind / outcome 同样必须与 telemetry.ts 的白名单逐字一致（不在名单里的 kind 直接 400）。
 */
export const SETTINGS_HANDOFF_TELEMETRY_KINDS = ['settings_handoff'] as const

export const SETTINGS_HANDOFF_TELEMETRY_OUTCOMES = ['success', 'failed'] as const

/** 失败成因：断网（请求没发出去）与中枢非 2xx 是两种纠正动作，不能同形 */
export const SETTINGS_HANDOFF_CODES = ['network_unavailable', 'hub_error'] as const

export type SettingsHandoffTelemetryKind = (typeof SETTINGS_HANDOFF_TELEMETRY_KINDS)[number]
export type SettingsHandoffTelemetryOutcome = (typeof SETTINGS_HANDOFF_TELEMETRY_OUTCOMES)[number]
export type SettingsHandoffCode = (typeof SETTINGS_HANDOFF_CODES)[number]

/** 运行期词表视图，供守卫测试与服务端白名单逐项比对 */
export const settingsHandoffTelemetryVocabulary = {
  kinds: SETTINGS_HANDOFF_TELEMETRY_KINDS,
  outcomes: SETTINGS_HANDOFF_TELEMETRY_OUTCOMES,
  codes: SETTINGS_HANDOFF_CODES,
}

// 上报设置交接遥测事件：服务端渲染时无操作，埋点失败静默不影响交接本身
export function trackSettingsHandoffEvent(
  outcome: SettingsHandoffTelemetryOutcome,
  code?: SettingsHandoffCode,
): void {
  if (typeof window === 'undefined') return
  const identity = getIdentity()
  const body = JSON.stringify({
    kind: 'settings_handoff' as SettingsHandoffTelemetryKind,
    outcome,
    ...(code ? { code } : {}),
    anonId: identity,
  })
  try {
    void fetch(hubUrl('/api/events'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...anonHeaders(identity) },
      body,
      keepalive: true,
    }).catch(() => {
      // 埋点失败不改变交接事实（同 trackVaultEvent 口径）
    })
  } catch {
    // 静默
  }
}

/** 任意清单比对接口 */
export async function diffPluginManifestsApi(
  baseManifest: unknown,
  targetManifest: unknown,
): Promise<{ ok: boolean; diff: any }> {
  return sendJson('/api/plugins/diff', 'POST', { baseManifest, targetManifest })
}

/** 插件链接健康度并发体检 */
export async function checkPluginUrls(
  urls: string[],
): Promise<{
  success: boolean
  total: number
  okCount: number
  failedCount: number
  results: Array<{ url: string; ok: boolean; status: number; error?: string }>
}> {
  return sendJson('/api/plugins/check-urls', 'POST', { urls })
}
