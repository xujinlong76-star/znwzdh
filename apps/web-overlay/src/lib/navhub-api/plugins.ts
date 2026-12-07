/**
 * NavHub 中枢 API 客户端子模块：插件市场：浏览 / 安装 / 多版本历史 / 评价评分。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import { isNotFound } from '../degrade'
import type { DegradedHandler } from '../degrade'
import { getIdentity } from '../identity'
import type { PluginDiffResult, PluginManifest } from '../plugins/plugin-manifest'
import type { InstalledPluginsResponse, PluginInstallResponse, PluginStarResponse, PluginUninstallResponse } from '../rest-contracts.generated'
import { anonHeaders, degrade, getJson, notifyDegraded, sendJson } from './core'
import type { HubPluginAuditReport } from './ecosystem'
import { trackPluginEvent } from './governance'

/* ------------------------------ 插件市场 (Plugin Marketplace) ------------------------------ */

/** 版本升级变动明细（已安装版本 → 市场最新版本；与核心 diffPluginManifests 的 PluginDiffResult 对齐，缺省表示无可对比数据） */
export type PluginUpgradeDiff = PluginDiffResult

/** 插件生态大盘遥测（服务端 GET /api/admin/plugins/metrics） */
export interface HubPluginTelemetryMetrics {
  totalPlugins: number
  publishedCount: number
  pendingCount: number
  rejectedCount: number
  delistedCount: number
  quarantinedCount?: number
  totalInstalls: number
  activeInstalls: number
  totalStars: number
  totalReports: number
  kindDistribution: { sitePack: number; workspacePreset: number; theme: number; searchPack?: number; bundle?: number }
  topInstalled: Array<{
    id: string
    slug: string
    name: string
    kind: string
    version: string
    installCount: number
    starCount: number
  }>
}

/** 拉取大盘遥测；失败降级为 null（管理页隐藏面板，不打断插件列表渲染） */
export async function fetchPluginTelemetry(): Promise<HubPluginTelemetryMetrics | null> {
  return degrade<HubPluginTelemetryMetrics | null>(null, () =>
    getJson<HubPluginTelemetryMetrics>('/api/admin/plugins/metrics'),
  )
}

export interface HubPluginBundleMember {
  slug: string
  kind: string
  name: string | null
  icon: string | null
  version: string | null
  status: string
  available: boolean
  reason?: string
  summary?: {
    siteCount?: number
    categoryCount?: number
    engineCount?: number
    themeTokenCount?: number
    boardCount?: number
    bundleItemCount?: number
    bundleKinds?: string[]
  } | null
}

export interface HubPluginItem {
  id: string
  slug: string
  kind: 'site-pack' | 'workspace-preset' | 'theme' | 'search-pack' | 'bundle'
  name: string
  description: string
  icon?: string | null
  author?: string | null
  authorKind?: string | null
  /** 作者公开页 key（身份不可逆哈希） */
  ownerKey?: string | null
  version: string
  tags?: string[]
  homepage?: string | null
  license?: string | null
  manifest: any
  summary?: any
  source: string
  status: 'pending' | 'published' | 'rejected' | 'delisted' | 'quarantined'
  installCount: number
  starCount: number
  reportCount: number
  featured?: boolean
  featuredRank?: number
  ratingAvg?: number
  reviewCount?: number
  /** 待审版本的变更说明（仅作者中心/作者本人可见） */
  pendingChangelog?: string | null
  reviewNote?: string | null
  reviewedAt?: number | null
  publishedAt?: number | null
  createdAt: number
  updatedAt: number
  installed?: boolean
  starred?: boolean
  installedVersion?: string | null
  installedAt?: number | null
  upgradeDiff?: PluginUpgradeDiff | null
  /** 组合包成员解析结果（仅 kind=bundle 的详情响应返回） */
  bundleItems?: HubPluginBundleMember[]
  /** 组合包全部成员可用时为 true；任一成员失效则安装 fail closed */
  bundleReady?: boolean
  isOwner?: boolean
  authorVerified?: boolean
  forkedFromSlug?: string | null
  remixCount?: number
  pendingVersion?: string | null
  /** 待审新版完整清单（仅作者/管理员视图返回，公开接口已剥离，C-2） */
  pendingManifest?: PluginManifest
  /** 驳回快照（B6，仅 ownerView 返回）：被驳回的版本/驳回前状态/时间/备注；
   * 全为 null = 无待撤销的驳回。快照清单（rejectedManifest）永不返回。 */
  rejectedVersion?: string | null
  rejectedPrevStatus?: string | null
  rejectedAt?: number | null
  rejectedNote?: string | null
  aiAudit?: {
    score: number
    level: string
    auditedAt: number
  } | null
  reviewStats?: {
    avgRating: number
    reviewCount: number
    ratingDistribution: Record<number, number>
  } | null
  myReview?: HubPluginReviewItem | null
}

/** 作者中心全量聚合（/api/plugins/mine 一次 SQL 算全，不限前 100 个） */
export interface HubMyPluginStats {
  total: number
  pending: number
  published: number
  rejected: number
  /** 除 pending/published/rejected 外的全部状态（delisted/quarantined 等） */
  other: number
  installs: number
  stars: number
  remixes: number
}

export interface HubPluginsResponse {
  items: HubPluginItem[]
  total: number
  pending?: number
  /** 仅管理端返回：已上架插件里挂了待审新版本的有多少（C-2） */
  pendingVersionCount?: number
  limit: number
  offset: number
  /** 仅 /mine 返回：全量聚合；缺失时调用方回落到当页求和 */
  stats?: HubMyPluginStats
}

/** 已装插件条目：形状直接取生成契约（GET /api/plugins/installed） */
export type HubPluginInstalledItem = InstalledPluginsResponse['items'][number]

/**
 * 拉取插件列表：按类型/关键词/排序/精选/作者/已标星筛选并分页；带身份以便服务端标注已装态；失败返回空列表。
 * @param params 筛选与分页参数
 * @param onDegraded 降级回调
 * @returns 插件列表响应
 */
export async function fetchPlugins(
  params: { kind?: string; q?: string; sort?: string; featured?: boolean; ownerKey?: string; starred?: boolean; limit?: number; offset?: number } = {},
  onDegraded?: DegradedHandler,
  signal?: AbortSignal,
): Promise<HubPluginsResponse> {
  const sp = new URLSearchParams()
  if (params.kind) sp.set('kind', params.kind)
  if (params.q) sp.set('q', params.q)
  if (params.sort) sp.set('sort', params.sort)
  if (params.featured !== undefined) sp.set('featured', String(params.featured))
  if (params.starred) sp.set('starred', 'true')
  if (params.ownerKey) sp.set('ownerKey', params.ownerKey)
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  const qs = sp.toString()
  const path = '/api/plugins' + (qs ? `?${qs}` : '')
  // 列表必须带身份，否则服务端无法标注 installed：卡片装完重取也拿不到
  // 已装态、按钮永远翻不过来。与 fetchInstalledPlugins / fetchPluginDetail
  // 同口径；SSR 下 getIdentity() 返回空串，不带头、不读 window。
  const effectiveIdentity = typeof window !== 'undefined' ? getIdentity() : ''
  return degrade<HubPluginsResponse>(
    { items: [], total: 0, limit: params.limit ?? 24, offset: params.offset ?? 0 },
    () => getJson<HubPluginsResponse>(path, signal, effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined),
    onDegraded,
    signal,
  )
}

/**
 * 拉取管理端插件列表：按审核状态/类型/关键词/待审版本筛选并分页；失败返回空列表。
 * @param params 筛选与分页参数
 * @param onDegraded 降级回调
 * @returns 插件列表响应
 */
export async function fetchAdminPlugins(
  params: { status?: string; kind?: string; q?: string; sort?: string; limit?: number; offset?: number; hasPendingVersion?: boolean } = {},
  onDegraded?: DegradedHandler,
): Promise<HubPluginsResponse> {
  const sp = new URLSearchParams()
  if (params.status) sp.set('status', params.status)
  if (params.kind) sp.set('kind', params.kind)
  if (params.q) sp.set('q', params.q)
  if (params.sort) sp.set('sort', params.sort)
  if (params.hasPendingVersion) sp.set('hasPendingVersion', 'true')
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  const qs = sp.toString()
  const path = '/api/admin/plugins' + (qs ? `?${qs}` : '')
  return degrade<HubPluginsResponse>(
    { items: [], total: 0, limit: params.limit ?? 24, offset: params.offset ?? 0 },
    () => getJson<HubPluginsResponse>(path),
    onDegraded,
  )
}

/**
 * 拉取已安装插件：404 只返回空列表不触发降级（真不存在与加载失败是两回事）；其余失败返回空列表。
 * @param identity 匿名身份，缺省用当前身份
 * @param onDegraded 降级回调
 * @returns 已安装插件响应
 */
export async function fetchInstalledPlugins(
  identity?: string,
  onDegraded?: DegradedHandler,
): Promise<InstalledPluginsResponse> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  // 404 不触发 onDegraded（与 fetchPluginDetail 同口径）：真不存在与加载失败是两回事，
  // 后者必须由调用方渲染失败态、绝不能渲染成「你尚未安装任何插件」。
  try {
    return await getJson<InstalledPluginsResponse>(
      `/api/plugins/installed`,
      undefined,
      effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
    )
  } catch (error) {
    if (!isNotFound(error)) notifyDegraded(onDegraded, error)
    return { items: [], total: 0 }
  }
}

/**
 * 拉取插件详情：404 只返回 null 不触发降级；其余失败返回 null。
 * @param slug 插件标识
 * @param identity 匿名身份，缺省用当前身份
 * @param onDegraded 降级回调
 * @returns 插件详情或 null
 */
export async function fetchPluginDetail(
  slug: string,
  identity?: string,
  onDegraded?: DegradedHandler,
): Promise<{ plugin: HubPluginItem; summary: any } | null> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  try {
    return await getJson<{ plugin: HubPluginItem; summary: any }>(
      `/api/plugins/${encodeURIComponent(slug)}`,
      undefined,
      effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
    )
  } catch (error) {
    if (!isNotFound(error)) notifyDegraded(onDegraded, error)
    return null
  }
}

export interface HubPluginSearchResponse {
  items: HubPluginItem[]
  total: number
  mode: 'semantic' | 'keyword'
  degraded: boolean
}

/**
 * 语义优先的插件检索（描述需求即可找到）。
 *
 * 服务端在模型不可用时自动关键词回退并用 degraded 标注；这里不再二次兜底，
 * 请求失败才走 degrade 的兜底值（mode 标 keyword + degraded，等价于"什么都没找到"）。
 */
export async function searchPlugins(
  params: { q: string; kind?: string; limit?: number },
  onDegraded?: DegradedHandler,
  signal?: AbortSignal,
): Promise<HubPluginSearchResponse> {
  const sp = new URLSearchParams()
  sp.set('q', params.q)
  if (params.kind) sp.set('kind', params.kind)
  if (params.limit) sp.set('limit', String(params.limit))
  return degrade<HubPluginSearchResponse>(
    { items: [], total: 0, mode: 'keyword', degraded: true },
    () => getJson<HubPluginSearchResponse>(`/api/plugins/search?${sp.toString()}`, signal),
    onDegraded,
  )
}

/** 相似插件（详情页发现回路，语义近邻） */
export async function fetchSimilarPlugins(
  slug: string,
  limit = 6,
  onDegraded?: DegradedHandler,
): Promise<{ items: HubPluginItem[]; total: number; degraded: boolean }> {
  return degrade<{ items: HubPluginItem[]; total: number; degraded: boolean }>(
    { items: [], total: 0, degraded: true },
    () =>
      getJson<{ items: HubPluginItem[]; total: number; degraded: boolean }>(
        `/api/plugins/${encodeURIComponent(slug)}/similar?limit=${limit}`,
      ),
    onDegraded,
  )
}

/**
 * 校验插件清单：把 manifest 发给中枢校验，返回是否通过与错误列表。
 * @param manifest 待校验的清单
 * @returns 校验结果
 */
export async function validatePlugin(
  manifest: unknown,
): Promise<{ ok: boolean; manifest?: any; summary?: any; error?: string; errors?: string[] }> {
  return sendJson('/api/plugins/validate', 'POST', { manifest })
}

/**
 * 发布插件：默认进入待审队列，只有显式 autoAudit=true 才自动上架。
 * @param manifest 插件清单
 * @param identity 匿名身份，缺省用当前身份
 * @param options 是否自动审核
 * @returns 发布后的插件与可选的审核报告
 */
export async function publishPlugin(
  manifest: unknown,
  identity?: string,
  options?: { autoAudit?: boolean }
): Promise<HubPluginItem & { audit?: HubPluginAuditReport }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  // API 合约：默认进入 pending 待审队列，只有显式 autoAudit=true 才自动上架。
  // 手动投稿页/导出弹窗都承诺“已提交审核”，别让这句文案变成已上架。
  const shouldAutoAudit = options?.autoAudit === true
  return sendJson<HubPluginItem & { audit?: HubPluginAuditReport }>(
    `/api/plugins`,
    'POST',
    { manifest, autoAudit: shouldAutoAudit },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 对指定插件发起 AI 智能自动审查与即时审批 */
export async function runAiPluginAudit(
  slug: string,
  identity?: string
): Promise<{ success: boolean; plugin: HubPluginItem; audit: HubPluginAuditReport }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson<{ success: boolean; plugin: HubPluginItem; audit: HubPluginAuditReport }>(
    `/api/plugins/${encodeURIComponent(slug)}/ai-audit`,
    'POST',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 我的插件（作者中心）：全部状态 + 待审说明 */
export async function fetchMyPlugins(
  params: { limit?: number; offset?: number; identity?: string } = {},
  onDegraded?: DegradedHandler,
): Promise<HubPluginsResponse> {
  const effectiveIdentity = params.identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  const sp = new URLSearchParams()
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  return degrade<HubPluginsResponse>(
    { items: [], total: 0, limit: params.limit ?? 24, offset: params.offset ?? 0 },
    () =>
      getJson<HubPluginsResponse>(
        `/api/plugins/mine${qs}`,
        undefined,
        effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
      ),
    onDegraded,
  )
}

export interface PluginAuthorProfile {
  ownerKey: string
  displayName: string | null
  bio: string | null
  avatar: string | null
  links: { homepage?: string; github?: string; x?: string }
  donateUrl: string | null
  createdAt: number
  updatedAt: number
}

export interface HubPluginAuthorResponse {
  ownerKey: string
  author: string
  authorKind?: string | null
  /** 作者档案（D 批）：未填过为 null，调用方只渲染真实填过的内容 */
  profile?: PluginAuthorProfile | null
  /** 调用方身份与作者 key 一致时为 true，前端才展示「编辑我的档案」入口 */
  isOwner?: boolean
  stats: { plugins: number; installs: number; stars: number }
  items: HubPluginItem[]
  total: number
  limit: number
  offset: number
}

/** 作者本人维护档案（D 批）：ownerKey 由调用方身份派生，写不了别人的 */
export async function saveAuthorProfile(input: {
  displayName?: string | null
  bio?: string | null
  avatar?: string | null
  links?: { homepage?: string; github?: string; x?: string }
  donateUrl?: string | null
}): Promise<{ ok: boolean; profile: PluginAuthorProfile }> {
  const effectiveIdentity = typeof window !== 'undefined' ? getIdentity() : ''
  return sendJson<{ ok: boolean; profile: PluginAuthorProfile }>(
    '/api/plugins/author/profile',
    'POST',
    input,
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 单插件安装趋势（D 批）：按天聚合真实安装事件，零安装的日子补 0 */
export interface PluginInstallTrendDay {
  date: string
  installs: number
}
export interface PluginInstallTrend {
  pluginId: string
  slug: string
  days: number
  total: number
  series: PluginInstallTrendDay[]
}
/**
 * 拉取插件安装趋势：指定天数内的安装量；失败返回 null。
 * @param slug 插件标识
 * @param days 天数，默认 30
 * @param onDegraded 降级回调
 * @returns 安装趋势或 null
 */
export async function fetchPluginInstallTrend(
  slug: string,
  days = 30,
  onDegraded?: DegradedHandler,
): Promise<PluginInstallTrend | null> {
  try {
    return await getJson<PluginInstallTrend>(
      `/api/plugins/${encodeURIComponent(slug)}/trend?days=${days}`,
    )
  } catch (error) {
    notifyDegraded(onDegraded, error)
    return null
  }
}

/** 公开作者页 */
export async function fetchAuthorPlugins(
  ownerKey: string,
  params: { limit?: number; offset?: number } = {},
  onDegraded?: DegradedHandler,
): Promise<HubPluginAuthorResponse | null> {
  const sp = new URLSearchParams()
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  // 404 不触发 onDegraded（与 fetchPluginDetail 同口径）：作者 key 查无此人是
  // 真不存在，调用方仍显示「作者不存在」；其它失败才渲染失败态（带重试）。
  // 带身份头：服务端据此算 isOwner，作者本人才能看到「编辑我的档案」入口
  // （SSR 下 getIdentity() 返回空串，不带头、不读 window）。
  const effectiveIdentity = typeof window !== 'undefined' ? getIdentity() : ''
  try {
    return await getJson<HubPluginAuthorResponse>(
      `/api/plugins/author/${encodeURIComponent(ownerKey)}${qs}`,
      undefined,
      effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
    )
  } catch (error) {
    if (!isNotFound(error)) notifyDegraded(onDegraded, error)
    return null
  }
}

/** 作者自助提交新版本（支持 autoAudit 自动严审即时上架） */
export async function submitPluginVersion(
  slug: string,
  manifest: unknown,
  changelog: string,
  identity?: string,
  options?: { autoAudit?: boolean }
): Promise<HubPluginItem & { audit?: HubPluginAuditReport }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  // 同 publishPlugin：版本提交默认也进人工审核队列，AI 工坊显式传 true。
  const shouldAutoAudit = options?.autoAudit === true
  return sendJson<HubPluginItem & { audit?: HubPluginAuditReport }>(
    `/api/plugins/${encodeURIComponent(slug)}/versions`,
    'POST',
    { manifest, changelog, autoAudit: shouldAutoAudit },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 插件清单提交前 AI 预检 (Pre-flight Audit) */
export async function preAuditPlugin(
  manifest: unknown,
  identity?: string
): Promise<{ ok: boolean; audit: HubPluginAuditReport; summary: any }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson<{ ok: boolean; audit: HubPluginAuditReport; summary: any }>(
    `/api/plugins/pre-audit`,
    'POST',
    { manifest },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 插件清单 AI 自动深度修复与规范化 (Auto-Remediate) */
export async function autoFixPlugin(
  manifest: unknown,
  identity?: string
): Promise<{ ok: boolean; manifest: any; changes: string[]; audit: HubPluginAuditReport; summary: any }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson<{ ok: boolean; manifest: any; changes: string[]; audit: HubPluginAuditReport; summary: any }>(
    `/api/plugins/auto-fix`,
    'POST',
    { manifest },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 导入插件：按清单与可选显式标识导入，返回是否已存在。
 * @param manifest 插件清单
 * @param explicitSlug 显式指定的标识
 * @param identity 匿名身份，缺省用当前身份
 * @returns 导入结果
 */
export async function importPlugin(
  manifest: unknown,
  explicitSlug?: string,
  identity?: string,
): Promise<{ success: boolean; plugin: HubPluginItem; alreadyExisted: boolean }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    '/api/plugins/import',
    'POST',
    { manifest, slug: explicitSlug },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 更新插件：按标识提交新清单。
 * @param slug 插件标识
 * @param manifest 新清单
 * @param identity 匿名身份，缺省用当前身份
 * @returns 更新结果
 */
export async function updatePlugin(
  slug: string,
  manifest: unknown,
  identity?: string,
): Promise<{ success: boolean; plugin: HubPluginItem }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}`,
    'PUT',
    { manifest },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 审核插件：通过/拒绝/下架/隔离，可附备注。
 * @param slug 插件标识
 * @param action 审核动作
 * @param note 备注
 * @returns 审核结果
 */
export async function reviewPlugin(
  slug: string,
  action: 'approve' | 'reject' | 'delist' | 'quarantine',
  note?: string,
): Promise<{ success: boolean; plugin: HubPluginItem; action: string }> {
  return sendJson(`/api/plugins/${encodeURIComponent(slug)}/review`, 'POST', { action, note })
}

/** 撤销一次驳回（B6，仅管理员）：服务端按 rejected_* 快照恢复驳回前状态 */
export async function undoPluginReject(
  slug: string,
): Promise<{ ok: boolean; plugin: HubPluginItem; action: string; restoredVersion: string | null }> {
  return sendJson(`/api/plugins/${encodeURIComponent(slug)}/review/undo-reject`, 'POST', {})
}

/** 安装时冲突（D 批）：服务端 detectInstallConflicts 的返回形状 */
export interface PluginInstallConflict {
  type: 'search-prefix' | 'site-url' | 'bundle-member'
  severity: 'warn' | 'info'
  message: string
  otherSlug?: string
  otherName?: string
  detail?: Record<string, unknown>
}

/**
 * 安装插件：先记一次安装点击埋点；可选指定版本、选中站点与冲突确认。
 * @param slug 插件标识
 * @param identity 匿名身份，缺省用当前身份
 * @param options 版本/选中站点/冲突确认
 * @returns 安装结果
 */
export async function installPlugin(
  slug: string,
  identity?: string,
  options?: { version?: string; selectedSites?: string[]; acknowledgeConflicts?: boolean },
): Promise<PluginInstallResponse> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  trackPluginEvent('plugin_install_click', slug, effectiveIdentity)
  const qs = new URLSearchParams()
  if (options?.version) qs.set('version', options.version)
  const qsStr = qs.toString() ? `?${qs.toString()}` : ''
  const body: Record<string, unknown> = {}
  if (options?.selectedSites) body.selectedSites = options.selectedSites
  // 冲突确认（D 批）：用户在 409 冲突清单上点了「仍要安装」后才带上，服务端才继续安装
  if (options?.acknowledgeConflicts === true) body.acknowledgeConflicts = true
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/install${qsStr}`,
    'POST',
    body,
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 真实回滚到历史版本（B-1）：服务端先移除新版独有站点再按目标清单安装，
 * 安装记录版本与实际内容一致；返回体含 rolledBackFrom/To 与 sitesRemoved。
 * 旧时间轴只调 install(version) 是假回滚——只新增不删除、版本号还撒谎。
 */
export async function rollbackPlugin(
  slug: string,
  version: string,
  identity?: string,
): Promise<PluginInstallResponse & { rolledBackFrom: string; rolledBackTo: string; sitesRemoved: number }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  trackPluginEvent('plugin_rollback_click', slug, effectiveIdentity)
  const qs = new URLSearchParams()
  qs.set('version', version)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/rollback?${qs.toString()}`,
    'POST',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 卸载插件：先记一次卸载点击埋点；默认同时移除插件带来的站点。
 * @param slug 插件标识
 * @param identity 匿名身份，缺省用当前身份
 * @param removeSites 是否同时移除站点，默认 true
 * @returns 卸载结果
 */
export async function uninstallPlugin(
  slug: string,
  identity?: string,
  removeSites = true,
): Promise<PluginUninstallResponse> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  trackPluginEvent('plugin_uninstall_click', slug, effectiveIdentity)
  const qs = new URLSearchParams()
  if (effectiveIdentity) qs.set('anonId', effectiveIdentity)
  if (removeSites) qs.set('removeSites', 'true')
  const qsStr = qs.toString() ? `?${qs.toString()}` : ''
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/uninstall${qsStr}`,
    'POST',
    { removeSites },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 禁用 / 启用已安装插件（D 批）：只停运行效果，不删数据、不降版本。
 * 返回体含 disabled（当前状态）与 changed（本次是否真的改了状态，幂等时为 false）。
 * 运行效果的同步停用/恢复由调用方按 kind 执行（见 installed 页：主题回落默认、
 * 搜索引擎注销注册，与卸载同机制；site-pack/preset 已导入内容保留原处）。
 */
export async function disablePlugin(
  slug: string,
  identity?: string,
): Promise<{ success: boolean; slug: string; version: string; disabled: boolean; disabledAt: number | null; changed: boolean }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/disable`,
    'POST',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 启用已安装的插件。
 * @param slug 插件标识
 * @param identity 匿名身份，缺省用当前身份
 * @returns 启用结果
 */
export async function enablePlugin(
  slug: string,
  identity?: string,
): Promise<{ success: boolean; slug: string; version: string; disabled: boolean; disabledAt: number | null; changed: boolean }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/enable`,
    'POST',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 给插件标星。
 * @param slug 插件标识
 * @param identity 匿名身份，缺省用当前身份
 * @returns 标星结果
 */
export async function starPlugin(
  slug: string,
  identity?: string,
): Promise<PluginStarResponse> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/star`,
    'POST',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 取消插件标星。
 * @param slug 插件标识
 * @param identity 匿名身份，缺省用当前身份
 * @returns 取消标星结果
 */
export async function unstarPlugin(
  slug: string,
  identity?: string,
): Promise<PluginStarResponse> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/star`,
    'DELETE',
    undefined,
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 举报插件：提交举报原因，返回累计举报数与是否去重。
 * @param slug 插件标识
 * @param reason 举报原因
 * @param identity 匿名身份，缺省用当前身份
 * @returns 举报结果
 */
export async function reportPlugin(
  slug: string,
  reason: string,
  identity?: string,
): Promise<{ success: boolean; reportCount: number; deduplicated?: boolean; message?: string }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/report`,
    'POST',
    { reason },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/* ------------------------------ 多版本历史与清单对比 ------------------------------ */

export interface HubPluginVersionItem {
  id: string
  version: string
  changelog?: string | null
  checksum: string
  publishedAt: number
  createdAt: number
}

export interface HubPluginVersionDetail {
  slug: string
  version: string
  manifest: any
  changelog?: string | null
  checksum: string
  publishedAt: number
  diffAgainstCurrent: any
}

/** 查询插件版本时间轴历史 */
export async function fetchPluginVersions(
  slug: string,
  onDegraded?: DegradedHandler,
): Promise<{ slug: string; versions: HubPluginVersionItem[] }> {
  // 404 不触发 onDegraded：插件真不存在时时间轴仍显示空态；其它失败才渲染失败态。
  try {
    return await getJson(`/api/plugins/${encodeURIComponent(slug)}/versions`)
  } catch (error) {
    if (!isNotFound(error)) notifyDegraded(onDegraded, error)
    return { slug, versions: [] }
  }
}

/** 查询特定历史版本的清单快照与对比 */
export async function fetchPluginVersionDetail(
  slug: string,
  version: string,
  onDegraded?: DegradedHandler,
): Promise<HubPluginVersionDetail | null> {
  return degrade<HubPluginVersionDetail | null>(
    null,
    () => getJson(`/api/plugins/${encodeURIComponent(slug)}/versions/${encodeURIComponent(version)}`),
    onDegraded,
  )
}

/* ------------------------------ 真实安装用户评价与评分 ------------------------------ */

export interface HubPluginReviewItem {
  id: string
  pluginId: string
  identity: string
  rating: number
  title?: string | null
  content?: string | null
  installedVersion: string
  status?: 'visible' | 'hidden' | string
  reportCount?: number
  moderationNote?: string | null
  moderatedAt?: number | null
  moderatedBy?: string | null
  /** 作者官方回复（仅插件作者可写；服务端按作者身份校验） */
  authorReply?: string | null
  authorRepliedAt?: number | null
  /** 被投「有用」的累计次数（P2-3） */
  helpfulCount: number
  /** 当前请求身份是否给这条评价投过「有用」（列表带 identity 时回填） */
  helpfulByMe?: boolean
  /** 评价作者当前是否仍处于活跃安装状态（B-3）：false = 发表时已验证安装，现已卸载 */
  installedNow?: boolean
  createdAt: number
  updatedAt: number
}

/** 评价列表排序（P2-3）：helpful = 有用票数倒序；newest = 最新；highest/lowest = 评分高/低优先 */
export type PluginReviewSort = 'helpful' | 'newest' | 'highest' | 'lowest'

export const PLUGIN_REVIEW_SORTS: Array<{ value: PluginReviewSort; label: string }> = [
  { value: 'helpful', label: '最有帮助' },
  { value: 'newest', label: '最新' },
  { value: 'highest', label: '评分最高' },
  { value: 'lowest', label: '评分最低' },
]

export interface HubPluginReviewsResponse {
  slug: string
  stats: {
    avgRating: number
    reviewCount: number
    ratingDistribution: Record<number, number>
  }
  myReview: HubPluginReviewItem | null
  items: HubPluginReviewItem[]
  total: number
  limit: number
  offset: number
  /** 服务端实际采用的排序（非法 sort 回落 newest 后回显，见路由层） */
  sort?: PluginReviewSort
}

/** 获取插件评价列表与大盘统计 */
export async function fetchPluginReviews(
  slug: string,
  params: { limit?: number; offset?: number; identity?: string; sort?: PluginReviewSort } = {},
  onDegraded?: DegradedHandler,
): Promise<HubPluginReviewsResponse> {
  const effectiveIdentity = params.identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  const sp = new URLSearchParams()
  if (params.limit) sp.set('limit', String(params.limit))
  if (params.offset) sp.set('offset', String(params.offset))
  if (params.sort) sp.set('sort', params.sort)
  if (effectiveIdentity) sp.set('identity', effectiveIdentity)
  const qs = sp.toString() ? `?${sp.toString()}` : ''
  // 404 不触发 onDegraded：插件真不存在时评价区仍显示空态；其它失败才渲染失败态。
  const fallback: HubPluginReviewsResponse = {
    slug,
    stats: { avgRating: 0, reviewCount: 0, ratingDistribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } },
    myReview: null,
    items: [],
    total: 0,
    limit: params.limit ?? 20,
    offset: params.offset ?? 0,
  }
  try {
    return await getJson(`/api/plugins/${encodeURIComponent(slug)}/reviews${qs}`)
  } catch (error) {
    if (!isNotFound(error)) notifyDegraded(onDegraded, error)
    return fallback
  }
}

/** 提交或修改评价（需活跃安装） */
export async function submitPluginReview(
  slug: string,
  input: { rating: number; title?: string; content?: string },
  identity?: string,
): Promise<{ ok: boolean; created: boolean; review: HubPluginReviewItem; stats: any }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/reviews`,
    'POST',
    { ...input, identity: effectiveIdentity },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 举报评价（进入治理队列，不自动隐藏） */
/** 作者官方回复评价 */
export async function replyPluginReview(
  slug: string,
  reviewId: string,
  reply: string,
  identity?: string,
): Promise<{ ok: boolean; review: HubPluginReviewItem }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  // B-2：旧客户端调的是 /api/plugins/reviews/:id/reply，服务端根本没有这条路由
  // （真实路由是 /api/plugins/:slug/reviews/:id/reply），作者回复永远 404。
  // 改为按 slug 调真实路由。
  // B2 包络统一后服务端回 {ok:true, review}（原 {success:true} 已废止）：
  // 类型与调用方判式都按 ok 对齐，判 success 会恒为 undefined（P1-1 旧错的新形态）。
  return sendJson<{ ok: boolean; review: HubPluginReviewItem }>(
    `/api/plugins/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(reviewId)}/reply`,
    'POST',
    { reply },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 评价「有用」投票切换（P2-3）：一人一票，再点即撤回；不能投自己的评价 */
export async function markPluginReviewHelpful(
  slug: string,
  reviewId: string,
  identity?: string,
): Promise<{ ok: boolean; helpful: boolean; helpfulCount: number; review: HubPluginReviewItem }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson<{ ok: boolean; helpful: boolean; helpfulCount: number; review: HubPluginReviewItem }>(
    `/api/plugins/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(reviewId)}/helpful`,
    'POST',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/** 删除自己的评价（B-3）：本人或管理员可删；服务端按身份 + actorKind 判定 */
export async function deletePluginReview(
  slug: string,
  reviewId: string,
  identity?: string,
): Promise<{ success: boolean; deleted: boolean; review: HubPluginReviewItem }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(reviewId)}`,
    'DELETE',
    {},
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}

/**
 * 举报一条插件评价：提交举报原因，返回累计举报数与是否去重。
 * @param slug 插件标识
 * @param reviewId 评价 id
 * @param reason 举报原因
 * @param identity 匿名身份，缺省用当前身份
 * @returns 举报结果
 */
export async function reportPluginReview(
  slug: string,
  reviewId: string,
  reason: string,
  identity?: string,
): Promise<{ ok: boolean; reportCount: number; deduplicated?: boolean }> {
  const effectiveIdentity = identity || (typeof window !== 'undefined' ? getIdentity() : undefined)
  return sendJson(
    `/api/plugins/${encodeURIComponent(slug)}/reviews/${encodeURIComponent(reviewId)}/report`,
    'POST',
    { reason },
    undefined,
    effectiveIdentity ? anonHeaders(effectiveIdentity) : undefined,
  )
}
