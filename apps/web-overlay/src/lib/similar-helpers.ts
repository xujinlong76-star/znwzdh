/**
 * /similar 轻量客户端辅助函数（零服务端大表，最小打包体积）。
 */
import type { HubSimilarDecisionAttributes, HubSimilarPricingTier, HubSimilarScenarioGroup, HubSimilarSignalBreakdown } from '@/lib/navhub-api/similar';
import type { SimilarMatchCard, SimilarSiteCard } from '@/lib/similar-report-card';

export interface SimilarWeightVector {
  category: number
  semantic: number
  tags: number
  graph: number
  facets: number
}

interface SimilarWeightPreset {
  id: 'balanced' | 'exact-alt' | 'inspire'
  label: string
  hint: string
  weights: SimilarWeightVector
}

export const SIMILAR_WEIGHT_PRESETS: readonly SimilarWeightPreset[] = [
  {
    id: 'balanced',
    label: '均衡推荐',
    hint: '默认 5 维均衡权重，兼顾同品类平替与优质延伸',
    weights: { category: 28, semantic: 27, tags: 23, graph: 14, facets: 8 },
  },
  {
    id: 'exact-alt',
    label: '精准同款平替',
    hint: '拉高「产品定位 + 标签特异性 + 分类亲缘」，严选功能最接近的直接替代品',
    weights: { category: 34, semantic: 18, tags: 30, graph: 4, facets: 14 },
  },
  {
    id: 'inspire',
    label: '跨界灵感延伸',
    hint: '拉高「图谱受众 + 语义内容」，发掘同类人群也在用的跨界宝藏站',
    weights: { category: 10, semantic: 38, tags: 16, graph: 30, facets: 6 },
  },
] as const

export const SIMILAR_SCENARIO_TABS: ReadonlyArray<{
  id: HubSimilarScenarioGroup
  label: string
}> = [
  { id: 'featured', label: '精选标杆' },
  { id: 'ai-dev', label: 'AI 与编程' },
  { id: 'productivity', label: '办公效率' },
  { id: 'media', label: '影音内容' },
  { id: 'cloud-biz', label: '云与商业' },
  { id: 'commerce', label: '跨境电商' },
]

const GENERIC_ROOT_PATH_RE =
  /^\/(?:(?:zh|en|cn|jp|ja|ko|tw|hk|zh-cn|zh-hans|zh-hant|en-us|home|index(?:\.html?)?)?\/?)?$/i

/**
 * 把 /similar/[domain] 路由参数归一化为 canonical 键。
 *
 * 查询层（normalizeTargetPathKey）已小写、去 www、去协议匹配，
 * 但 canonical 此前用原始参数：/similar/ChatGPT.com、
 * /similar/www.chatgpt.com、/similar/https%3A%2F%2Fchatgpt.com%2F
 * 同内容各自自指，重复页稀释平替长尾词权重。
 * 域名型参数（带协议、www. 前缀或含点）归一化为去 www 小写
 * 主机+路径键；名称型查询（如站名）保持原样，不强行域名化。
 * @param raw 解码后的路由参数
 * @returns canonical 键；空值返回空串
 */
export function canonicalSimilarDomainParam(raw: string): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) return ''
  const domainLike = /^https?:\/\//i.test(trimmed) || /^www\./i.test(trimmed) || trimmed.includes('.')
  if (!domainLike) return trimmed
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    const u = new URL(withProto)
    const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '')
    if (!host) return trimmed
    const path = (u.pathname || '/')
      .toLowerCase()
      .replace(/\.(html?|php|aspx?)$/i, '')
      .replace(/\/+$/, '')
    if (!path || GENERIC_ROOT_PATH_RE.test(`${path}/`)) return host
    return `${host}${path}`
  } catch {
    return trimmed
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split(/[?#]/)[0]
      .replace(/\/+$/, '') || trimmed
  }
}

/**
 * 把站点链接格式化为展示用的目标串：去 www 的主机加最多两段路径（去语言前缀与文件后缀），超长截断。
 * @param rawUrl 原始链接（可缺协议）
 * @returns 展示用目标串；空值返回空串，解析失败时手工剥协议与查询串
 */
export function formatDisplayTarget(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim()
  if (!trimmed) return ''
  try {
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    const u = new URL(withProto)
    const host = u.hostname.toLowerCase().replace(/^www\./, '')
    const rawPath = (u.pathname || '/').replace(/\/+$/, '')
    if (!rawPath || GENERIC_ROOT_PATH_RE.test(`${rawPath}/`)) return host
    const segs = rawPath
      .split('/')
      .filter(Boolean)
      .filter((seg, idx) => !(idx === 0 && /^(zh|zh-cn|zh-hans|en|en-us|cn)$/i.test(seg)))
      .slice(0, 2)
      .map((seg) => seg.replace(/\.(html?|php|aspx?)$/i, ''))
    if (segs.length === 0) return host
    const joined = `${host}/${segs.join('/')}`
    return joined.length > 48 ? `${joined.slice(0, 47)}…` : joined
  } catch {
    return trimmed.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split(/[?#]/)[0] || trimmed
  }
}

/**
 * 本站平替专题页站内路径：仅当展示目标是纯域名（无路径段）时成立，
 * 与枢纽页「专题页」链同口径（`similar-hub-client.tsx`）。
 * 详情页 SSR 内链靠它给 `/similar/[domain]` 长尾页一条爬虫可达路径——
 * sitemap 只收枢纽 `/similar`，此前该族页面是事实孤儿页（#844）。
 * @param rawUrl 站点原始链接
 * @returns `/similar/<domain>`；目标带路径或无域名形态时返回 null（不渲染死链）
 */
export function similarTopicHref(rawUrl: string): string | null {
  const target = formatDisplayTarget(rawUrl)
  if (!target.includes('.') || target.includes('/')) return null
  return `/similar/${encodeURIComponent(target)}`
}

/**
 * 按新权重向量重算相似度：各信号分加权平均后校准为 15–99 的百分比，同品牌扣 10 分（最低 20）。
 * @param breakdown 各信号的原始分（分类/语义/标签/图谱/分面）
 * @param weights 各信号的权重
 * @param isSameBrand 是否与基准站同品牌
 * @returns 重算后的相似度百分比
 */
export function recomputeWeightedSimilarity(
  breakdown: HubSimilarSignalBreakdown,
  weights: SimilarWeightVector,
  isSameBrand: boolean,
): number {
  const totalW =
    Math.max(0, weights.category) +
    Math.max(0, weights.semantic) +
    Math.max(0, weights.tags) +
    Math.max(0, weights.graph) +
    Math.max(0, weights.facets)
  if (totalW <= 0) return 50
  const raw =
    (breakdown.category * Math.max(0, weights.category) +
      breakdown.semantic * Math.max(0, weights.semantic) +
      breakdown.tags * Math.max(0, weights.tags) +
      breakdown.graph * Math.max(0, weights.graph) +
      breakdown.facets * Math.max(0, weights.facets)) /
    (totalW * 100)
  const hasStrong =
    breakdown.graph >= 90 || (breakdown.category >= 95 && (breakdown.tags >= 25 || breakdown.semantic >= 35))
  const boosted = hasStrong ? 0.42 + raw * 0.58 : Math.pow(Math.min(1, Math.max(0, raw)), 0.78) * 0.94
  const pct = Math.max(15, Math.min(99, Math.round(boosted * 100)))
  return isSameBrand ? Math.max(20, pct - 10) : pct
}

/**
 * 取价格档的中文标签：开源免费、完全免费、免费增值、付费订阅。
 * @param pricing 价格档
 * @returns 中文标签；未知档返回 null
 */
export function pricingTierLabel(pricing: HubSimilarPricingTier): string | null {
  switch (pricing) {
    case 'open-source':
      return '开源免费'
    case 'free':
      return '完全免费'
    case 'freemium':
      return '免费增值'
    case 'paid':
      return '付费订阅'
    default:
      return null
  }
}

/** 客户端轻量兜底（正常情况由 API 直接返回 decision） */
export function deriveClientDecisionFallback(
  site: SimilarSiteCard & { facets?: Record<string, string[]> },
  isOpenSourceHint?: boolean,
): HubSimilarDecisionAttributes {
  const blob = `${site.title ?? ''} ${site.description ?? ''} ${(site.tags ?? []).join(' ')}`
  const tagsLower = (site.tags ?? []).map((t) => t.trim().toLowerCase())
  const isCnTld = /\.(cn|com\.cn|org\.cn|net\.cn|gov\.cn|edu\.cn)(\/|$)/i.test(site.url)
  const pricingFacets = (site.facets?.pricing ?? []).map((v) => String(v).trim().toLowerCase()).filter(Boolean)
  const isOs = Boolean(
    isOpenSourceHint ||
      site.liveMetrics?.openSource ||
      pricingFacets.includes('open_source') ||
      (pricingFacets.length === 0 && tagsLower.some((t) => t === '开源' || t === 'open-source')),
  )
  let pricing: HubSimilarPricingTier = 'unknown'
  if (isOs) pricing = 'open-source'
  else if (pricingFacets.length > 0) {
    if (pricingFacets.includes('free')) pricing = 'free'
    else if (pricingFacets.includes('freemium')) pricing = 'freemium'
    else if (pricingFacets.includes('paid')) pricing = 'paid'
  } else if (/(免费增值|freemium|免费试用|免费额度|免费层|免费版|部分免费|会员解锁|付费解锁)/i.test(blob)) pricing = 'freemium'
  else if (/(完全免费|纯免费|永久免费|免费使用|免费下载|免费开放)/.test(blob)) pricing = 'free'
  else if (/(订阅制|付费订阅|付费购买|仅付费|付费制)/.test(blob)) pricing = 'paid'

  const accessFacets = (site.facets?.access ?? []).map((v) => String(v).trim().toLowerCase())
  const cnDirect = accessFacets.includes('proxy_required')
    ? false
    : accessFacets.includes('cn_direct')
      ? true
      : isCnTld || /(国内直连|国内可用|国内镜像)/.test(blob)
  const featureFacets = (site.facets?.feature ?? []).map((v) => String(v).trim().toLowerCase())
  const noLogin = featureFacets.includes('no_login') || /(免登录|无需登录|无需注册|免注册|即开即用)/.test(blob)
  const langFacets = (site.facets?.language ?? []).map((v) => String(v).trim().toLowerCase()).filter(Boolean)
  const zhNative = langFacets.length > 0
    ? langFacets.includes('zh') || langFacets.includes('multilingual')
    : isCnTld || /[\u4e00-\u9fa5]/.test(site.title ?? '') || /(原生中文|中文界面|中文支持|简体中文)/.test(blob)
  return { cnDirect, pricing, noLogin, zhNative, isTrending: Number(site.trendScore ?? 0) >= 1.5 }
}

/**
 * 给一条相似推荐写「适合谁/注意什么」两句提示：按价格、直连、登录门槛与健康状态拼。
 * @param item 相似推荐条目（含决策属性与标签）
 * @returns bestFor 适合人群与 caveat 注意事项
 */
export function buildObjectiveFitHint(item: SimilarMatchCard): { bestFor: string; caveat: string } {
  const d = item.decision ?? deriveClientDecisionFallback(item.site, item.isOpenSource)
  const strengths: string[] = []
  if (d.pricing === 'open-source') strengths.push('偏好开源可控/自托管')
  else if (d.pricing === 'free') strengths.push('追求免费零门槛')
  if (d.cnDirect && d.zhNative) strengths.push('国内网络直连 + 中文场景')
  else if (d.cnDirect) strengths.push('国内网络直接访问')
  if (d.noLogin) strengths.push('免注册即开即用')
  if (item.uniqueTags.length > 0) strengths.push(`需要「${item.uniqueTags[0]}」`)

  const caveats: string[] = []
  if (!d.cnDirect) caveats.push('可能需要海外网络环境')
  if (!d.zhNative) caveats.push('以英文界面为主')
  if (d.pricing === 'paid') caveats.push('核心功能为付费订阅')
  if (item.isSameBrand) caveats.push('与基准站同品牌矩阵')
  if (!item.isHealthy) caveats.push('近期巡检波动，访问前请确认')

  return {
    bestFor: strengths.length > 0 ? strengths.slice(0, 2).join('、') : `同属「${item.categoryName ?? '相近领域'}」替代选型`,
    caveat: caveats.length > 0 ? caveats.slice(0, 2).join('；') : '暂无明显使用门槛提示',
  }
}
