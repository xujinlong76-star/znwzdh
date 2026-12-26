/**
 * A4 决策对比台纯逻辑（0 React / 0 DOM / 0 Node fs 依赖）。
 *
 * 定位：任选 2–4 站并排对照 6 个决策维度（免费口径 / 注册 / 中文 / 存活 /
 * 子站数 / 平替），每个证据格带真实来源与更新时间；无证据格统一显示
 * 「暂无证据」，绝不推测、不打分、不设赢家、不使用任何评价字段。
 *
 * 数据复用站内已有真实口径：
 *   - 免费口径 / 中文：tool-facts 核验字段优先，其次站内分面（pricing / language）
 *   - 注册：facets.feature === 'no_login'
 *   - 存活：site-health 的 siteHealthState 与 status === 'broken'（未巡检不判死）
 *   - 子站数：directSubLinks(site.actions)，缺省回退站内 ECOSYSTEM_MAP 种子计数
 *   - 平替与失效自动承接：relations(alternative) 优先，其次同分类 / 共享标签候选
 */
import type { HubSite, HubSiteRelation } from '@/lib/navhub-api/types'
import { PRICING_LABELS, type SiteDecision } from '@/lib/site-decision'
import { directSubLinks } from '@/lib/site-sub-links'
import { siteHealthState, type SiteHealthInput } from '@/lib/site-health'
import {
  brokenSiteNotice,
  buildDeadLinkWaybackUrl,
  hasUsableCarryoverTarget,
  isDeadLinkHealth,
} from '@/lib/dead-link'
import { siteDetailPath } from '@/lib/seo/site-url'
import {
  COMPARE_DESK_MAX_SITES,
  COMPARE_DESK_MIN_SITES,
  COMPARE_DESK_QUERY_PARAM,
  buildCompareDeskHref,
  canonicalCompareSiteRef,
  isDuplicateCompareRef,
  parseCompareDeskRefs,
  resolveCompareDeskQuery,
  validateCompareDeskRefs,
  type CompareDeskSuggestion,
  type CompareDeskValidation,
} from './compare-desk-refs'

export {
  COMPARE_DESK_MAX_SITES,
  COMPARE_DESK_MIN_SITES,
  COMPARE_DESK_QUERY_PARAM,
  buildCompareDeskHref,
  canonicalCompareSiteRef,
  isDuplicateCompareRef,
  parseCompareDeskRefs,
  resolveCompareDeskQuery,
  validateCompareDeskRefs,
  type CompareDeskSuggestion,
  type CompareDeskValidation,
}

export const COMPARE_DESK_NO_EVIDENCE = '暂无证据'

/**
 * 站内既有 ECOSYSTEM_MAP 直达子站种子计数（按去 www 主机名索引）。
 * 与 packages/core/src/ecosystem.ts 同源，漂移由 compare-desk-a4.test.ts 守门。
 * 前端镜像不含 packages/core，故在此保留只读种子表。
 */
export const COMPARE_DESK_CURATED_SUBLINK_COUNTS: Readonly<Record<string, number>> = {
  'cursor.com': 2,
  'claude.ai': 1,
  'chat.deepseek.com': 1,
  'ollama.com': 1,
  'github.com': 1,
  'vercel.com': 1,
  'figma.com': 1,
  'tinypng.com': 1,
  'excalidraw.com': 1,
  'google.com': 88,
  'baidu.com': 13,
  'taobao.com': 6,
  'tmall.com': 3,
}

export const COMPARE_DESK_DIMENSIONS = [
  { key: 'freeQuota', label: '免费口径' },
  { key: 'registration', label: '注册' },
  { key: 'chineseSupport', label: '中文' },
  { key: 'availability', label: '存活' },
  { key: 'subLinksCount', label: '子站数' },
  { key: 'alternatives', label: '平替' },
] as const

export type CompareDeskDimensionKey = (typeof COMPARE_DESK_DIMENSIONS)[number]['key']

export type CompareEvidenceStatus = 'verified' | 'missing' | 'broken' | 'caution'
export type CompareEvidenceTimestampKind = 'verified' | 'checked' | 'record' | null

export interface CompareEvidenceCell {
  key: CompareDeskDimensionKey
  label: string
  status: CompareEvidenceStatus
  value: string
  source: string
  /** YYYY-MM-DD（Asia/Shanghai）或 null；无真实时间戳时恒为 null */
  updatedAt: string | null
  /** 时间归属：verified=官网核验 / checked=健康巡检 / record=站点记录更新时间（非独立核验） */
  timestampKind: CompareEvidenceTimestampKind
  stale?: boolean
  note?: string
}

export type CompareDeskInputSite = Omit<HubSite, 'status'> & {
  status?: HubSite['status']
}

export type CompareDeskFallbackReason = 'hub-unreachable' | 'not-found-in-hub' | null

export interface CompareDeskDedupedRef {
  ref: string
  canonicalRef: string
  title: string
}

export interface CompareDeskAlternative {
  id: string
  slug: string | null
  title: string
  url: string
  detailPath: string
  matchSource: '平替关系' | '同分类推荐' | '共享标签推荐'
  note: string | null
  /** 候选是否具已知 active 状态（种子快照或未解析中枢关系目标时为 false，禁止误称「未失效」） */
  statusVerified: boolean
  /** 是否在 7 天新鲜窗内实测 active + accessible */
  reachabilityVerified: boolean
  /** 候选状态来源：hub=中枢已核实 / seed=种子快照 / hub-unresolved=中枢关系目标未解析或无状态 */
  statusSource?: 'hub' | 'seed' | 'hub-unresolved'
}

export interface CompareDeskBrokenNotice {
  isBroken: boolean
  headline: string
  reason: string
  explanation: string
  alternatives: CompareDeskAlternative[]
  waybackUrl: string | null
}

export interface CompareDeskRawSite {
  site: CompareDeskInputSite
  decision: SiteDecision | null
  relations: HubSiteRelation[]
  /** flat-shape 关系目标站实时补查表（按 targetSiteId 索引；真实 API 不返回嵌套 rel.site） */
  relationTargets?: Readonly<Record<string, CompareDeskInputSite | null | undefined>>
  similarSites: CompareDeskInputSite[]
  categorySites: CompareDeskInputSite[]
  categoryTitle?: string | null
  dataSource: 'hub' | 'navigation-seed'
  /** false 表示数据源不含真实 status（如 navigation.json 种子），绝不伪造 active */
  statusKnown?: boolean
  hubFallbackReason?: CompareDeskFallbackReason
}

export interface CompareDeskSite {
  id: string
  slug: string | null
  canonicalRef: string
  title: string
  url: string
  iconKey: string | null
  detailPath: string
  categoryTitle: string | null
  dataSource: 'hub' | 'navigation-seed'
  statusKnown: boolean
  hubFallbackReason: CompareDeskFallbackReason
  cells: Record<CompareDeskDimensionKey, CompareEvidenceCell>
  brokenNotice: CompareDeskBrokenNotice
}

export interface CompareDeskMatrix {
  sites: CompareDeskSite[]
  diffByDimension: Record<CompareDeskDimensionKey, boolean>
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MAX_ALTERNATIVES_SHOWN = 4
const SHANGHAI_DAY_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const LANGUAGE_LABELS: Readonly<Record<string, string>> = {
  zh: '中文友好',
  multilingual: '多国语言',
  en: '主要英文',
}

/** 证据日期格式化：仅接受合法历史/当天时间戳或真实 YYYY-MM-DD；缺失/未来/非法返回 null。 */
export function formatEvidenceDate(
  input: number | string | null | undefined,
  nowMs: number = Date.now(),
): string | null {
  if (input == null || !Number.isFinite(nowMs)) return null
  if (typeof input === 'string') {
    const text = input.trim()
    if (!DATE_RE.test(text)) return null
    const parsed = new Date(`${text}T00:00:00.000Z`)
    if (!Number.isFinite(parsed.getTime())) return null
    if (parsed.toISOString().slice(0, 10) !== text) return null
    if (parsed.getTime() > nowMs) return null
    return text
  }
  if (typeof input !== 'number' || !Number.isFinite(input) || input <= 0 || input > nowMs) {
    return null
  }
  return SHANGHAI_DAY_FORMATTER.format(new Date(input))
}

function rootSiteHost(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    const path = u.pathname.replace(/\/+$/, '')
    if (path && path !== '') return ''
    return u.hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

function missingCell(
  key: CompareDeskDimensionKey,
  label: string,
  options?: { source?: string; note?: string },
): CompareEvidenceCell {
  return {
    key,
    label,
    status: 'missing',
    value: COMPARE_DESK_NO_EVIDENCE,
    source: options?.source ?? '站内暂无记录',
    updatedAt: null,
    timestampKind: null,
    ...(options?.note ? { note: options.note } : {}),
  }
}

function effectiveHealth(site: CompareDeskInputSite, decision: SiteDecision | null): SiteHealthInput | undefined {
  const sHealth = site.health
  const dHealth = decision?.health
  const sAt = typeof sHealth?.lastCheckedAt === 'number' ? sHealth.lastCheckedAt : 0
  const dAt = typeof dHealth?.lastCheckedAt === 'number' ? dHealth.lastCheckedAt : 0
  if (dHealth && dAt > 0 && dAt >= sAt) {
    return {
      ...sHealth,
      ok: dHealth.ok ?? undefined,
      httpStatus: dHealth.httpStatus ?? sHealth?.httpStatus,
      latencyMs: dHealth.latencyMs ?? sHealth?.latencyMs,
      lastCheckedAt: dAt,
    }
  }
  return sHealth ?? undefined
}

function findVerifiedFact(decision: SiteDecision | null, field: string) {
  const fields = decision?.toolFacts?.fields
  if (!Array.isArray(fields)) return null
  return fields.find((f) => f.field === field && f.status === 'verified' && f.value != null) ?? null
}

function formatStartingPriceFact(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const price = value as { amountMinor?: unknown; currency?: unknown; period?: unknown; basis?: unknown }
  if (typeof price.amountMinor !== 'number' || !Number.isFinite(price.amountMinor)) return null
  const currency = typeof price.currency === 'string' ? price.currency.trim() : ''
  if (!currency) return null
  const amount = currency === 'JPY' || currency === 'KRW' ? price.amountMinor : price.amountMinor / 100
  const period = price.period === 'month' ? '/月' : price.period === 'year' ? '/年' : ''
  const basis = typeof price.basis === 'string' && price.basis.trim() ? `（${price.basis.trim()}）` : ''
  return `付费起步 ${currency} ${amount}${period}${basis}`
}

function buildFreeQuotaCell(
  site: CompareDeskInputSite,
  decision: SiteDecision | null,
  nowMs: number,
): CompareEvidenceCell {
  const freeFact = findVerifiedFact(decision, 'freeQuota')
  if (freeFact && typeof freeFact.value === 'string' && freeFact.value.trim()) {
    const updatedAt = formatEvidenceDate(freeFact.verifiedAt, nowMs)
    return {
      key: 'freeQuota',
      label: '免费口径',
      status: freeFact.stale ? 'caution' : 'verified',
      value: freeFact.value.trim(),
      source: '官网核验（tool-facts）',
      updatedAt,
      timestampKind: updatedAt ? 'verified' : null,
      ...(freeFact.stale ? { stale: true, note: '核验记录已超周期，请以官网最新说明为准' } : {}),
    }
  }
  const priceFact = findVerifiedFact(decision, 'startingPrice')
  const priceText = priceFact ? formatStartingPriceFact(priceFact.value) : null
  if (priceFact && priceText) {
    const updatedAt = formatEvidenceDate(priceFact.verifiedAt, nowMs)
    return {
      key: 'freeQuota',
      label: '免费口径',
      status: priceFact.stale ? 'caution' : 'verified',
      value: priceText,
      source: '官网核验（tool-facts）',
      updatedAt,
      timestampKind: updatedAt ? 'verified' : null,
      ...(priceFact.stale ? { stale: true, note: '核验记录已超周期，请以官网最新说明为准' } : {}),
    }
  }
  const facetPricing = (site.facets?.pricing ?? []).map((v) => v.trim().toLowerCase()).find(Boolean)
  if (facetPricing && Object.hasOwn(PRICING_LABELS, facetPricing)) {
    const updatedAt = formatEvidenceDate(site.updatedAt, nowMs)
    return {
      key: 'freeQuota',
      label: '免费口径',
      status: 'verified',
      value: PRICING_LABELS[facetPricing]!,
      source: '站点分面',
      updatedAt,
      timestampKind: updatedAt ? 'record' : null,
    }
  }
  if (decision?.pricing && decision.pricing.value !== 'unknown' && decision.pricing.label.trim()) {
    const verifiedDate = formatEvidenceDate(decision.pricing.verifiedAt, nowMs)
    const recordDate = verifiedDate ? null : formatEvidenceDate(site.updatedAt, nowMs)
    return {
      key: 'freeQuota',
      label: '免费口径',
      status: 'verified',
      value: decision.pricing.label.trim(),
      source: '站点分面',
      updatedAt: verifiedDate ?? recordDate,
      timestampKind: verifiedDate ? 'verified' : recordDate ? 'record' : null,
    }
  }
  return missingCell('freeQuota', '免费口径')
}

function buildRegistrationCell(site: CompareDeskInputSite, nowMs: number): CompareEvidenceCell {
  const features = (site.facets?.feature ?? []).map((v) => v.trim().toLowerCase())
  if (features.includes('no_login')) {
    const updatedAt = formatEvidenceDate(site.updatedAt, nowMs)
    return {
      key: 'registration',
      label: '注册',
      status: 'verified',
      value: '免注册',
      source: '站点分面',
      updatedAt,
      timestampKind: updatedAt ? 'record' : null,
    }
  }
  return missingCell('registration', '注册')
}

function buildChineseSupportCell(
  site: CompareDeskInputSite,
  decision: SiteDecision | null,
  nowMs: number,
): CompareEvidenceCell {
  const fact = findVerifiedFact(decision, 'chineseSupport')
  if (fact && typeof fact.value === 'string' && fact.value.trim()) {
    const updatedAt = formatEvidenceDate(fact.verifiedAt, nowMs)
    return {
      key: 'chineseSupport',
      label: '中文',
      status: fact.stale ? 'caution' : 'verified',
      value: fact.value.trim(),
      source: '官网核验（tool-facts）',
      updatedAt,
      timestampKind: updatedAt ? 'verified' : null,
      ...(fact.stale ? { stale: true, note: '核验记录已超周期，请以官网最新说明为准' } : {}),
    }
  }
  const langs = (site.facets?.language ?? [])
    .map((v) => v.trim().toLowerCase())
    .filter((v) => Object.hasOwn(LANGUAGE_LABELS, v))
  if (langs.length > 0) {
    const labels = [...new Set(langs.map((v) => LANGUAGE_LABELS[v]!))]
    const updatedAt = formatEvidenceDate(site.updatedAt, nowMs)
    return {
      key: 'chineseSupport',
      label: '中文',
      status: 'verified',
      value: labels.join('、'),
      source: '站点分面',
      updatedAt,
      timestampKind: updatedAt ? 'record' : null,
    }
  }
  return missingCell('chineseSupport', '中文')
}

function buildAvailabilityCell(
  raw: CompareDeskRawSite,
  health: SiteHealthInput | undefined,
  nowMs: number,
): CompareEvidenceCell {
  const { site } = raw
  const healthState = siteHealthState(health)
  if (site.status === 'broken') {
    const checked = health?.lastCheckedAt
    const statusText =
      typeof health?.httpStatus === 'number' && health.httpStatus > 0
        ? `已失效（HTTP ${health.httpStatus}）`
        : '已失效'
    const updatedAt = formatEvidenceDate(checked ?? site.updatedAt, nowMs)
    return {
      key: 'availability',
      label: '存活',
      status: 'broken',
      value: statusText,
      source: checked ? '健康巡检' : '站点状态',
      updatedAt,
      timestampKind: updatedAt ? (checked ? 'checked' : 'record') : null,
    }
  }
  if (!healthState) {
    if (raw.dataSource === 'navigation-seed') {
      return missingCell('availability', '存活', {
        source: '种子快照（无实时存活数据）',
        note: '中枢不可达或未同步，已回退本地导航种子，无法判定当前是否失效',
      })
    }
    return missingCell('availability', '存活')
  }
  const updatedAt = formatEvidenceDate(health?.lastCheckedAt, nowMs)
  if (healthState.state === 'dead') {
    const codeText =
      typeof health?.httpStatus === 'number' && health.httpStatus > 0
        ? `已失效（HTTP ${health.httpStatus}）`
        : '已失效（连续巡检失败）'
    return {
      key: 'availability',
      label: '存活',
      status: 'broken',
      value: codeText,
      source: '健康巡检',
      updatedAt,
      timestampKind: updatedAt ? 'checked' : null,
    }
  }
  if (healthState.state === 'accessible') {
    const latency =
      typeof health?.latencyMs === 'number' && Number.isFinite(health.latencyMs) && health.latencyMs > 0
        ? `（${Math.round(health.latencyMs)}ms）`
        : ''
    return {
      key: 'availability',
      label: '存活',
      status: 'verified',
      value: `${healthState.label}${latency}`,
      source: '健康巡检',
      updatedAt,
      timestampKind: updatedAt ? 'checked' : null,
    }
  }
  return {
    key: 'availability',
    label: '存活',
    status: 'caution',
    value: healthState.label,
    source: '健康巡检',
    updatedAt,
    timestampKind: updatedAt ? 'checked' : null,
    ...(healthState.state === 'suspect-bot'
      ? { note: '目标站拒绝自动访问（反爬/限流），不等于站点失效' }
      : {}),
  }
}

function buildSubLinksCell(site: CompareDeskInputSite, nowMs: number): CompareEvidenceCell {
  const direct = directSubLinks(site.actions)
  if (direct.length > 0) {
    const updatedAt = formatEvidenceDate(site.updatedAt, nowMs)
    return {
      key: 'subLinksCount',
      label: '子站数',
      status: 'verified',
      value: `${direct.length} 个直达子站`,
      source: '站点子站入口',
      updatedAt,
      timestampKind: updatedAt ? 'record' : null,
    }
  }
  const host = rootSiteHost(site.url)
  if (host && Object.hasOwn(COMPARE_DESK_CURATED_SUBLINK_COUNTS, host)) {
    const count = COMPARE_DESK_CURATED_SUBLINK_COUNTS[host]!
    return {
      key: 'subLinksCount',
      label: '子站数',
      status: 'verified',
      value: `${count} 个子站种子`,
      source: '子站种子清单',
      updatedAt: null,
      timestampKind: null,
      note: '按域名匹配站内 ECOSYSTEM_MAP 子站种子（待与实时数据复核）',
    }
  }
  return missingCell('subLinksCount', '子站数')
}

function isCandidateBrokenOrHidden(candidate: { status?: string | null; health?: SiteHealthInput | null }): boolean {
  if (candidate.status === 'broken' || candidate.status === 'pending' || candidate.status === 'archived') {
    return true
  }
  return isDeadLinkHealth(siteHealthState(candidate.health))
}

function collectAlternatives(raw: CompareDeskRawSite, nowMs: number): CompareDeskAlternative[] {
  const selfId = raw.site.id.trim()
  const seen = new Set<string>([selfId])
  const out: CompareDeskAlternative[] = []

  const pushCandidate = (candidate: CompareDeskAlternative) => {
    if (seen.has(candidate.id)) return
    seen.add(candidate.id)
    out.push(candidate)
  }

  for (const rel of raw.relations) {
    if (rel.relationType !== 'alternative') continue
    const targetId = (rel.targetSiteId ?? '').trim()
    if (!targetId || seen.has(targetId)) continue
    // 真实 GET /api/sites/:id/relations 返回扁平形状（无嵌套 rel.site），
    // 状态与健康度一律以 loader 经 /api/sites/:targetId 实时补查的 relationTargets 为准。
    const resolvedTarget =
      raw.relationTargets && Object.hasOwn(raw.relationTargets, targetId)
        ? (raw.relationTargets[targetId] ?? null)
        : null
    if (resolvedTarget && isCandidateBrokenOrHidden(resolvedTarget)) continue
    const statusVerified = resolvedTarget?.status === 'active'
    const reachabilityVerified =
      statusVerified && hasUsableCarryoverTarget(resolvedTarget ? [resolvedTarget] : [], nowMs)
    const statusSource: CompareDeskAlternative['statusSource'] = statusVerified
      ? 'hub'
      : raw.dataSource === 'navigation-seed' || (resolvedTarget != null && !resolvedTarget.status)
        ? 'seed'
        : 'hub-unresolved'
    const slug = resolvedTarget?.slug ?? rel.targetSlug ?? null
    const targetUrl = resolvedTarget?.url || rel.targetUrl || ''
    pushCandidate({
      id: targetId,
      slug,
      title: resolvedTarget?.title || rel.targetTitle || targetId,
      url: targetUrl,
      detailPath: siteDetailPath({ id: resolvedTarget?.id || targetId, slug }),
      matchSource: '平替关系',
      note: rel.note ?? null,
      statusVerified,
      reachabilityVerified,
      statusSource,
    })
    if (out.length >= MAX_ALTERNATIVES_SHOWN) return out
  }

  const pushSiteList = (list: readonly CompareDeskInputSite[], matchSource: '同分类推荐' | '共享标签推荐') => {
    for (const candidate of list) {
      if (!candidate?.id || seen.has(candidate.id)) continue
      if (isCandidateBrokenOrHidden(candidate)) continue
      const statusVerified = candidate.status === 'active'
      pushCandidate({
        id: candidate.id,
        slug: candidate.slug ?? null,
        title: candidate.title,
        url: candidate.url,
        detailPath: siteDetailPath({ id: candidate.id, slug: candidate.slug }),
        matchSource,
        note: candidate.status ? null : '种子快照候选，未实时核验存活',
        statusVerified,
        reachabilityVerified: statusVerified && hasUsableCarryoverTarget([candidate], nowMs),
        statusSource: statusVerified ? 'hub' : 'seed',
      })
      if (out.length >= MAX_ALTERNATIVES_SHOWN) return true
    }
    return false
  }

  if (pushSiteList(raw.categorySites, '同分类推荐')) return out
  pushSiteList(raw.similarSites, '共享标签推荐')
  return out
}

function buildAlternativesCell(
  site: CompareDeskInputSite,
  alternatives: readonly CompareDeskAlternative[],
  nowMs: number,
): CompareEvidenceCell {
  if (alternatives.length === 0) return missingCell('alternatives', '平替')
  const sources = [...new Set(alternatives.map((a) => a.matchSource))]
  const shown = alternatives.slice(0, 3).map((a) => a.title).join('、')
  const suffix = alternatives.length > 3 ? ` 等 ${alternatives.length} 个` : ''
  const updatedAt = formatEvidenceDate(site.updatedAt, nowMs)
  return {
    key: 'alternatives',
    label: '平替',
    status: 'verified',
    value: `${shown}${suffix}`,
    source: sources.join(' / '),
    updatedAt,
    timestampKind: updatedAt ? 'record' : null,
  }
}

function buildBrokenNotice(
  site: CompareDeskInputSite,
  health: SiteHealthInput | undefined,
  alternatives: readonly CompareDeskAlternative[],
): CompareDeskBrokenNotice {
  const healthState = siteHealthState(health)
  const isBroken = site.status === 'broken' || isDeadLinkHealth(healthState)
  if (!isBroken) {
    return {
      isBroken: false,
      headline: '',
      reason: '',
      explanation: '',
      alternatives: [],
      waybackUrl: null,
    }
  }
  const notice = brokenSiteNotice({
    status: site.status,
    health,
    hasAlternatives: alternatives.length > 0,
    alternativesUsable: alternatives.some((a) => a.reachabilityVerified),
  })
  const reason =
    notice?.evidence ??
    (typeof health?.httpStatus === 'number' && health.httpStatus > 0
      ? `最近巡检返回 HTTP ${health.httpStatus}`
      : healthState?.state === 'dead'
        ? '连续巡检失败，已判定为失效'
        : '站内已标记为失效')
  const waybackUrl = buildDeadLinkWaybackUrl(site.url, site.createdAt) || null
  if (alternatives.length === 0) {
    return {
      isBroken: true,
      headline: `${site.title} 已失效`,
      reason,
      explanation: `触发原因：${reason}。站内暂无已收录的平替或同分类/标签候选，可先查看历史网页快照。`,
      alternatives: [],
      waybackUrl,
    }
  }
  const sources = [...new Set(alternatives.map((a) => a.matchSource))].join('、')
  const verifiedCount = alternatives.filter((a) => a.reachabilityVerified).length
  const seedUnverifiedCount = alternatives.filter((a) => !a.statusVerified && a.statusSource === 'seed').length
  const hubUnresolvedCount = alternatives.filter((a) => !a.statusVerified && a.statusSource !== 'seed').length
  const reachNote =
    verifiedCount > 0
      ? `其中 ${verifiedCount} 个平替在近 7 天内巡检可访问`
      : '所列平替暂缺近 7 天可达记录，请自行核实当前状态'
  const candidatePhrase =
    seedUnverifiedCount > 0 && hubUnresolvedCount > 0
      ? `匹配 ${alternatives.length} 个候选（含 ${seedUnverifiedCount} 个种子快照候选与 ${hubUnresolvedCount} 个目标状态待核验的候选，未实时核验存活/失效状态；${reachNote}）`
      : seedUnverifiedCount > 0
        ? `匹配 ${alternatives.length} 个候选（含 ${seedUnverifiedCount} 个种子快照候选，未实时核验存活/失效状态；${reachNote}）`
        : hubUnresolvedCount > 0
          ? `匹配 ${alternatives.length} 个候选（含 ${hubUnresolvedCount} 个目标状态待核验的候选，未实时核验存活/失效状态；${reachNote}）`
          : `匹配 ${alternatives.length} 个未失效候选（${reachNote}）`
  return {
    isBroken: true,
    headline: `${site.title} 已失效，已自动给出平替`,
    reason,
    explanation: `触发原因：${reason}。已自动从站内「${sources}」${candidatePhrase}。`,
    alternatives: [...alternatives],
    waybackUrl,
  }
}

/** 组装单站对比记录（纯函数，无打分、无推测、无赢家字段）。 */
export function buildCompareDeskSite(raw: CompareDeskRawSite, nowMs: number = Date.now()): CompareDeskSite {
  const health = effectiveHealth(raw.site, raw.decision)
  const alternatives = collectAlternatives(raw, nowMs)
  const slug = typeof raw.site.slug === 'string' && raw.site.slug.trim() ? raw.site.slug.trim() : null
  const statusKnown = raw.statusKnown ?? raw.dataSource === 'hub'
  return {
    id: raw.site.id,
    slug,
    canonicalRef: canonicalCompareSiteRef(raw.site),
    title: raw.site.title,
    url: raw.site.url,
    iconKey: raw.site.iconKey ?? null,
    detailPath: siteDetailPath({ id: raw.site.id, slug }),
    categoryTitle: raw.categoryTitle ?? null,
    dataSource: raw.dataSource,
    statusKnown,
    hubFallbackReason: raw.hubFallbackReason ?? null,
    cells: {
      freeQuota: buildFreeQuotaCell(raw.site, raw.decision, nowMs),
      registration: buildRegistrationCell(raw.site, nowMs),
      chineseSupport: buildChineseSupportCell(raw.site, raw.decision, nowMs),
      availability: buildAvailabilityCell(raw, health, nowMs),
      subLinksCount: buildSubLinksCell(raw.site, nowMs),
      alternatives: buildAlternativesCell(raw.site, alternatives, nowMs),
    },
    brokenNotice: buildBrokenNotice(raw.site, health, alternatives),
  }
}

/** 组装并排对照矩阵：仅标记值存在差异的行，不设排名或总分。 */
export function buildCompareDeskMatrix(sites: readonly CompareDeskSite[]): CompareDeskMatrix {
  const diffEntries = COMPARE_DESK_DIMENSIONS.map((dim) => {
    if (sites.length < 2) {
      return [dim.key, false] as const
    }
    const first = `${sites[0]!.cells[dim.key].status}::${sites[0]!.cells[dim.key].value}`
    const differs = sites.slice(1).some((s) => `${s.cells[dim.key].status}::${s.cells[dim.key].value}` !== first)
    return [dim.key, differs] as const
  })
  const diffByDimension = Object.fromEntries(diffEntries) as Record<CompareDeskDimensionKey, boolean>
  return {
    sites: [...sites],
    diffByDimension,
  }
}
