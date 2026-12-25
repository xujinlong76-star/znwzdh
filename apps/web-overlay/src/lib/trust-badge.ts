/**
 * 信任徽标纯逻辑（2026-12-21 · 豆包单7/单8 冻结口径）。
 *
 * 严格约束：
 * - 只认真实可复核的存活（T1）与多源知名度（T3）及逐字段核验（detail）证据；
 * - 无证据 / 未巡检 / 过期 / T0_no_evidence / 反爬不可判定（403/429/202）
 *   一律不输出任何正向徽标（也不输出灰色「可信」占位）；
 * - 豆包单7/单8 复核发现的三处 star 增速异常仓库只作**内部异常标记**
 *   （internalAnomalyFlag），绝不对外发放 T3 徽标，也不对外定性或羞辱；
 * - 禁止假评分、假星级、假热度、阈值启发式对外定性。
 */

export type TrustBadgeKind = 'alive' | 'popularity' | 'verified-facts'

export interface TrustBadgeItem {
  kind: TrustBadgeKind
  label: string
  /** 仅悬浮/读屏展示的真实依据与数据日期 */
  title: string
  /** 视觉强调档位：ok=实证正向，neutral=中性事实 */
  tone: 'ok' | 'neutral'
}

export interface TrustBadgeInput {
  url?: string | null
  health?: {
    ok?: boolean | null
    httpStatus?: number | null
    trend?: 'stable' | 'flaky' | 'down' | null
    freshness?: 'fresh' | 'stale' | 'unchecked'
    lastCheckedAt?: number | null
  } | null
  popularity?: {
    tier?: string | null
    bandLabel?: string | null
    dataDate?: string | null
    stale?: boolean | null
  } | null
  verifiedFactCount?: number
  /** true = 详情页展示（含核验字段计数）；false = 卡片紧凑档 */
  includeFactsCount?: boolean
  /** true = 卡片紧凑档（T1仅收stable、T3仅收T1..T5且用短标签、不渲染T6/单次灰标） */
  compact?: boolean
}

/**
 * 豆包单7/单8 复核的 3 处异常增速仓库（只作内部标记，禁止发 T3 徽标，禁止对外定性）。
 * 取证日期：2026-12-21（evidence/trust-badge2-1221.md）。
 */
const INTERNAL_STAR_ANOMALY_REPOS: readonly string[] = [
  'github.com/farion1231/cc-switch',
  'github.com/thedotmack/claude-mem',
  'github.com/deepseek-ai/deepseek-harness',
]

function normalizeRepoKey(url?: string | null): string {
  const raw = (url ?? '').trim()
  if (!raw) return ''
  try {
    const u = new URL(raw)
    const host = u.hostname.toLowerCase().replace(/^www\./, '')
    const path = u.pathname.toLowerCase().replace(/\.git$/, '').replace(/\/+$/, '')
    return `${host}${path}`
  } catch {
    return raw.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\.git$/, '').replace(/\/+$/, '')
  }
}

/** 内部异常标记（仅内部判断用，绝不渲染成对外指控文案） */
export function isInternalTrustAnomalyRepo(url?: string | null): boolean {
  const key = normalizeRepoKey(url)
  if (!key) return false
  return INTERNAL_STAR_ANOMALY_REPOS.some((repo) => key === repo || key.startsWith(`${repo}/`))
}

function isNonAliveHttpStatus(httpStatus?: number | null): boolean {
  if (typeof httpStatus !== 'number' || !Number.isFinite(httpStatus)) return false
  return httpStatus === 401 || httpStatus === 403 || httpStatus === 429 || httpStatus === 404 || httpStatus === 410 || httpStatus === 451 || (httpStatus >= 500 && httpStatus <= 599)
}

function isValidBadgeDate(value?: string | null): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export interface ServerTrustBadgeLike {
  kind: string
  label: string
  evidence: string
}

export interface ServerTrustBadgeFilterContext {
  url?: string | null
  status?: string | null
  health?: {
    ok?: boolean | null
    httpStatus?: number | null
    freshness?: 'fresh' | 'stale' | 'unchecked'
    lastCheckedAt?: number | null
  } | null
  popularity?: {
    tier?: string | null
    dataDate?: string | null
    stale?: boolean | null
  } | null
  toolFacts?: {
    fields?: Array<{
      status: string
      verifiedAt: string | null
      sourceUrl?: string | null
      stale: boolean
    }>
  } | null
  favoritesCount?: number
}

const SERVER_POPULARITY_BADGE_TIERS = new Set(['T1_top100', 'T2_top1k', 'T3_top10k', 'T4_top100k', 'T5_top1m'])

/** 过滤服务端 trustBadges：拦截异常仓、broken/stale/反爬、无证据与非法日期字段（纵深防御）。 */
export function filterServerTrustBadges(
  badges: ServerTrustBadgeLike[] | null | undefined,
  ctx: ServerTrustBadgeFilterContext,
): ServerTrustBadgeLike[] {
  if (!Array.isArray(badges) || badges.length === 0) return []
  const anomaly = isInternalTrustAnomalyRepo(ctx.url)
  const h = ctx.health
  const aliveFresh =
    ctx.status !== 'broken' &&
    Boolean(h) &&
    h?.ok === true &&
    h?.freshness === 'fresh' &&
    typeof h?.lastCheckedAt === 'number' &&
    Number.isFinite(h.lastCheckedAt) &&
    h.lastCheckedAt > 0 &&
    !isNonAliveHttpStatus(h?.httpStatus)
  const freshVerifiedCount = Array.isArray(ctx.toolFacts?.fields)
    ? ctx.toolFacts!.fields.filter(
        (f) => f.status === 'verified' && !f.stale && isValidBadgeDate(f.verifiedAt) && (!('sourceUrl' in f) || f.sourceUrl === undefined || (typeof f.sourceUrl === 'string' && f.sourceUrl.startsWith('https://'))),
      ).length
    : null
  return badges.filter((b) => {
    if (!b || !b.kind?.trim() || !b.label?.trim() || !b.evidence?.trim()) return false
    if (b.kind === 'health_fresh' || b.kind === 'health_stable') return aliveFresh
    if (b.kind === 'popularity') {
      if (anomaly) return false
      const p = ctx.popularity
      if (p && (p.stale === true || !p.dataDate?.trim() || !SERVER_POPULARITY_BADGE_TIERS.has(p.tier ?? ''))) return false
      return true
    }
    if (b.kind === 'verified_facts' && freshVerifiedCount !== null) return freshVerifiedCount > 0
    if (b.kind === 'favorites' && typeof ctx.favoritesCount === 'number') return ctx.favoritesCount > 0
    return true
  })
}

function formatCheckedDate(ms?: number | null): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null
  try {
    return new Date(ms).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })
  } catch {
    return null
  }
}

const CARD_POPULARITY_SHORT_LABELS: Readonly<Record<string, string>> = {
  T1_top100: 'Top 100 档',
  T2_top1k: 'Top 1千 档',
  T3_top10k: 'Top 1万 档',
  T4_top100k: 'Top 10万 档',
  T5_top1m: 'Top 100万 档',
}

/**
 * 解析可对外展示的真实信任徽标列表。
 * 无真实正向证据时返回空数组（调用方必须不渲染任何占位节点）。
 */
export function resolveTrustBadges(input: TrustBadgeInput): TrustBadgeItem[] {
  const out: TrustBadgeItem[] = []
  const anomaly = isInternalTrustAnomalyRepo(input.url)
  const compact = input.compact === true

  // T1 存活证据：仅当最新巡检 ok === true、有合法巡检时间戳且未过期（stale/unchecked/缺日期一律不发正向标，禁假绿）
  const h = input.health
  const hasCheckedAt =
    typeof h?.lastCheckedAt === 'number' &&
    Number.isFinite(h.lastCheckedAt) &&
    h.lastCheckedAt > 0
  if (h && h.ok === true && hasCheckedAt && !isNonAliveHttpStatus(h.httpStatus) && h.freshness !== 'stale' && h.freshness !== 'unchecked') {
    const dateText = formatCheckedDate(h.lastCheckedAt)
    const dateSuffix = dateText ? `（最近巡检 ${dateText}）` : ''
    if (h.trend === 'stable') {
      out.push({
        kind: 'alive',
        label: '稳定可达',
        title: `连续巡检可达${dateSuffix}`,
        tone: 'ok',
      })
    } else if (!compact && h.trend !== 'down' && h.trend !== 'flaky') {
      out.push({
        kind: 'alive',
        label: '可访问',
        title: `最近一次巡检可访问${dateSuffix}`,
        tone: 'neutral',
      })
    }
  }

  // T3 知名度证据：三仓内部异常标记一律拦截不发徽标；T0 / stale / 缺日期一律不发
  // 卡片紧凑档额外收紧：只发 T1_top100..T5_top1m（长尾 T6_beyond1m 不占卡面），文案取短档
  const p = input.popularity
  if (
    !anomaly &&
    p &&
    p.tier &&
    p.tier !== 'T0_no_evidence' &&
    p.stale !== true &&
    typeof p.bandLabel === 'string' &&
    p.bandLabel.trim().length > 0 &&
    typeof p.dataDate === 'string' &&
    p.dataDate.trim().length > 0
  ) {
    const compactLabel = compact ? CARD_POPULARITY_SHORT_LABELS[p.tier] : undefined
    if (!compact || compactLabel) {
      const fullBand = p.bandLabel.trim()
      out.push({
        kind: 'popularity',
        label: compactLabel ?? fullBand,
        title: `${fullBand} · 多源公开排名合成 · 数据 ${p.dataDate.trim()} · 非访问量估算`,
        tone: 'ok',
      })
    }
  }

  // 详情页核验深度：仅在有真实已核验且未过期字段时展示
  if (
    input.includeFactsCount &&
    typeof input.verifiedFactCount === 'number' &&
    input.verifiedFactCount > 0
  ) {
    out.push({
      kind: 'verified-facts',
      label: `已核验 ${Math.floor(input.verifiedFactCount)} 项`,
      title: '官方页面逐字段核验（未过期）',
      tone: 'ok',
    })
  }

  return out
}
