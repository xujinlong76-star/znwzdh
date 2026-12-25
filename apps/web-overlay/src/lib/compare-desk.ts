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

export const COMPARE_DESK_MIN_SITES = 2
export const COMPARE_DESK_MAX_SITES = 4
export const COMPARE_DESK_NO_EVIDENCE = '暂无证据'
export const COMPARE_DESK_QUERY_PARAM = 'sites'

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

export interface CompareEvidenceCell {
  key: CompareDeskDimensionKey
  label: string
  status: CompareEvidenceStatus
  value: string
  source: string
  /** YYYY-MM-DD（Asia/Shanghai）或 null；无真实时间戳时恒为 null */
  updatedAt: string | null
  stale?: boolean
  note?: string
}

export interface CompareDeskAlternative {
  id: string
  slug: string | null
  title: string
  url: string
  detailPath: string
  matchSource: '平替关系' | '同分类推荐' | '共享标签推荐'
  note: string | null
  /** 是否在 7 天新鲜窗内实测 active + accessible */
  reachabilityVerified: boolean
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
  site: HubSite
  decision: SiteDecision | null
  relations: HubSiteRelation[]
  similarSites: HubSite[]
  categorySites: HubSite[]
  categoryTitle?: string | null
  dataSource: 'hub' | 'navigation-seed'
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
  cells: Record<CompareDeskDimensionKey, CompareEvidenceCell>
  brokenNotice: CompareDeskBrokenNotice
}

export interface CompareDeskMatrix {
  sites: CompareDeskSite[]
  diffByDimension: Record<CompareDeskDimensionKey, boolean>
}

export interface CompareDeskSuggestion {
  ref: string
  id: string
  slug: string | null
  title: string
  url: string
  categoryTitle: string | null
}

export type CompareDeskValidation =
  | { ok: true; refs: string[] }
  | { ok: false; reason: 'too_few' | 'too_many'; refs: string[]; message: string }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MAX_REF_LENGTH = 200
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

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/** 逗号分隔的站点 id/slug 列表归一化：trim、过滤空值/控制字符/超长串、按原序去重。 */
export function parseCompareDeskRefs(raw: string | null | undefined): string[] {
  if (!raw) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(',')) {
    const token = part.trim()
    if (!token || token.length > MAX_REF_LENGTH || hasControlChar(token)) continue
    if (seen.has(token)) continue
    seen.add(token)
    out.push(token)
  }
  return out
}

/** 从路由 searchParams 解析对比目标：优先 sites，缺失时兼容旧 siteIds 参数。 */
export function resolveCompareDeskQuery(
  params: Record<string, string | string[] | undefined>,
): string[] {
  const firstValue = (raw: string | string[] | undefined): string | null => {
    if (typeof raw === 'string') return raw
    if (Array.isArray(raw)) return raw.join(',')
    return null
  }
  const primary = firstValue(params[COMPARE_DESK_QUERY_PARAM])
  if (primary && primary.trim()) return parseCompareDeskRefs(primary)
  const legacy = firstValue(params.siteIds)
  return parseCompareDeskRefs(legacy)
}

/** 2–4 站数量校验：去重后再判上下限。 */
export function validateCompareDeskRefs(refs: readonly string[]): CompareDeskValidation {
  const normalized = parseCompareDeskRefs(refs.join(','))
  if (normalized.length < COMPARE_DESK_MIN_SITES) {
    return {
      ok: false,
      reason: 'too_few',
      refs: normalized,
      message: `请选择 ${COMPARE_DESK_MIN_SITES}–${COMPARE_DESK_MAX_SITES} 个站点进行对比（当前已选 ${normalized.length} 个）。`,
    }
  }
  if (normalized.length > COMPARE_DESK_MAX_SITES) {
    return {
      ok: false,
      reason: 'too_many',
      refs: normalized,
      message: `一次最多对比 ${COMPARE_DESK_MAX_SITES} 个站点，请先移除多余站点。`,
    }
  }
  return { ok: true, refs: normalized }
}

/** 规范分享引用：有 slug 用 slug，缺失或空白退回 id。 */
export function canonicalCompareSiteRef(site: { id: string; slug?: string | null }): string {
  const slug = typeof site.slug === 'string' ? site.slug.trim() : ''
  return slug || site.id.trim()
}

/** 构造可分享 SSR URL（逐项 encodeURIComponent）；allowPartial 仅放行 1 站预填。 */
export function buildCompareDeskHref(
  refs: readonly string[],
  options?: { allowPartial?: boolean },
): string {
  const normalized = parseCompareDeskRefs(refs.join(','))
  if (normalized.length > COMPARE_DESK_MAX_SITES) {
    throw new Error(`一次最多对比 ${COMPARE_DESK_MAX_SITES} 个站点，请先移除多余站点。`)
  }
  if (options?.allowPartial) {
    if (normalized.length === 0) return '/compare/desk'
  } else {
    const validated = validateCompareDeskRefs(normalized)
    if (!validated.ok) throw new Error(validated.message)
  }
  return `/compare/desk?${COMPARE_DESK_QUERY_PARAM}=${normalized.map(encodeURIComponent).join(',')}`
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

function missingCell(key: CompareDeskDimensionKey, label: string, note?: string): CompareEvidenceCell {
  return {
    key,
    label,
    status: 'missing',
    value: COMPARE_DESK_NO_EVIDENCE,
    source: '站内暂无记录',
    updatedAt: null,
    ...(note ? { note } : {}),
  }
}

function effectiveHealth(site: HubSite, decision: SiteDecision | null): SiteHealthInput | undefined {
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
  site: HubSite,
  decision: SiteDecision | null,
  nowMs: number,
): CompareEvidenceCell {
  const freeFact = findVerifiedFact(decision, 'freeQuota')
  if (freeFact && typeof freeFact.value === 'string' && freeFact.value.trim()) {
    return {
      key: 'freeQuota',
      label: '免费口径',
      status: freeFact.stale ? 'caution' : 'verified',
      value: freeFact.value.trim(),
      source: '官网核验（tool-facts）',
      updatedAt: formatEvidenceDate(freeFact.verifiedAt, nowMs),
      ...(freeFact.stale ? { stale: true, note: '核验记录已超周期，请以官网最新说明为准' } : {}),
    }
  }
  const priceFact = findVerifiedFact(decision, 'startingPrice')
  const priceText = priceFact ? formatStartingPriceFact(priceFact.value) : null
  if (priceFact && priceText) {
    return {
      key: 'freeQuota',
      label: '免费口径',
      status: priceFact.stale ? 'caution' : 'verified',
      value: priceText,
      source: '官网核验（tool-facts）',
      updatedAt: formatEvidenceDate(priceFact.verifiedAt, nowMs),
      ...(priceFact.stale ? { stale: true, note: '核验记录已超周期，请以官网最新说明为准' } : {}),
    }
  }
  const facetPricing = (site.facets?.pricing ?? []).map((v) => v.trim().toLowerCase()).find(Boolean)
  if (facetPricing && Object.hasOwn(PRICING_LABELS, facetPricing)) {
    return {
      key: 'freeQuota',
      label: '免费口径',
      status: 'verified',
      value: PRICING_LABELS[facetPricing]!,
      source: '站点分面',
      updatedAt: formatEvidenceDate(site.updatedAt, nowMs),
    }
  }
  if (decision?.pricing && decision.pricing.value !== 'unknown' && decision.pricing.label.trim()) {
    return {
      key: 'freeQuota',
      label: '免费口径',
      status: 'verified',
      value: decision.pricing.label.trim(),
      source: '站点分面',
      updatedAt: formatEvidenceDate(decision.pricing.verifiedAt ?? site.updatedAt, nowMs),
    }
  }
  return missingCell('freeQuota', '免费口径')
}

function buildRegistrationCell(site: HubSite, nowMs: number): CompareEvidenceCell {
  const features = (site.facets?.feature ?? []).map((v) => v.trim().toLowerCase())
  if (features.includes('no_login')) {
    return {
      key: 'registration',
      label: '注册',
      status: 'verified',
      value: '免注册',
      source: '站点分面',
      updatedAt: formatEvidenceDate(site.updatedAt, nowMs),
    }
  }
  return missingCell('registration', '注册')
}

function buildChineseSupportCell(
  site: HubSite,
  decision: SiteDecision | null,
  nowMs: number,
): CompareEvidenceCell {
  const fact = findVerifiedFact(decision, 'chineseSupport')
  if (fact && typeof fact.value === 'string' && fact.value.trim()) {
    return {
      key: 'chineseSupport',
      label: '中文',
      status: fact.stale ? 'caution' : 'verified',
      value: fact.value.trim(),
      source: '官网核验（tool-facts）',
      updatedAt: formatEvidenceDate(fact.verifiedAt, nowMs),
      ...(fact.stale ? { stale: true, note: '核验记录已超周期，请以官网最新说明为准' } : {}),
    }
  }
  const langs = (site.facets?.language ?? [])
    .map((v) => v.trim().toLowerCase())
    .filter((v) => Object.hasOwn(LANGUAGE_LABELS, v))
  if (langs.length > 0) {
    const labels = [...new Set(langs.map((v) => LANGUAGE_LABELS[v]!))]
    return {
      key: 'chineseSupport',
      label: '中文',
      status: 'verified',
      value: labels.join('、'),
      source: '站点分面',
      updatedAt: formatEvidenceDate(site.updatedAt, nowMs),
    }
  }
  return missingCell('chineseSupport', '中文')
}

function buildAvailabilityCell(
  site: HubSite,
  health: SiteHealthInput | undefined,
  nowMs: number,
): CompareEvidenceCell {
  const healthState = siteHealthState(health)
  if (site.status === 'broken') {
    const checked = health?.lastCheckedAt
    const statusText =
      typeof health?.httpStatus === 'number' && health.httpStatus > 0
        ? `已失效（HTTP ${health.httpStatus}）`
        : '已失效'
    return {
      key: 'availability',
      label: '存活',
      status: 'broken',
      value: statusText,
      source: checked ? '健康巡检' : '站点状态',
      updatedAt: formatEvidenceDate(checked ?? site.updatedAt, nowMs),
    }
  }
  if (!healthState) {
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
    }
  }
  return {
    key: 'availability',
    label: '存活',
    status: 'caution',
    value: healthState.label,
    source: '健康巡检',
    updatedAt,
    ...(healthState.state === 'suspect-bot'
      ? { note: '目标站拒绝自动访问（反爬/限流），不等于站点失效' }
      : {}),
  }
}

function buildSubLinksCell(site: HubSite, nowMs: number): CompareEvidenceCell {
  const direct = directSubLinks(site.actions)
  if (direct.length > 0) {
    return {
      key: 'subLinksCount',
      label: '子站数',
      status: 'verified',
      value: `${direct.length} 个直达子站`,
      source: '站点子站入口',
      updatedAt: formatEvidenceDate(site.updatedAt, nowMs),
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
    if (rel.site && isCandidateBrokenOrHidden(rel.site)) continue
    const slug = rel.targetSlug ?? rel.site?.slug ?? null
    const targetUrl = rel.targetUrl || rel.site?.url || ''
    pushCandidate({
      id: targetId,
      slug,
      title: rel.targetTitle || rel.site?.title || targetId,
      url: targetUrl,
      detailPath: siteDetailPath({ id: targetId, slug }),
      matchSource: '平替关系',
      note: rel.note ?? null,
      reachabilityVerified: hasUsableCarryoverTarget(rel.site ? [rel.site] : [], nowMs),
    })
    if (out.length >= MAX_ALTERNATIVES_SHOWN) return out
  }

  const pushSiteList = (list: readonly HubSite[], matchSource: '同分类推荐' | '共享标签推荐') => {
    for (const candidate of list) {
      if (!candidate?.id || seen.has(candidate.id)) continue
      if (isCandidateBrokenOrHidden(candidate)) continue
      pushCandidate({
        id: candidate.id,
        slug: candidate.slug ?? null,
        title: candidate.title,
        url: candidate.url,
        detailPath: siteDetailPath({ id: candidate.id, slug: candidate.slug }),
        matchSource,
        note: null,
        reachabilityVerified: hasUsableCarryoverTarget([candidate], nowMs),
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
  site: HubSite,
  alternatives: readonly CompareDeskAlternative[],
  nowMs: number,
): CompareEvidenceCell {
  if (alternatives.length === 0) return missingCell('alternatives', '平替')
  const sources = [...new Set(alternatives.map((a) => a.matchSource))]
  const shown = alternatives.slice(0, 3).map((a) => a.title).join('、')
  const suffix = alternatives.length > 3 ? ` 等 ${alternatives.length} 个` : ''
  return {
    key: 'alternatives',
    label: '平替',
    status: 'verified',
    value: `${shown}${suffix}`,
    source: sources.join(' / '),
    updatedAt: formatEvidenceDate(site.updatedAt, nowMs),
  }
}

function buildBrokenNotice(
  site: HubSite,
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
  const reachNote =
    verifiedCount > 0
      ? `其中 ${verifiedCount} 个平替在近 7 天内巡检可访问`
      : '所列平替暂缺近 7 天可达记录，请自行核实当前状态'
  return {
    isBroken: true,
    headline: `${site.title} 已失效，已自动给出平替`,
    reason,
    explanation: `触发原因：${reason}。已自动从站内「${sources}」匹配 ${alternatives.length} 个未失效候选（${reachNote}）。`,
    alternatives: [...alternatives],
    waybackUrl,
  }
}

/** 组装单站对比记录（纯函数，无打分、无推测、无赢家字段）。 */
export function buildCompareDeskSite(raw: CompareDeskRawSite, nowMs: number = Date.now()): CompareDeskSite {
  const health = effectiveHealth(raw.site, raw.decision)
  const alternatives = collectAlternatives(raw, nowMs)
  const slug = typeof raw.site.slug === 'string' && raw.site.slug.trim() ? raw.site.slug.trim() : null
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
    cells: {
      freeQuota: buildFreeQuotaCell(raw.site, raw.decision, nowMs),
      registration: buildRegistrationCell(raw.site, nowMs),
      chineseSupport: buildChineseSupportCell(raw.site, raw.decision, nowMs),
      availability: buildAvailabilityCell(raw.site, health, nowMs),
      subLinksCount: buildSubLinksCell(raw.site, nowMs),
      alternatives: buildAlternativesCell(raw.site, alternatives, nowMs),
    },
    brokenNotice: buildBrokenNotice(raw.site, health, alternatives),
  }
}

/** 组装并排对照矩阵：仅标记值存在差异的行，不设排名或总分。 */
export function buildCompareDeskMatrix(sites: readonly CompareDeskSite[]): CompareDeskMatrix {
  const diffByDimension = {} as Record<CompareDeskDimensionKey, boolean>
  for (const dim of COMPARE_DESK_DIMENSIONS) {
    if (sites.length < 2) {
      diffByDimension[dim.key] = false
      continue
    }
    const first = `${sites[0]!.cells[dim.key].status}::${sites[0]!.cells[dim.key].value}`
    diffByDimension[dim.key] = sites.slice(1).some((s) => `${s.cells[dim.key].status}::${s.cells[dim.key].value}` !== first)
  }
  return {
    sites: [...sites],
    diffByDimension,
  }
}
