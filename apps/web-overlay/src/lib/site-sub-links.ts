/**
 * 详情页「官网子站与快捷入口」纯逻辑（2026-12-24 谷歌样板）。
 *
 * 数据通道：样板期复用 SiteAction / ECOSYSTEM_MAP（详情 API 已透传 actions），
 * 正式一期迁 sub_links 表时组件 props 与本文件类型同形，不返工 UI。
 * 只收直达子站链接：带 {q} 的是搜索型微动作，不是子站，过滤掉。
 *
 * 类型模板引擎（William 2026-12-24 定 + 设计方案线C design-scheme.md）：
 * 类型决定骨架、数据决定密度、知名度决定顺序。9 类 + generic 兜底；
 * 判定优先级：数据显式 template（人工标）> 分类/标签关键词 > 子链接构成反推 > generic。
 * 模板只决定 h2 文案、分组词表/组序、默认展开态；链接本身永远数据驱动、不编造。
 */

export type SiteSubLinkTemplate =
  | 'ecosystem'
  | 'ecommerce'
  | 'video'
  | 'tool'
  | 'news'
  | 'community'
  | 'dev'
  | 'gov'
  | 'edu'
  | 'generic'

export interface SiteSubLink {
  id: string
  label: string
  urlTemplate: string
  placeholder?: string
  icon?: string
  /** 分组（取该类型受控词表内值，词表外归「更多」） */
  group?: string
  /** 一句话说明：这个子站做什么 */
  description?: string
  /** 知名度分（越大越知名）；缺失=未评估，退化为策划序 */
  popularity?: number
}

/** Top 条长：知名度集中度自适应（下限 8、上限 16），无分时退回 12。 */
export const SUB_LINKS_TOP_MIN = 8
export const SUB_LINKS_TOP_MAX = 16
export const SUB_LINKS_TOP_DEFAULT = 12

const TEMPLATES: readonly SiteSubLinkTemplate[] = [
  'ecosystem',
  'ecommerce',
  'video',
  'tool',
  'news',
  'community',
  'dev',
  'gov',
  'edu',
  'generic',
]

export function isSiteSubLinkTemplate(value: unknown): value is SiteSubLinkTemplate {
  return typeof value === 'string' && (TEMPLATES as readonly string[]).includes(value)
}

/** 各类型 h2 文案（设计方案 §1.3） */
export const SUB_LINK_TEMPLATE_TITLES: Record<SiteSubLinkTemplate, string> = {
  ecosystem: '旗下产品与服务',
  ecommerce: '频道与服务入口',
  video: '分区与功能',
  tool: '功能与资源',
  news: '频道与栏目',
  community: '板块与入口',
  dev: '文档与开发者入口',
  gov: '办事服务入口',
  edu: '学院与招生入口',
  generic: '官网子站与快捷入口',
}

/** 各类型分组受控词表与固定组序（设计方案 §1.3；组序稳定不随数据跳动） */
export const SUB_LINK_GROUP_VOCAB: Record<SiteSubLinkTemplate, readonly string[]> = {
  ecosystem: ['常用', '办公与创作', 'AI', '开发与云', '广告与站长', '账号与安全', '更多'],
  ecommerce: ['频道', '类目精选', '会员与权益', '交易与售后', '商家', 'APP与小程序', '更多'],
  video: ['分区', '直播', '会员', '创作中心', '活动', 'APP', '更多'],
  tool: ['功能', '模板与资源', '定价', '下载', '帮助与社区', '更多'],
  news: ['频道', '专题', '快讯', '投稿与合作', 'APP', '更多'],
  community: ['板块', '热榜', '创作', '活动', '会员', '更多'],
  dev: ['文档', 'API与SDK', '控制台', '社区与支持', '状态与更新', '定价', '更多'],
  gov: ['办事大厅', '查询', '预约', '指南与政策', '咨询投诉', '更多'],
  edu: ['招生', '学院与专业', '课程', '考试', '图书馆与服务', '更多'],
  generic: ['常用', '更多'],
}

/** 只保留可直达的 http(s) 子站链接（过滤 {q} 搜索微动作与非法 scheme）。 */
export function directSubLinks(actions: readonly SiteSubLink[] | undefined | null): SiteSubLink[] {
  if (!actions) return []
  return actions.filter((a) => {
    if (!a.urlTemplate || a.urlTemplate.includes('{q}')) return false
    try {
      const u = new URL(a.urlTemplate)
      return u.protocol === 'http:' || u.protocol === 'https:'
    } catch {
      return false
    }
  })
}

/** 知名度降序；无分（未评估）保持策划序稳定垫底，不随机、不凑分。 */
export function sortSubLinks(links: readonly SiteSubLink[]): SiteSubLink[] {
  return links
    .map((link, index) => ({ link, index }))
    .sort((a, b) => {
      const pa = a.link.popularity
      const pb = b.link.popularity
      if (pa != null && pb != null && pa !== pb) return pb - pa
      if (pa != null && pb == null) return -1
      if (pa == null && pb != null) return 1
      return a.index - b.index
    })
    .map(({ link }) => link)
}

/**
 * Top 条长按知名度集中度：取「知名度 ≥ 最高分×0.5」条数，
 * 钳制 [8,16] 且不超过总数；无知名度分退回 12（设计方案 §2.2）。
 */
export function subLinksTopCount(links: readonly SiteSubLink[]): number {
  const sorted = sortSubLinks(links)
  const top = sorted[0]?.popularity
  if (top == null || top <= 0) return Math.min(SUB_LINKS_TOP_DEFAULT, links.length)
  const concentrated = sorted.filter((l) => (l.popularity ?? 0) >= top * 0.5).length
  return Math.min(links.length, Math.max(SUB_LINKS_TOP_MIN, Math.min(SUB_LINKS_TOP_MAX, concentrated)))
}

export interface SiteSubLinkGroup {
  group: string
  links: SiteSubLink[]
}

/**
 * 分组卡片墙：组序按类型词表固定序（词表外组归「更多」垫底），组内知名度序。
 * 无模板时按组内最高知名度排（兼容旧数据）。
 */
export function groupSubLinks(
  links: readonly SiteSubLink[],
  template: SiteSubLinkTemplate = 'generic',
): SiteSubLinkGroup[] {
  const vocab = SUB_LINK_GROUP_VOCAB[template]
  const byGroup = new Map<string, SiteSubLink[]>()
  for (const link of links) {
    const raw = link.group?.trim()
    const group = raw && vocab.includes(raw) ? raw : '更多'
    const bucket = byGroup.get(group)
    if (bucket) bucket.push(link)
    else byGroup.set(group, [link])
  }
  return vocab
    .filter((group) => byGroup.has(group))
    .map((group) => ({ group, links: sortSubLinks(byGroup.get(group)!) }))
}

const TEMPLATE_KEYWORDS: Array<[SiteSubLinkTemplate, RegExp]> = [
  ['gov', /政务|政府|公共服务|\.gov\.cn/i],
  ['edu', /教育|大学|学院|慕课|\.edu\.cn/i],
  ['ecommerce', /电商|购物|商城|零售|ecommerce|shopping|marketplace/i],
  ['video', /视频|影视|直播|弹幕|video|streaming/i],
  ['dev', /开发|代码|开源|编程|developer|devtools/i],
  ['news', /资讯|新闻|媒体|news|media/i],
  ['community', /社区|论坛|社交|community|forum|social/i],
  ['tool', /工具|效率|在线工具|tool|utility/i],
]

/**
 * 数据驱动选模板：显式 template（人工标）优先；其次分类/标签/域名关键词；
 * 最后子链接构成反推——子站多且分组多是生态型大站，条数少是工具直达。
 */
/**
 * 头部站人工域名模板（人工标注的样板期形态）：条数/分类推断对头部站不可靠
 * （百度 13 条 <15 推不出生态型、淘宝分类未必含电商词），人工标优先于推断。
 * 键为去 www 的母站 host；正式一期迁 sites.metadata.detailType 后本表退役。
 */
export const SUB_LINK_SITE_TEMPLATES: Record<string, SiteSubLinkTemplate> = {
  'google.com': 'ecosystem',
  'baidu.com': 'ecosystem',
  'taobao.com': 'ecommerce',
  'tmall.com': 'ecommerce',
}

function siteTemplateByDomain(siteUrl?: string | null): SiteSubLinkTemplate | null {
  if (!siteUrl) return null
  try {
    const host = new URL(siteUrl).hostname.toLowerCase().replace(/^www\./, '')
    return SUB_LINK_SITE_TEMPLATES[host] ?? null
  } catch {
    return null
  }
}

export function resolveSubLinkTemplate(input: {
  template?: string | null
  categoryTitle?: string | null
  tags?: readonly string[]
  siteUrl?: string | null
  links: readonly SiteSubLink[]
}): SiteSubLinkTemplate {
  if (isSiteSubLinkTemplate(input.template)) return input.template
  const byDomain = siteTemplateByDomain(input.siteUrl)
  if (byDomain) return byDomain
  const haystack = [input.categoryTitle ?? '', ...(input.tags ?? []), input.siteUrl ?? ''].join(' ')
  for (const [template, pattern] of TEMPLATE_KEYWORDS) {
    if (pattern.test(haystack)) return template
  }
  const groupCount = new Set(input.links.map((l) => l.group).filter(Boolean)).size
  if (input.links.length >= 15 && groupCount >= 3) return 'ecosystem'
  if (input.links.length <= 8) return 'tool'
  return 'generic'
}

/** 默认展开态：生态大站先露 Top 条（甲），其余条数通常少、直接全显（乙）。 */
export function subLinkTemplateDefaultExpanded(template: SiteSubLinkTemplate): boolean {
  return template !== 'ecosystem'
}

/** 三阶数量自适应（Gemini 研究合成采纳）：S≤6 平铺、M 7–18 Top+展开、L≥19 分组墙+速搜。 */
export function subLinksDensityTier(count: number): 'S' | 'M' | 'L' {
  if (count <= 6) return 'S'
  if (count <= 18) return 'M'
  return 'L'
}
