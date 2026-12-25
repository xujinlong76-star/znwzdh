/**
 * 详情页决策五件套的纯逻辑（U-4/U-8）：把中枢决策数据
 * （GET /api/sites/:id/decision）翻成首屏文案。
 *
 * 红线（与 site-decision.ts 服务端同口径）：每一句都指得回真实字段——
 * 价格只报 facets.pricing 受控档位、名次只报真实计算值、适合谁只拼
 * 真实标签/分类/平台、FAQ 答案只用字段值。字段缺失一律明说
 * 「暂无…」，绝不猜测、不写营销话术。
 */
import { readSessionRaw, removeSessionRaw } from './browser-storage'
import { clampRank, rankPercentile } from './site-counts'

export interface SiteToolFactField {
  field: string
  status: 'verified' | 'pending' | 'unavailable'
  value: unknown
  verifiedAt: string | null
  sourceUrl: string | null
  note: string | null
  stale: boolean
}

export interface SiteToolFacts {
  level: 'deep' | 'basic' | 'unverified'
  fields: SiteToolFactField[]
}

export interface SiteDecision {
  pricing: {
    value: string
    label: string
    /** 服务端明示：站内分面标注无逐条核验日期时为 null */
    verifiedAt?: number | null
    basis?: string
  } | null
  categoryRank: { rank: number; total: number; percentile: number | null } | null
  favoritesCount: number
  health: {
    ok: boolean | null
    httpStatus: number | null
    latencyMs: number | null
    lastCheckedAt: number | null
    checks: number
    okRate: number | null
    trend: 'stable' | 'flaky' | 'down' | null
    /** 服务端新鲜度分级（7 天 SLA）；旧响应可能缺失 */
    freshness?: 'fresh' | 'stale' | 'unchecked'
    checkedAgeMs?: number | null
  }
  screenshotKey: string | null
  visitCount: number
  /** 逐字段核验事实（战略轮次8）；无核验记录为 null/缺失，前端不渲染核验区 */
  toolFacts?: SiteToolFacts | null
  /** 全网知名度档位（战略轮次14）；未命中为 null/缺失，不渲染人气行 */
  popularity?: {
    tier: string
    bandLabel: string
    dataDate: string
    stale: boolean
    basis: string
    sourceKind?: 'composite' | 'manual' | 'no_evidence'
  } | null
  /** 信任徽标（服务端真实信号派生）；缺失/空数组不渲染，绝不凑数 */
  trustBadges?: Array<{ kind: string; label: string; evidence: string }>
}

/**
 * 全网知名度文案（战略轮次14）：只报五源合成排名档位与数据日期，
 * 明示非访问量估算；无公开证据不贬低工具，过期降级提示。
 * 无数据回 null（不渲染），绝不编造人气。
 */
export function popularityDisplay(
  popularity: SiteDecision['popularity'],
): { value: string; sub: string } | null {
  if (!popularity || !popularity.bandLabel || !popularity.dataDate) return null
  const sub =
    popularity.tier === 'T0_no_evidence' || popularity.sourceKind === 'no_evidence'
      ? `五源公开排名合成 · 数据 ${popularity.dataDate} · 无证据不代表不好用`
      : popularity.sourceKind === 'manual'
        ? `站内人工校核排名档位（含子站降权/App保底） · 数据 ${popularity.dataDate} · 非访问量估算`
        : `Tranco/Majestic/Umbrella/CrUX/CommonCrawl 五源合成 · 数据 ${popularity.dataDate} · 非访问量估算`
  return {
    value: popularity.bandLabel,
    sub: popularity.stale ? `${sub} · 数据已过期，仅供参考` : sub,
  }
}

function isValidIsoDate(value: string | null | undefined): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** 核验字段中文标签（与 core tool-facts 七字段同口径） */
export const TOOL_FACT_LABELS: Record<string, string> = {
  pricingModel: '付费模式',
  freeQuota: '免费额度',
  startingPrice: '起步价',
  cnAvailability: '国内可用性',
  commercialUse: '商用授权',
  chineseSupport: '中文支持',
  watermarkExport: '水印与导出',
}

const COMMERCIAL_USE_LABELS: Record<string, string> = {
  allowed: '可商用（须合官方条款）',
  paid_only: '付费后可商用',
  not_allowed: '不可商用',
  separate_license: '需单独授权',
  undeclared: '官网未声明',
}

const CN_AVAILABILITY_LABELS: Record<string, string> = {
  direct: '国内可直连',
  needs_proxy: '需特殊网络环境',
  blocked: '国内不可用',
  unknown: '官网未声明',
}

export interface ToolFactRow {
  field: string
  label: string
  /** 展示值；pending/unavailable 恒为「待核验」，绝不填猜测值 */
  valueText: string
  verified: boolean
  stale: boolean
  verifiedAt: string | null
  sourceUrl: string | null
  note: string | null
}

function toolFactValueText(field: string, value: unknown): string {
  if (field === 'startingPrice' && value && typeof value === 'object') {
    const price = value as { amountMinor?: unknown; currency?: unknown; period?: unknown; basis?: unknown }
    const amount = typeof price.amountMinor === 'number' ? price.amountMinor / 100 : null
    const currency = typeof price.currency === 'string' ? price.currency : ''
    const period = price.period === 'month' ? '/月' : price.period === 'year' ? '/年' : ''
    const basis = typeof price.basis === 'string' && price.basis ? `（${price.basis}）` : ''
    if (amount !== null && currency) return `${currency} ${amount}${period} 起${basis}`
    return '待核验'
  }
  if (typeof value === 'string') {
    if (field === 'commercialUse') return COMMERCIAL_USE_LABELS[value] ?? value
    if (field === 'cnAvailability') return CN_AVAILABILITY_LABELS[value] ?? value
    return value
  }
  return '待核验'
}

/**
 * 核验事实展示行：只翻服务端信封，不补值。verified 给值+核验日期+来源，
 * pending/unavailable 明示「待核验」，stale 标过期降级。无记录回空数组。
 */
export function toolFactRows(toolFacts: SiteToolFacts | null | undefined): ToolFactRow[] {
  if (!toolFacts || !Array.isArray(toolFacts.fields)) return []
  return toolFacts.fields.map((fact) => {
    const validDate = isValidIsoDate(fact.verifiedAt)
    const verified = fact.status === 'verified' && validDate
    return {
      field: fact.field,
      label: TOOL_FACT_LABELS[fact.field] ?? fact.field,
      valueText: verified ? toolFactValueText(fact.field, fact.value) : '待核验',
      verified,
      stale: Boolean(fact.stale) || (fact.status === 'verified' && !validDate),
      verifiedAt: validDate ? fact.verifiedAt : null,
      sourceUrl: fact.sourceUrl ?? null,
      note: fact.note ?? null,
    }
  })
}

/** 价格格：有档位显示档位，未标注明说 */
export function pricingDisplay(pricing: SiteDecision['pricing']): { label: string; known: boolean } {
  if (!pricing) return { label: '暂无价格信息', known: false }
  return { label: pricing.label, known: true }
}

/** 付费模式受控词标签（与 core CONTROLLED_FACETS.pricing 同口径；unknown 不入表=未标注） */
export const PRICING_LABELS: Record<string, string> = {
  free: '完全免费',
  freemium: '免费增值',
  paid: '商业付费',
  open_source: '开源免费',
}

/** 从站点 facets 取价格展示（列表卡与详情同口径） */
export function pricingDisplayOfFacets(
  facets: Record<string, string[]> | undefined,
): { label: string; known: boolean } {
  const value = (facets?.pricing?.[0] ?? '').trim().toLowerCase()
  const label = Object.hasOwn(PRICING_LABELS, value) ? PRICING_LABELS[value] : undefined
  return label ? { label, known: true } : { label: '暂无价格信息', known: false }
}

export interface RankableSite {
  id: string
  categoryId: string
  sort?: number
  weight?: number
  trendScore?: number
}

/**
 * 分类内名次（与中枢 categoryRankOf 同口径）：同分类内按
 * （sort ASC, weight DESC, trend_score DESC, id ASC）排序——即公开列表
 * 的展示顺序（旧本地公式漏 weight，与详情页名次不一致）。
 * 目录页服务端已有全量清单，直接本地算，零额外请求。
 */
export function computeCategoryRanks(
  sites: RankableSite[],
): Map<string, { rank: number; total: number }> {
  const byCategory = new Map<string, RankableSite[]>()
  for (const s of sites) {
    const list = byCategory.get(s.categoryId) ?? []
    list.push(s)
    byCategory.set(s.categoryId, list)
  }
  const out = new Map<string, { rank: number; total: number }>()
  for (const list of byCategory.values()) {
    const sorted = [...list].sort(
      (a, b) =>
        (a.sort ?? 0) - (b.sort ?? 0) ||
        (b.weight ?? 0) - (a.weight ?? 0) ||
        (b.trendScore ?? 0) - (a.trendScore ?? 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    sorted.forEach((s, i) => out.set(s.id, { rank: i + 1, total: sorted.length }))
  }
  return out
}

/** 名次格：名次+总数；分位只在服务端给了（total>=10）时才拼 */
export function rankDisplay(
  rank: SiteDecision['categoryRank'],
): { text: string; percentileText: string | null } | null {
  // 排名不超总量：集合错位时钳制 rank 并按唯一公式重算分位。
  const clamped = clampRank(rank)
  if (!clamped) return null
  // A-11：名次是编辑排序（sort/weight/trend_score）位置，不是受欢迎度竞赛；
  // 文案用「排序第 X 位」并标明口径，不用「超过 X%」的竞赛措辞。
  const base = `本分类排序第 ${clamped.rank} 位 · 共 ${clamped.total} 站`
  const percentile = rankPercentile(clamped.rank, clamped.total)
  if (percentile === null) return { text: base, percentileText: null }
  const pct = `排在 ${percentile.toFixed(1)}% 的站点之前（编辑排序）`
  return { text: `${base} · ${pct}`, percentileText: pct }
}

/** 巡检趋势文案：历史不足（trend=null）不报趋势，只报当前状态由调用方处理。
 * 趋势词必须看最新一次结果：最新成功却报「持续不可达」、最新失败却报
 * 「稳定可达」，都会与同屏的当前状态自相矛盾。最新结果为准，历史只作背景。 */
export function trendDisplay(health: SiteDecision['health']): string | null {
  if (health.trend === null || health.okRate === null) return null
  const rate = Math.round(health.okRate * 100)
  // 并集口径（A-11 × 健康口径统一）：趋势词必须与最近一次巡检结果一致——
  // ok=true 时报「持续不可达」、ok=false 时报「稳定可达」都会与同屏当前状态
  // 自相矛盾；历史背景与最近结果都说清（历史可达率低+最近已恢复 /
  // 此前稳定+最近一次异常），不露裸「稳定可达」误导当前状态。
  const isStale = health.freshness === 'stale'
  const word =
    health.trend === 'flaky'
      ? '时好时坏'
      : health.trend === 'down'
        ? health.ok === true
          ? '历史可达率低，最近已恢复'
          : '持续不可达'
        : health.ok === false
          ? '此前稳定，最近一次异常'
          : isStale
            ? '历史可达率较高（巡检已过期）'
            : '稳定可达'
  return `近 ${health.checks} 次巡检 ${rate}% 可达 · ${word}${isStale && health.trend !== 'stable' ? '（巡检已过期）' : ''}`
}

/**
 * 「适合谁」一句话：只拼真实标签（最多 2 个）/ 分类 / 平台。
 * 三者全缺时明说信息不足——宁可不答，不编人群画像。
 */
export function buildSuitabilityLine(input: {
  tags: string[]
  categoryTitle: string | null
  platformLabels: string[]
}): string {
  const tags = input.tags.map((t) => t.trim()).filter(Boolean).slice(0, 2)
  const category = (input.categoryTitle ?? '').trim()
  const platforms = input.platformLabels.map((p) => p.trim()).filter(Boolean)

  if (tags.length > 0) {
    const tagPart = tags.map((t) => `「${t}」`).join('、')
    const catPart = category ? `，归在「${category}」分类` : ''
    const platPart = platforms.length > 0 ? `，支持 ${platforms.join('、')}` : ''
    return `适合关注 ${tagPart} 的用户${catPart}${platPart}`
  }
  if (category) {
    const platPart = platforms.length > 0 ? `，支持 ${platforms.join('、')}` : ''
    return `适合需要「${category}」类工具的用户${platPart}`
  }
  if (platforms.length > 0) {
    return `可在 ${platforms.join('、')} 使用`
  }
  return '暂无足够信息判断适合人群'
}

export interface DecisionFaqItem {
  q: string
  a: string
}

/** 平台分面受控词标签（与 core CONTROLLED_FACETS.platform 同口径） */
export const PLATFORM_LABELS: Record<string, string> = {
  web: 'Web 网页端',
  ios: 'iOS / iPadOS',
  android: 'Android',
  macos: 'macOS',
  windows: 'Windows',
  linux: 'Linux',
  extension: '浏览器插件',
}

/** 从站点 facets 取平台标签（未知值原样保留，不猜） */
export function platformLabelsOf(facets: Record<string, string[]> | undefined): string[] {
  const values = facets?.platform ?? []
  return values.map((v) => {
    const k = v.trim().toLowerCase()
    return (Object.hasOwn(PLATFORM_LABELS, k) ? PLATFORM_LABELS[k] : undefined) ?? v
  })
}

/** FAQ 脏输入过滤：占位符/待核/TODO 字样绝不进问答（模板未绑定字段的残留） */
const FAQ_DIRTY_RE = /[{}]|待核|TODO|placeholder/i
function cleanFaqText(value: string | null | undefined): string | null {
  const v = (value ?? '').trim()
  return v && !FAQ_DIRTY_RE.test(v) ? v : null
}
function cleanFaqList(values: string[] | undefined, cap: number): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of values ?? []) {
    const v = cleanFaqText(raw)
    if (v && !seen.has(v)) {
      seen.add(v)
      out.push(v)
      if (out.length >= cap) break
    }
  }
  return out
}

export interface DecisionFaqInput {
  title: string
  alternativeTitles?: string[]
  /** 官网 URL（入口/域名问的数据源；非法或含占位符时该问不生成） */
  url?: string | null
  /** 子站/常用入口名单（actions 标签；无数据该问不生成） */
  subLinkTitles?: string[]
  categoryTitle?: string | null
  categorySlug?: string | null
  /** 站点状态（broken 态 FAQ 与 JSON-LD 不得报「可正常打开/稳定可达」） */
  siteStatus?: string | null
  /** 站点分面（免注册/平台/语言/国内可达问的数据源；未标注不反推） */
  facets?: Record<string, string[]>
}

const LANGUAGE_LABELS: Record<string, string> = {
  zh: '中文友好（具备原生或完整中文界面与文档）',
  en: '主要界面或社区为英文',
  multilingual: '多国语言（支持包括中文、英文在内的多语言切换）',
}

/**
 * 决策 FAQ：三问固定（收费/可用性/热度），有真实平替关系时加平替问；
 * PR-A 扩问（2026-12-24，千问 FAQ 模板落地）：保留模板问句（官网入口/
 * 子站/免注册/国内可达/商用/平台/语言/分类），答案只由真实字段拼出
 * （url 域名、actions 名单、facets 受控标注、已核验 toolFacts），
 * 无数据源的问整问不生成，绝不留占位符/待核/编造金额排名；
 * 总数封顶 7 问。这是「决策正文」的问答形态——不写无依据的优缺点，
 * 不引用站外评价，平替未核验维度不下结论，只给名单与核验提醒。
 */
export function buildDecisionFaq(
  decision: SiteDecision,
  input: DecisionFaqInput,
): DecisionFaqItem[] {
  const title = input.title
  const pricing = pricingDisplay(decision.pricing)
  const factRows = toolFactRows(decision.toolFacts)
  const verifiedFact = (field: string) =>
    factRows.find((row) => row.field === field && row.verified && !row.stale)
  const startingPrice = verifiedFact('startingPrice')
  const freeQuota = verifiedFact('freeQuota')
  const factParts: string[] = []
  if (startingPrice) factParts.push(`起步价 ${startingPrice.valueText}`)
  if (freeQuota) factParts.push(`免费额度：${freeQuota.valueText}`)
  const factSuffix = factParts.length
    ? `本站已核验（${(startingPrice ?? freeQuota)!.verifiedAt ?? '日期见详情'}，据官网）：${factParts.join('；')}。`
    : ''
  const priceAnswer = pricing.known
    ? `本站的付费模式标注为「${pricing.label}」。${factSuffix}具体套餐与价格请以官网定价页为准。`
    : `本站暂无价格信息：付费模式尚未核实标注。${factSuffix}请以官网定价页为准。`

  const h = decision.health
  let healthAnswer: string
  const isBotBlocked = h.httpStatus === 401 || h.httpStatus === 403 || h.httpStatus === 429
  if (input.siteStatus === 'broken') {
    healthAnswer = '本站已被标记为失效，原站链接可能无法打开；可参考下方平替与同类站点或历史网页快照。'
  } else if (h.ok === null || !h.lastCheckedAt || h.freshness === 'unchecked') {
    healthAnswer = '本站尚未巡检，暂时没有可达性记录。'
  } else if (isBotBlocked) {
    healthAnswer = `最近一次巡检遇到反爬或访问限制（HTTP ${h.httpStatus}），不代表站点已失效，请点击官网链接自测。${h.freshness === 'stale' ? '（巡检已过期，仅供参考。）' : ''}`
  } else if (h.freshness === 'stale') {
    const trend = trendDisplay(h)
    healthAnswer = `最近一次巡检已过期（结果仅供参考）${h.httpStatus ? `，上次状态码 HTTP ${h.httpStatus}` : ''}。${trend ? `${trend}。` : '请点击官网链接核实当前状态。'}`
  } else if (h.ok) {
    const trend = trendDisplay(h)
    healthAnswer =
      `最近一次巡检可正常打开${h.httpStatus ? `（HTTP ${h.httpStatus}）` : ''}` +
      `${h.latencyMs !== null ? `，响应约 ${Math.round(h.latencyMs)}ms` : ''}。` +
      (trend ? `${trend}。` : '')
  } else {
    const trend = trendDisplay(h)
    healthAnswer =
      `最近一次巡检未能正常打开${h.httpStatus ? `（HTTP ${h.httpStatus}）` : ''}。` +
      (trend ? `${trend}。` : '建议稍后再试，或看看下方同类替代站点。')
  }

  const rank = rankDisplay(decision.categoryRank)
  const heatParts: string[] = []
  if (rank) heatParts.push(rank.text)
  heatParts.push(
    decision.favoritesCount > 0 ? `已被 ${decision.favoritesCount} 位用户收藏` : '还没有用户收藏这个站',
  )
  if (decision.visitCount > 0) heatParts.push(`站内累计访问 ${decision.visitCount} 次`)
  const heatAnswer = `${heatParts.join('；')}。`

  const faq: DecisionFaqItem[] = [
    { q: `${title}收费吗？`, a: priceAnswer },
    { q: `${title}现在能打开吗？`, a: healthAnswer },
    { q: `${title}有多少人用？`, a: heatAnswer },
  ]
  const altTitles = cleanFaqList(input.alternativeTitles, 5)
  // 扩问候选按价值排序，总数封顶 7（平替问预留一位）；无数据源不生成
  const extras: DecisionFaqItem[] = []
  const rawUrl = cleanFaqText(input.url)
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        extras.push({
          q: `${title}的官网入口是什么？`,
          a: `${title}的官网域名是 ${parsed.hostname}，入口为 ${parsed.origin}${parsed.pathname === '/' ? '' : parsed.pathname}。请认准该域名，谨防仿冒站点。`,
        })
      }
    } catch { /* 非法 URL 该问不生成 */ }
  }
  const subLinks = cleanFaqList(input.subLinkTitles, 200)
  if (subLinks.length > 0) {
    const shown = subLinks.slice(0, 8)
    extras.push({
      q: `${title}有哪些子站或常用入口？`,
      a: `本站收录了 ${title} 的 ${subLinks.length} 个子站/常用入口，包括：${shown.join('、')}${subLinks.length > shown.length ? '等' : ''}。完整清单与直达链接见本页子站区。`,
    })
  }
  const facets = input.facets ?? {}
  const facetValues = (key: string) =>
    (facets[key] ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean)
  if (facetValues('feature').includes('no_login')) {
    extras.push({
      q: `${title}需要注册吗？`,
      a: `本站标注为免注册：无需注册账号即可直接使用核心功能。个别进阶功能是否需要账号，请以官网当前说明为准。`,
    })
  }
  const cnFact = verifiedFact('cnAvailability')
  const access = facetValues('access')
  if (cnFact) {
    extras.push({
      q: `${title}在国内能直接打开吗？`,
      a: `本站已核验（${cnFact.verifiedAt ?? '日期见详情'}，据官网）：${cnFact.valueText}。实际可达性随网络环境变化，请以官网当前说明为准。`,
    })
  } else if (access.includes('cn_direct')) {
    extras.push({
      q: `${title}在国内能直接打开吗？`,
      a: `本站标注为国内直连：国内网络可直接访问，无需代理。实际可达性随网络环境变化。`,
    })
  } else if (access.includes('proxy_required')) {
    extras.push({
      q: `${title}在国内能直接打开吗？`,
      a: `本站标注为需代理：通常需要海外网络环境或代理才能访问。`,
    })
  }
  const commercialFact = verifiedFact('commercialUse')
  if (commercialFact) {
    extras.push({
      q: `${title}可以商用吗？`,
      a: `本站已核验（${commercialFact.verifiedAt ?? '日期见详情'}，据官网）：${commercialFact.valueText}。具体授权范围请以官网条款为准。`,
    })
  }
  const platforms = platformLabelsOf(facets)
  if (platforms.length > 0) {
    extras.push({
      q: `${title}支持哪些平台？`,
      a: `本站标注的运行平台有：${platforms.join('、')}。`,
    })
  }
  const language = facetValues('language').find((v) => Object.hasOwn(LANGUAGE_LABELS, v))
  if (language) {
    extras.push({
      q: `${title}支持中文吗？`,
      a: `本站的语言支持标注为：${LANGUAGE_LABELS[language]}。`,
    })
  }
  const categoryTitle = cleanFaqText(input.categoryTitle)
  if (categoryTitle) {
    const slug = cleanFaqText(input.categorySlug)
    extras.push({
      q: `${title}属于哪个分类？`,
      a: `${title}归在「${categoryTitle}」分类${slug && /^[a-z0-9-]+$/i.test(slug) ? `，可在本站分类页 /category/${slug} 查看同类站点` : ''}。`,
    })
  }
  const extraCap = 7 - faq.length - (altTitles.length > 0 ? 1 : 0)
  faq.push(...extras.slice(0, Math.max(0, extraCap)))
  if (altTitles.length > 0) {
    faq.push({
      q: `${title}有哪些平替？`,
      a: `站内标注的同类平替有：${altTitles.join('、')}。各平替的免费额度、国内可用性与商用授权请以其官网当前说明为准，本站未核验前不下结论。`,
    })
  }
  return faq
}

/**
 * FAQPage JSON-LD：与可见「决策问答」dl 由同一 faq 数组派生，
 * 保证结构化数据与可见文案逐字一致（守卫四）；组件只调此函数，
 * 不再手写 mainEntity，防两处漂移。
 */
export function faqPageJsonLd(faq: DecisionFaqItem[]): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faq.map((item) => ({
      '@type': 'Question',
      name: item.q,
      acceptedAnswer: { '@type': 'Answer', text: item.a },
    })),
  }
}

/**
 * 场景步骤卡核验徽章（战略轮次12实验）：把决策必需事实前置到点击前，
 * 每卡最多 3 枚——免费额度/起步价（二选一，免费优先）、商用、核验日期。
 * 纪律：只用 verified 且未过期（stale）字段；pending 不上卡冒充结论；
 * 有记录但关键字段全过期/待核验时只给一枚「核验待复核」，不给假徽章；
 * 无记录回空数组，页面不渲染。徽章是可核查事实字段，不是信任印章。
 */
export function sceneFactBadges(toolFacts: SiteToolFacts | null | undefined): string[] {
  const rows = toolFactRows(toolFacts)
  if (rows.length === 0) return []
  const fresh = (field: string) => rows.find((r) => r.field === field && r.verified && !r.stale)
  const badges: string[] = []
  const free = fresh('freeQuota')
  const price = fresh('startingPrice')
  const short = (s: string) => (s.length > 32 ? `${s.slice(0, 32)}…` : s)
  if (free) badges.push(`免费额度：${short(free.valueText)}`)
  else if (price) badges.push(`起步价：${short(price.valueText)}`)
  const commercial = fresh('commercialUse')
  if (commercial) badges.push(commercial.valueText)
  const dated = rows.filter((r) => r.verified && !r.stale && r.verifiedAt)
  const latest = dated.map((r) => r.verifiedAt as string).sort().at(-1)
  if (badges.length > 0 && latest) badges.push(`核验于 ${latest.slice(0, 10)}`)
  if (badges.length === 0) return ['核验待复核']
  return badges.slice(0, 3)
}

export interface AlternativeCandidate {
  title: string
  href: string | null
  /** 收录 id（跨页归因用；无 id 不写归因、不编造） */
  siteId?: string | null
  note?: string | null
  toolFacts?: SiteToolFacts | null
}

export interface AlternativeDirectAnswer {
  /** 首选平替标题（关系顺序中第一个双核验合格者，排序依据见 basis） */
  topTitle: string
  topHref: string | null
  topSiteId: string | null
  /** 理由：只拼已核验未过期字段（免费额度/起步价/国内可用/商用） */
  reasons: string[]
  /** 不适合人群：只由已核验限制字段推出；无限制证据明说待核验 */
  notFor: string
  /** 次选（最多 2 个，同样双核验合格）与切换提示 */
  runnersUp: Array<{ title: string; href: string | null; siteId: string | null }>
  basis: string
  verifiedAt: string | null
}

/**
 * 平替直答（战略轮次19实验）：「首选」是最强编辑判断，硬门——
 * 本站与平替双边都有已核验未过期字段（平替须国内可用+商用+
 * 免费额度/起步价齐备）才显示；任一不满足回 null，不降级展示
 * 未核验版。形态为首选+次选（给选择自主性），排序只按关系顺序
 * 与核验完备度，与付费/联盟无关并在 basis 明示。核验过期自动隐藏。
 */
export function buildAlternativeDirectAnswer(input: {
  title: string
  ownFacts: SiteToolFacts | null | undefined
  alternatives: AlternativeCandidate[]
}): AlternativeDirectAnswer | null {
  const fresh = (facts: SiteToolFacts | null | undefined, field: string) =>
    toolFactRows(facts).find((r) => r.field === field && r.verified && !r.stale)
  // 本站侧：至少国内可用或商用已核验，才有资格谈平替裁决
  if (!fresh(input.ownFacts, 'cnAvailability') && !fresh(input.ownFacts, 'commercialUse')) return null
  const qualified = input.alternatives
    .map((a) => ({ a, cn: fresh(a.toolFacts, 'cnAvailability'), com: fresh(a.toolFacts, 'commercialUse'),
      free: fresh(a.toolFacts, 'freeQuota'), price: fresh(a.toolFacts, 'startingPrice'),
      wm: fresh(a.toolFacts, 'watermarkExport') }))
    .filter((q) => q.cn && q.com && (q.free || q.price))
  if (qualified.length === 0) return null
  const top = qualified[0]!
  const reasons: string[] = []
  if (top.free) reasons.push(`免费额度：${top.free.valueText}`)
  else if (top.price) reasons.push(`起步价 ${top.price.valueText}`)
  reasons.push(top.cn!.valueText, top.com!.valueText)
  if (top.a.note?.trim()) reasons.push(top.a.note.trim())
  const limits: string[] = []
  if (top.com!.valueText.includes('付费后')) limits.push('只用免费档且需要商用的人')
  if (top.com!.valueText.includes('不可商用')) limits.push('需要商用的人')
  if (top.com!.valueText.includes('单独授权')) limits.push('不愿另行取得授权就商用的人')
  if (top.cn!.valueText.includes('特殊网络')) limits.push('无法使用特殊网络环境的人')
  if (top.cn!.valueText.includes('不可用')) limits.push('在国内直接使用的人')
  const dates = [top.cn, top.com, top.free ?? top.price].map((r) => r?.verifiedAt).filter(Boolean) as string[]
  return {
    topTitle: top.a.title,
    topHref: top.a.href,
    topSiteId: top.a.siteId ?? null,
    reasons,
    notFor: limits.length ? `不适合${limits.join('、')}` : '不适合人群暂无已核验限制证据，以官网条款为准',
    runnersUp: qualified.slice(1, 3).map((q) => ({ title: q.a.title, href: q.a.href, siteId: q.a.siteId ?? null })),
    basis: `排序依据：站内平替关系顺序中第一个双边核验合格者；与付费/联盟无关。留在${input.title}或选次选同样合理，按免费额度、国内可用与商用边界对照选择。`,
    verifiedAt: dates.sort().at(-1)?.slice(0, 10) ?? null,
  }
}

/**
 * 平替跨页归因（战略轮次20）：决策卡平替链接是站内内链，真正的出站发生在
 * 目标详情页主 CTA。点击内链时把 {目标 id, 来源面, 时刻} 写会话存储，
 * 目标页主出站时消费一次。只记枚举与目标 id，不新增用户标识；过期或目标
 * 不匹配回 null（按 detail_main 计），不把几天后的访问算到平替头上。
 */
export type AltAttributionSource = 'detail_alt_answer' | 'detail_alt_list'
export interface AltAttribution {
  targetSiteId: string
  source: AltAttributionSource
  at: number
}
export const ALT_ATTRIBUTION_KEY = 'navhub:alt-attribution'
export const ALT_ATTRIBUTION_TTL_MS = 30 * 60 * 1000

export function parseAltAttribution(raw: string | null): AltAttribution | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<AltAttribution>
    if (
      typeof v.targetSiteId === 'string' && v.targetSiteId &&
      (v.source === 'detail_alt_answer' || v.source === 'detail_alt_list') &&
      typeof v.at === 'number' && Number.isFinite(v.at)
    ) return { targetSiteId: v.targetSiteId, source: v.source, at: v.at }
  } catch { /* 脏数据按无归因 */ }
  return null
}

export function resolveAltAttribution(
  attr: AltAttribution | null, siteId: string, now: number,
): AltAttributionSource | null {
  if (!attr || attr.targetSiteId !== siteId) return null
  if (now - attr.at < 0 || now - attr.at > ALT_ATTRIBUTION_TTL_MS) return null
  return attr.source
}

/** 消费一次跨页归因并返回来源面；无归因/过期/目标不匹配回 detail_main */
export function consumeAltAttributionSource(siteId: string): AltAttributionSource | 'detail_main' {
  const attr = parseAltAttribution(readSessionRaw(ALT_ATTRIBUTION_KEY))
  if (attr) removeSessionRaw(ALT_ATTRIBUTION_KEY)
  return resolveAltAttribution(attr, siteId, Date.now()) ?? 'detail_main'
}
