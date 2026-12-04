/**
 * NavHub 中枢 API 客户端子模块：Wayback 时间机器自愈 / Taps 远程订阅源与安全审计。
 *
 * 由 navhub-api.ts 按域拆分（巨型模块瘦身批二）；公开导出面由
 * ../navhub-api.ts（barrel）统一再导出，调用方 import 路径不变。
 */

import type { PluginTapsResponse, PublicPluginTapsResponse } from '../rest-contracts.generated'
import { getJson, sendJson } from './core'
import type { HubSite } from './types'

/* ------------------------------ Wayback 时间机器自愈 ------------------------------ */

export interface HubWaybackInfo {
  ok: boolean
  siteId: string
  url: string
  snapshot: {
    available: boolean
    url?: string
    timestamp?: string
    status?: number
  }
  recoveryUrl: string
  saveUrl: string
  error?: string
}

export interface HubWaybackHealResult {
  ok: boolean
  healed: boolean
  site?: HubSite
  recoveryUrl?: string
  saveUrl?: string
  snapshot?: {
    available: boolean
    url?: string
    timestamp?: string
    status?: number
  }
  message?: string
  error?: string
}

/** 查询站点的 Wayback 历史归档快照 */
export async function fetchSiteWayback(siteId: string): Promise<HubWaybackInfo> {
  return getJson<HubWaybackInfo>(`/api/sites/${encodeURIComponent(siteId)}/wayback`)
}

/** 一键自愈死链站点为 Wayback Machine 历史快照镜像 */
export async function healSiteWayback(
  siteId: string,
  options: { replaceUrl?: boolean; markActive?: boolean } = { replaceUrl: true, markActive: true }
): Promise<HubWaybackHealResult> {
  return sendJson<HubWaybackHealResult>(`/api/sites/${encodeURIComponent(siteId)}/wayback/heal`, 'POST', options)
}

/* ------------------------------ 开放生态 2.0: Taps 远程订阅源 & 安全审计 ------------------------------ */

/** 管理面订阅源条目：形状取生成契约（GET /api/plugins/taps） */
export type HubPluginTap = PluginTapsResponse['items'][number]
/** 公开面订阅源条目：没有 url（凭据不外发），不能与管理面条目混为一谈 */
export type HubPublicPluginTap = PublicPluginTapsResponse['items'][number]

export interface HubPluginAuditReport {
  slug: string
  score: number
  level: 'safe' | 'low_risk' | 'medium_risk' | 'high_risk'
  verifiedAuthor: boolean
  checks: Array<{
    name: string
    passed: boolean
    detail: string
    /** 这一项本次根本没跑：不等于通过，也不等于失败 */
    skipped?: boolean
  }>
  auditedAt: number
  decision?: 'approve' | 'reject' | 'pending_review'
  aiRationale?: string
  /**
   * null = 该维度未测量；0 = 测了且不及格。渲染时两者必须分开，
   * 否则「AI 没审」会被显示成「合规 0 分」这种更吓人的假信息。
   */
  dimensionScores?: {
    security: number
    availability: number | null
    compliance: number | null
    relevance: number | null
  }
  linkSurvivalRate?: number | null
  suggestions?: string[]
  model?: string
  /** 模型是否真的给出了合规/相关性结论 */
  llmReviewed?: boolean
  /** 模型审理被跳过的原因；not_audited = 这份报告只有静态清单 */
  reviewSkipped?: 'quota' | 'unconfigured' | 'error' | 'not_audited' | null
  /** 分数口径：full=四维齐全；static_plus_probe=模型缺席；static_only=连探活也没跑 */
  scoreBasis?: 'full' | 'static_plus_probe' | 'static_only'
  quota?: {
    scope: string
    metric: string
    limit: number
    used: number
    retryAfterSeconds: number
  } | null
}

/** 精选推荐源条目：形状取生成契约的 featuredTaps */
export type HubFeaturedTapItem = PluginTapsResponse['featuredTaps'][number]

export interface HubSeedCatalogStatus {
  ok: boolean
  catalogVersion: string
  totalCatalog: number
  missingCount: number
  needUpdateCount: number
  upToDateCount: number
  hasAvailableUpdates: boolean
}

export interface HubSeedSyncResult {
  ok: boolean
  summary: {
    total: number
    added: number
    updated: number
    upToDate: number
    failed: number
  }
  details: Array<{
    slug: string
    action: "added" | "updated" | "up_to_date" | "failed"
    version: string
    error?: string
  }>
  syncedAt: number
}

/** 获取已配置的远程插件市场订阅源列表（附带官方推荐源；管理面才带 url） */
export async function fetchPluginTaps(): Promise<PluginTapsResponse> {
  return getJson<PluginTapsResponse>('/api/plugins/taps')
}

/** 公开获取可读的 Taps 与官方推荐精选源（不依赖管理员权限；条目不含 url） */
export async function fetchPublicPluginTaps(): Promise<PublicPluginTapsResponse> {
  return getJson<PublicPluginTapsResponse>('/api/plugins/taps/public')
}

/** 获取官方插件资源库同步状态 */
export async function fetchOfficialSeedStatus(): Promise<HubSeedCatalogStatus> {
  return getJson<HubSeedCatalogStatus>('/api/admin/plugins/seed-status')
}

/** 一键增量无损同步官方最新插件资源库 */
export async function syncOfficialSeedCatalog(): Promise<HubSeedSyncResult> {
  return sendJson<HubSeedSyncResult>('/api/admin/plugins/seed-sync', 'POST')
}

/** 添加远程插件市场订阅源 */
export async function addPluginTap(data: {
  name: string
  url: string
  description?: string
}): Promise<{ ok: boolean; tap: HubPluginTap }> {
  return sendJson<{ ok: boolean; tap: HubPluginTap }>('/api/plugins/taps', 'POST', data)
}

/** 删除指定的远程插件市场订阅源 */
export async function deletePluginTap(id: string): Promise<{ ok: boolean }> {
  return sendJson<{ ok: boolean }>(`/api/plugins/taps/${encodeURIComponent(id)}`, 'DELETE')
}

/** 同步指定的远程插件市场订阅源 */
export interface PluginTapSyncResult {
  ok: boolean
  /** 订阅源清单里的条目总数 */
  fetchedCount: number
  /** 真正进入处理流程的条数（被 importCap 截断时小于 fetchedCount） */
  processedCount: number
  importedCount: number
  /** 远程版本更新同步条数 */
  updatedCount?: number
  /** 市场里已有同名插件：本源这次没有新增 */
  skippedDuplicate: number
  /** 清单校验不通过被拒收 */
  rejectedInvalid: number
  /** 校验通过但写库失败 */
  failedWrite: number
  truncated: boolean
  importCap: number
  tap: HubPluginTap
}

export async function syncPluginTap(id: string): Promise<PluginTapSyncResult> {
  return sendJson<PluginTapSyncResult>(`/api/plugins/taps/${encodeURIComponent(id)}/sync`, 'POST')
}

/** 获取插件的全自动代码与外链安全扫描报告 */
export async function fetchPluginAudit(slug: string): Promise<{ ok: boolean; report: HubPluginAuditReport }> {
  return getJson<{ ok: boolean; report: HubPluginAuditReport }>(`/api/plugins/${encodeURIComponent(slug)}/audit`)
}
