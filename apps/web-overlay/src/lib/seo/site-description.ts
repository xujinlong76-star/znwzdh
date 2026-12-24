import type { HubSite } from '@/lib/navhub-api/types';
import { clampMetaTitle } from './meta-title'

export const SITE_DESCRIPTION_MIN = 20
export const SITE_DESCRIPTION_MAX = 160

/**
 * 通用 meta description 收口（2026-12-22 每小时维护）：原始字段直用型页面
 * （视频详情 seoDescription/item.description、公开页 page.description、
 * 相似页合成文案）此前无 160 上限，超长会被搜索引擎截断成半句；纯空白
 * 字段是 truthy，还会产出空 description 顶掉分享卡兜底。与
 * siteMetaDescription/categoryMetaDescription 同口径：trim 后非空才用，
 * 空/纯空白退回调用方给的真实字段合成兜底，统一截 SITE_DESCRIPTION_MAX。
 */
export function clampMetaDescription(
  raw: string | null | undefined,
  fallback = '',
): string {
  const text = (raw ?? '').trim()
  const chosen = text || fallback.trim()
  return chosen.slice(0, SITE_DESCRIPTION_MAX)
}

/**
 * 站点详情 meta description：原始描述够长就直接用；短于 20 字时**保留原句
 * 开头**、只补分类/标签等真实字段扩展到可读长度（与 categoryMetaDescription
 * 同一范式）。旧版整句丢弃换模板，导致 201/298 站（67.4%）的搜索摘要与分享
 * 卡片千篇一律、看不出各站是干什么的；业界共识也是每页摘要必须唯一具体，
 * 重复模板是最常见的失败。不编造评分、排名、安装量，也不使用「最好 / 必备 /
 * 第一」这类词。空描述时仍用站点名 + 真实字段兜底，绝不留白。
 */
export function siteMetaDescription(
  site: Pick<HubSite, 'title' | 'description' | 'seoDescription' | 'tags'>,
  categoryName: string | null,
  factFields?: MetaFactField[] | null,
): string {
  // seoDescription 是详情 meta 专用文案（120–160字），优先于短 description；
  // 缺失/空白退回 description 旧合成口径。
  const seo = (site.seoDescription ?? '').trim()
  const raw = seo || (site.description ?? '').trim()
  // 核验事实后缀（轮次27）：预留后缀长度截断正文，保证后缀完整不被切半句；
  // 后缀本身过长（>90）时放弃后缀，宁缺勿挤掉站点本身是干什么的。
  const factRaw = verifiedFactMetaSuffix(factFields)
  const factSuffix = factRaw.length > 0 && factRaw.length <= 90 ? factRaw : ''
  if (raw.length >= SITE_DESCRIPTION_MIN) {
    if (!factSuffix) return raw.slice(0, SITE_DESCRIPTION_MAX)
    const body = raw.slice(0, SITE_DESCRIPTION_MAX - factSuffix.length - 1).replace(/[。？！.!?]?$/, '。')
    return `${body}${factSuffix}`
  }

  const category = categoryName?.trim() || '导航'
  const tags = (site.tags ?? [])
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 3)
  const tagPart = tags.length > 0 ? `相关标签：${tags.join('、')}。` : ''
  const suffix = `收录于${category}分类，提供官网入口、同类站点与标签导航。${tagPart}`
  // 短描述是真实编辑内容（多为 10–19 字的完整短句），保留原句开头再扩展；
  // 原句已带句末标点时不重复加「。」。
  if (raw.length > 0) {
    const sep = /[。？！.!?]$/.test(raw) ? '' : '。'
    return `${raw}${sep}${suffix}${factSuffix}`.slice(0, SITE_DESCRIPTION_MAX)
  }
  return `${site.title}：${suffix}${factSuffix}`.slice(0, SITE_DESCRIPTION_MAX)
}

/**
 * 分类页 title（2026-11-11，SEO_PLAN §二）。
 *
 * 旧模板「「X」工具与服务」两个问题：影音娱乐、网络小说等非工具分类也被叫
 * 「工具与服务」（与页面内容不符）；且把 title 这个最强的位置让给通用词，
 * 分类名本身的搜索词（「AI工具网站大全」「短剧网站大全」类搜法）没接住。
 * 改为「{分类名}网站大全」：分类名即关键词，「网站大全」是导航类页面的
 * 通用搜法后缀，对工具与非工具分类都成立。
 */
export function categoryMetaTitle(name: string, total?: number, year?: number): string {
  const n = (name ?? '').trim()
  if (!n) return '分类网站大全'
  if (/(大全|导航)$/.test(n)) return clampMetaTitle(n)
  // 双口径裁定（2026-12-02 W287）：total 必须是 categoryPageTotal 实算真值、
  // year 取运行时当前年——两数都真实才拼数字；任一缺失退回无数字模板，
  // 绝不拿估算或写死年份冒充「最新」。
  if (typeof total === 'number' && total > 0 && typeof year === 'number' && year > 0) {
    return clampMetaTitle(`${total} 个${n}网站大全（${year}年最新）`)
  }
  return clampMetaTitle(`${n}网站大全`)
}

/** 分类自带描述达到这个长度视为编辑认真写过，原样用 */
export const CATEGORY_DESCRIPTION_MIN = 30

/**
 * 分类页 meta description：自带描述够长就用；太短（如 11 字的「大模型与
 * AI 产品矩阵」）时保留原句并拼上真实字段（收录数 / 子类名 / 代表站点），
 * 与 siteMetaDescription 同一条红线：不编造评分、排名，也不写「最好/第一」。
 */
export function categoryMetaDescription(input: {
  name: string
  rawDescription?: string | null
  total: number
  childNames?: string[]
  topSiteTitles?: string[]
}): string {
  const raw = (input.rawDescription ?? '').trim()
  if (raw.length >= CATEGORY_DESCRIPTION_MIN) return raw.slice(0, SITE_DESCRIPTION_MAX)

  const name = (input.name ?? '').trim() || '分类'
  const children = (input.childNames ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 4)
  const tops = (input.topSiteTitles ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 3)
  let composed = `「${name}」分类收录 ${input.total} 个网站`
  if (children.length > 0) composed += `，含 ${children.join('、')} 等子类`
  if (tops.length > 0) composed += `；代表站点：${tops.join('、')}`
  composed += '。可按标签筛选，进入详情查看简介与同类推荐。'

  const merged = raw.length >= 8 ? `${raw}。${composed}` : composed
  return merged.slice(0, SITE_DESCRIPTION_MAX)
}

/**
 * 标签 / 合集列表页 meta description（2026-12-22 每小时维护审计补齐）：
 * 与 categoryMetaDescription 同一范式——自带描述够长（≥30）原样截 160；
 * 空字符串、过短或缺失时保留原句（≥8 字）并拼真实字段（收录数 / 代表
 * 站点），绝不留白。旧口径标签页用 `??` 使空字符串产出空 description，
 * 合集页短描述（如 15 字）原样输出、超长不截断，均与详情/分类口径分叉。
 * 收录数只在调用方拿到真实计数时传入；hasMore 时写「N+」不冒充总数。
 */
function listMetaDescription(input: {
  composed: string
  rawDescription?: string | null
}): string {
  const raw = (input.rawDescription ?? '').trim()
  if (raw.length >= CATEGORY_DESCRIPTION_MIN) return raw.slice(0, SITE_DESCRIPTION_MAX)
  if (raw.length < 8) return input.composed.slice(0, SITE_DESCRIPTION_MAX)
  const sep = /[。？！.!?]$/.test(raw) ? '' : '。'
  return `${raw}${sep}${input.composed}`.slice(0, SITE_DESCRIPTION_MAX)
}

function topTitles(titles?: string[]): string[] {
  return (titles ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 3)
}

export function tagMetaDescription(input: {
  name: string
  rawDescription?: string | null
  total?: number
  hasMore?: boolean
  topSiteTitles?: string[]
}): string {
  const name = (input.name ?? '').trim() || '标签'
  const tops = topTitles(input.topSiteTitles)
  const count =
    typeof input.total === 'number' && input.total > 0
      ? `收录 ${input.total}${input.hasMore ? '+' : ''} 个站点`
      : '下的站点列表'
  const composed =
    `「${name}」标签${count}，按收录顺序排列` +
    (tops.length > 0 ? `，含 ${tops.join('、')} 等站点` : '') +
    '，可进入详情查看简介、分类与标签。'
  return listMetaDescription({ composed, rawDescription: input.rawDescription })
}

export function collectionMetaDescription(input: {
  title: string
  rawDescription?: string | null
  total?: number
  topSiteTitles?: string[]
}): string {
  const title = (input.title ?? '').trim() || '合集'
  const tops = topTitles(input.topSiteTitles)
  const count =
    typeof input.total === 'number' && input.total > 0
      ? `收录 ${input.total} 个站点`
      : '收录的站点'
  const composed =
    `「${title}」合集${count}，按策划顺序排列` +
    (tops.length > 0 ? `，含 ${tops.join('、')} 等站点` : '') +
    '，可进入详情查看简介、分类与标签。'
  return listMetaDescription({ composed, rawDescription: input.rawDescription })
}

/**
 * 首页 description 双口径合成（2026-12-02 W292 裁定校正，取代 W287 取数源）。
 *
 * 对外叙事数字一律双口径显式化，两个数各自真实、各自标注口径：
 * - totalCollected：**sites 表在架活跃口径**——sites 表在架且活跃站点数，SQL 判据
 *   deleted_at IS NULL AND status='active' AND enabled=1（categorySiteCounts 逐类
 *   聚合求和实算，与分类页/sitemap 的 active 判据同口径）；拆分算式实算（2026-12-02，
 *   data/navhub.db 只读）：在架 6040 = 活跃 6024 + broken 15 + pending 1；
 *   累计收录 6312 = 在架 6040 + 已下架（软删）272。
 * - curatedNavigable：**目录导航口径**——导航目录（navigation.json）递归可达的
 *   站点数（工作树含在途导入，HEAD/工作树双快照以台账为准）。
 * 两数均 >0 才合成；任一取不到（中枢降级/计数缺失）时退回 rawDescription 原文案，
 * 绝不编数字、绝不单说「5000+」虚标。rootCount 是大类数（排除「未分类」空桶）。
 */
export function homeMetaDescription(input: {
  brand: string
  rawDescription: string
  totalCollected: number
  curatedNavigable: number
  rootCount: number
}): string {
  const { brand, rawDescription, totalCollected, curatedNavigable, rootCount } = input
  const raw = (rawDescription ?? '').trim()
  if (totalCollected <= 0 || curatedNavigable <= 0) {
    // 退回原文案同样守 160 上限（与 site/category 同口径）；原文案为空时
    // 用品牌通用文案兜底，首页 description 绝不留空（空 description 会让
    // 搜索引擎自行摘句、分享卡无摘要）。通用文案不含数字，不编造计数。
    if (raw) return raw.slice(0, SITE_DESCRIPTION_MAX)
    const name = (brand ?? '').trim() || '本站'
    return `${name}网址导航：按大类与场景包整理 AI 工具、热门短剧、效率办公、学习考试与设计创作网站，输入一句需求即可找到顺手的网站。`.slice(
      0,
      SITE_DESCRIPTION_MAX,
    )
  }
  const roots = rootCount > 0 ? `按 ${rootCount} 个大类` : '按使用场景'
  // A-10：精选是目录口径（含在途收录），可能大于在架收录数；此时拼「精选 N」
  // 会读成子集大于全集的字面矛盾。只有精选 < 收录时才拼「其中精选」，
  // 否则只报在架收录数（中枢 active 口径，与分类页同源）。
  // 并集口径（A-10 × 文案人话化）：精选<收录才拼「其中精选…（首页目录）」，
  // 收录数标注「当前在架」；精选>=收录时不拼精选数，防子集大于全集的字面矛盾。
  const curatedPart =
    curatedNavigable < totalCollected
      ? `，其中精选 ${curatedNavigable} 个常用入口（首页目录）`
      : ''
  return (
    `${brand}收录 ${totalCollected} 个网站（当前在架）${curatedPart}，${roots}与场景包整理；` +
    `覆盖 AI 工具、热门短剧、效率办公、学习考试与设计创作，输入一句需求即可找到顺手的网站。`
  ).slice(0, SITE_DESCRIPTION_MAX)
}

/**
 * 首页 keywords 合成（2026-12-20 SEO 流量恢复）：后台配置只有 5 个词且含
 * 「语义检索」这类用户不搜的技术自述词。按真实搜索意图补齐：品牌词 +
 * 主词（网址导航/网址大全）+ 品类长尾（AI工具导航/免费AI工具/在线工具大全/
 * 短剧网站/效率工具/学习网站）+ 差异化长尾（网站平替/相似网站推荐）。
 * 每个词都有站内真实页面对应（分类/topic/similar/hot），不堆砌：
 * 配置词优先保留、去重、上限 15 个；配置已认真写满（≥12 个）时原样用。
 */
export const HOME_KEYWORDS_CORE = [
  '网址导航',
  '网址大全',
  'AI工具导航',
  'AI工具大全',
  '免费AI工具',
  '在线工具大全',
  '实用网站推荐',
  '热门网站排行榜',
  '短剧网站大全',
  '效率办公工具',
  '学习考试网站',
  '网站平替推荐',
  '相似网站推荐',
] as const

export function homeMetaKeywords(configured: string | null | undefined, brand: string): string {
  const fromConfig = (configured ?? '')
    .split(/[,，]/)
    .map((k) => k.trim())
    .filter(Boolean)
  if (fromConfig.length >= 12) return fromConfig.slice(0, 15).join(',')
  const merged: string[] = []
  const push = (k: string) => {
    const v = k.trim()
    if (v && !merged.includes(v)) merged.push(v)
  }
  if (brand.trim()) push(brand.trim())
  // 核心长尾优先于配置旧词，避免上限截断差异化词（平替/相似）
  for (const k of HOME_KEYWORDS_CORE) push(k)
  // 配置里的技术自述词不进搜索口径，其余保留
  for (const k of fromConfig) if (k !== '语义检索') push(k)
  return merged.slice(0, 15).join(',')
}

/**
 * /hot 榜单页 description 合成：条目数全部来自页面服务端实算取数
 * （/api/rank/trending 与 /api/plugins 的真实返回长度），中枢不可达时退回
 * 静态文案，不拿空榜单冒充「热榜」。
 */
export function hotMetaDescription(input: {
  siteEntries: number
  pluginEntries: number
}): string {
  const { siteEntries, pluginEntries } = input
  if (siteEntries <= 0) return '按热度排序的热门站点与插件排行'
  const pluginPart = pluginEntries > 0 ? `与 ${pluginEntries} 个插件` : ''
  return `今日热榜：${siteEntries} 个热门站点${pluginPart}按热度排序，` +
    '数据每 60 秒随中枢重算，抓取时即当时实态。'
}

/**
 * /brief 简报页 description 合成：条目数来自 loadBriefToday 的真实返回
 * （hotPicks/newSites 数组长度），中枢不可达（brief 为 null）时由调用方走
 * noindex 降级壳，本函数不参与。
 */
export function briefMetaDescription(input: {
  hotPicks: number
  newSites: number
}): string {
  const { hotPicks, newSites } = input
  if (hotPicks <= 0) return '每天一份的站内简报：全网热榜、站内新收录与在追短剧提醒汇总成一页。'
  const newPart = newSites > 0 ? `、站内新收录 ${newSites} 个站点` : ''
  return `小猫猫每日简报：全网热榜精选 ${hotPicks} 条${newPart}与在追短剧提醒，一页看完今天值得看的。`
}

/** 核验事实信封的最小结构（与 lib/site-decision SiteToolFactField 同形，结构化传入避免 seo 层反向依赖） */
export interface MetaFactField {
  field: string
  status: string
  value: unknown
  verifiedAt: string | null
  stale: boolean
}

const META_CN_LABELS: Record<string, string> = {
  direct: '国内可直连',
  needs_proxy: '需特殊网络环境',
  blocked: '国内不可用',
}

const META_COMMERCIAL_LABELS: Record<string, string> = {
  allowed: '可商用（须合官方条款）',
  paid_only: '付费后可商用',
  not_allowed: '不可商用',
  separate_license: '需单独授权',
}

/**
 * 详情摘要核验事实后缀（战略轮次27）：只用 verified 且未 stale 的字段，
 * 优先级 国内可用 > 商用 > 免费额度 > 起价，最多三项，带最近核验日期。
 * pending/unavailable/stale 一律不进摘要——摘要是搜索与 AI 摘引的第一层，
 * 把未核验或已过期事实写进去等于用品牌背书猜测。无合格字段回空串。
 */
export function verifiedFactMetaSuffix(fields: MetaFactField[] | null | undefined): string {
  if (!Array.isArray(fields)) return ''
  const fresh = new Map<string, MetaFactField>()
  for (const f of fields) {
    if (f && f.status === 'verified' && !f.stale && typeof f.field === 'string') {
      fresh.set(f.field, f)
    }
  }
  const parts: string[] = []
  const cn = fresh.get('cnAvailability')
  if (cn && typeof cn.value === 'string' && META_CN_LABELS[cn.value]) {
    parts.push(META_CN_LABELS[cn.value])
  }
  const com = fresh.get('commercialUse')
  if (com && typeof com.value === 'string' && META_COMMERCIAL_LABELS[com.value]) {
    parts.push(META_COMMERCIAL_LABELS[com.value])
  }
  const free = fresh.get('freeQuota')
  if (free && typeof free.value === 'string' && free.value.trim()) {
    parts.push(`免费额度：${free.value.trim().slice(0, 28)}`)
  }
  const price = fresh.get('startingPrice')
  if (parts.length < 3 && price && price.value && typeof price.value === 'object') {
    const p = price.value as { amountMinor?: unknown; currency?: unknown; period?: unknown }
    if (typeof p.amountMinor === 'number' && typeof p.currency === 'string' && p.currency) {
      const period = p.period === 'month' ? '/月' : p.period === 'year' ? '/年' : ''
      parts.push(`${p.currency} ${p.amountMinor / 100}${period} 起`)
    }
  }
  if (parts.length === 0) return ''
  const dates = [...fresh.values()]
    .map((f) => (typeof f.verifiedAt === 'string' ? f.verifiedAt.slice(0, 10) : ''))
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort()
  const datePart = dates.length > 0 ? `（${dates[dates.length - 1]} 核验）` : '（已核验）'
  return `核验事实${datePart}：${parts.slice(0, 3).join('；')}。`
}
