import navJson from '@/navsphere/content/navigation.json'
import { clampMetaTitle } from '@/lib/seo/meta-title'
import { clampMetaDescription } from '@/lib/seo/site-description'
import { siteDetailPath } from '@/lib/seo/site-url'
import type { SiteAction } from '@/types/navigation'

export type TopicPricing = 'free' | 'freemium' | 'paid' | 'official' | 'unknown'
export type TopicChinese = 'yes' | 'partial' | 'no' | 'unknown'
export type TopicRegistration = 'no' | 'yes' | 'unknown'

export interface LongtailTopicEntry {
  /** 必须真实存在于 navigation.json（enabled !== false）的站内 site id */
  siteId: string
  /** 费用模式：只写可核验事实，拿不准一律标 unknown（以官网为准） */
  pricing: TopicPricing
  /** 中文支持：yes / partial / no / unknown */
  chinese: TopicChinese
  /** 是否需注册/登录：no（免注册）/ yes（需登录）/ unknown（以官网为准） */
  registration: TopicRegistration
  /** 对比表与卡片的一句话适用场景 */
  bestFor: string
  /** 可选诚实补充说明（如「低清免费高清付费」「需登录查对应平台订单」） */
  note?: string
}

export interface LongtailTopicFaq {
  q: string
  a: string
}

export interface LongtailTopic {
  /** URL 路由段：/topics/{slug}（仅小写字母、数字、连字符） */
  slug: string
  /** 用户真实搜索句（用于 H1 / title / 面包屑） */
  query: string
  /** 专题分组标签（用于 /topics 索引页分类导航与相关专题聚簇） */
  group: 'AI效率' | '图片设计' | '办公学术' | '生活查询' | '开发开源'
  /** 首段直答结论（20–140 字，先给结论再给清单，零假评分/营销话术） */
  verdict: string
  /** 5–10 个站内真实入口（顺序即任务推荐序） */
  entries: readonly LongtailTopicEntry[]
  /** 固定 3 问：与 FAQPage JSON-LD 逐字同源 */
  faqs: readonly [LongtailTopicFaq, LongtailTopicFaq, LongtailTopicFaq]
  /** 关联专题 slug（至少 2 个，织成零孤儿内链网） */
  relatedSlugs: readonly string[]
  /** 可选关联分类提示文字 */
  categoryHint?: string
  /** 可选诚实口径注记 */
  disclaimer?: string
}

export interface NavSiteRecord {
  id: string
  title: string
  href: string
  icon?: string
  description?: string
  categoryTitle: string
}

export interface ResolvedTopicEntry extends LongtailTopicEntry {
  site: NavSiteRecord
  detailHref: string
  subLinks: readonly SiteAction[]
}

const PRICING_LABELS: Record<TopicPricing, string> = {
  free: '免费',
  freemium: '免费额度+付费',
  paid: '付费',
  official: '官方免费入口',
  unknown: '以官网为准',
}

const CHINESE_LABELS: Record<TopicChinese, string> = {
  yes: '中文支持',
  partial: '部分中文',
  no: '英文为主',
  unknown: '待核验',
}

const REGISTRATION_LABELS: Record<TopicRegistration, string> = {
  no: '免注册可用',
  yes: '需登录/注册',
  unknown: '以官网为准',
}

export function topicPricingLabel(v: TopicPricing): string {
  return PRICING_LABELS[v]
}

export function topicChineseLabel(v: TopicChinese): string {
  return CHINESE_LABELS[v]
}

export function topicRegistrationLabel(v: TopicRegistration): string {
  return REGISTRATION_LABELS[v]
}

export function topicCanonicalPath(slug: string): string {
  return `/topics/${encodeURIComponent(slug)}`
}

/** 标题 = 搜索句 + 数量 + 58q8（收口 ≤60 字符，不含 layout 后缀重复） */
export function topicMetaTitle(topic: LongtailTopic): string {
  const raw = `${topic.query}（${topic.entries.length}个入口） - 58q8`
  return clampMetaTitle(raw, 60)
}

export function topicMetaDescription(topic: LongtailTopic): string {
  const suffix = ` 共收录 ${topic.entries.length} 个站内真实入口，附费用/中文/免注册对比表与常见问题解答。`
  return clampMetaDescription(`${topic.verdict}${suffix}`)
}

let cachedNavIndex: Map<string, NavSiteRecord> | null = null

interface RawNavNode {
  id?: string
  title?: string
  href?: string
  icon?: string
  description?: string
  enabled?: boolean
  items?: RawNavNode[]
  subCategories?: RawNavNode[]
}

export function getNavSitesIndex(): Map<string, NavSiteRecord> {
  if (cachedNavIndex) return cachedNavIndex
  const map = new Map<string, NavSiteRecord>()
  const walk = (nodes: readonly RawNavNode[] | undefined, rootTitle: string) => {
    for (const node of nodes ?? []) {
      if (!node) continue
      if (typeof node.href === 'string' && node.href && node.enabled !== false && node.id) {
        map.set(node.id, {
          id: node.id,
          title: node.title ?? node.id,
          href: node.href,
          icon: node.icon,
          description: node.description,
          categoryTitle: rootTitle || '综合导航',
        })
      }
      const nextRoot = rootTitle || node.title || ''
      if (Array.isArray(node.items)) walk(node.items, nextRoot)
      if (Array.isArray(node.subCategories)) walk(node.subCategories, nextRoot)
    }
  }
  const root = (navJson as { navigationItems?: RawNavNode[] }).navigationItems
  walk(root, '')
  cachedNavIndex = map
  return map
}

export function resolveTopicEntries(
  topic: LongtailTopic,
  actionsBySiteId?: ReadonlyMap<string, readonly SiteAction[]>,
): ResolvedTopicEntry[] {
  const index = getNavSitesIndex()
  const out: ResolvedTopicEntry[] = []
  for (const entry of topic.entries) {
    const site = index.get(entry.siteId)
    if (!site) continue
    const rawActions = actionsBySiteId?.get(entry.siteId) ?? []
    const directSubs = rawActions
      .filter((a) => a.urlTemplate && !a.urlTemplate.includes('{q}') && /^https?:\/\//i.test(a.urlTemplate))
      .slice(0, 4)
    out.push({
      ...entry,
      site,
      detailHref: siteDetailPath({ id: site.id }),
      subLinks: directSubs,
    })
  }
  return out
}

export function topicFaqJsonLd(topic: LongtailTopic) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: topic.faqs.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: f.a,
      },
    })),
  }
}

export function topicItemListJsonLd(
  origin: string,
  topic: LongtailTopic,
  resolved: readonly ResolvedTopicEntry[],
) {
  const base = origin.replace(/\/+$/, '')
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: `${topic.query}（${resolved.length} 个站内入口）`,
    url: `${base}${topicCanonicalPath(topic.slug)}`,
    numberOfItems: resolved.length,
    itemListElement: resolved.map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: item.site.title,
      url: `${base}${item.detailHref}`,
      description: item.bestFor,
    })),
  }
}

/**
 * 专题卡片「同类平替」链接门控：
 * `/similar/[domain]` 对 target=null 的失效站（status='broken'）返回真 404，
 * 在此抑制 broken 站点的 `/similar/<domain>` 内链，避免死链与 prefetch 404。
 */
export function topicSimilarHref(
  siteId: string,
  href: string,
  brokenSiteIds: ReadonlySet<string>,
  toSimilarHref: (rawUrl: string) => string | null,
): string | null {
  if (brokenSiteIds.has(siteId)) return null
  return toSimilarHref(href)
}
