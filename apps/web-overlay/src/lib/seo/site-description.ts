import type { HubSite } from '@/lib/navhub-api/types';
import { directSubLinks, sortSubLinks } from '../site-sub-links'
import { clampMetaTitle } from './meta-title'

/**
 * 扩写门槛（2026-12-24 ㉓规格）：种子句 <120 字进入真实字段槽位拼装，
 * ≥120 字视为编辑已写满、原样用（截 160）。旧门槛 20 使 20–40 字一句话
 * 种子原样输出，详情摘要均值约 31 字、信息量低且不带分类/标签/子站。
 */
export const SITE_DESCRIPTION_MIN = 120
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
 * 站点详情 meta description 扩写（2026-12-24 ㉓规格，目标带 120–160）：
 * 种子句 <120 字时保留原句开头，按槽位拼真实字段——子站常用入口
 * （actions 经 directSubLinks+sortSubLinks，与详情页可见区块同源同序）、
 * 分类/标签、唯一允许的全站共用导航句、核验事实后缀；槽位缺数据整槽
 * 省略，分类缺失不再退「导航」凑字。拼后仍 <120 是诚实降级（宁短勿假），
 * 禁填充语/同义重复凑字；超 160 按槽位优先级整槽丢弃（先导航句、再减
 * 子站 label、再减标签），不 slice 硬切半句，broken 前缀与本义句不截。
 * 不编造评分、排名、流量宣称，价格只许走核验事实通道。
 *
 * 同名站消歧：metadata 层拿不到同名组判定数据，简化口径为全档带
 * hostname 槽（真实标识、种子已含域名时省略）——200 站抽样实测无此槽
 * 时同种子同分类站产出完全相同的摘要（7/188），且 B 档中位仅 72 字；
 * 带域名后重复清零、中位进 80+（证据见 PR 抽样统计）。
 */
export interface SiteMetaDescriptionOptions {
  /** broken 站失效明示前缀（brokenSiteNotice.summary），居首且完整保留 */
  brokenSummary?: string | null
}

const SITE_NAV_SLOT = '本页提供官网入口、简介与同类站点导航。'

function hostnameOf(url: string | null | undefined): string {
  if (!url) return ''
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

export function siteMetaDescription(
  site: Pick<HubSite, 'title' | 'description' | 'seoDescription' | 'tags'> & {
    url?: string | null
    actions?: HubSite['actions']
  },
  categoryName: string | null,
  factFields?: MetaFactField[] | null,
  options?: SiteMetaDescriptionOptions,
): string {
  // seoDescription 三档（2026-12-25 线253 brief B期，长度 JS .length，
  // 编辑文案居首只追加不改写）：≥120 原样用（保留现行截断，仅装得下
  // 时追加 hostname 消歧槽）；60–119 作种子追加 hostname+分类/标签槽；
  // <60 或缺失时种子取 seo 与 description 较长者（等长取 seo），
  // 种子≥120 走≥120档、<120 走下方全槽位扩写。旧口径任意非空 seo
  // 绕扩写，短 seo 原样输出致摘要过薄、同文案异站完全重复。
  const seo = (site.seoDescription ?? '').trim()
  const desc = (site.description ?? '').trim()
  const raw =
    seo.length >= 60 ? seo : seo.length >= desc.length ? seo : desc
  const broken = (options?.brokenSummary ?? '').trim()
  // 核验事实后缀：预留后缀长度，后缀本身过长（>90）时放弃，宁缺勿挤正文。
  const factRaw = verifiedFactMetaSuffix(factFields)
  const factSuffix = factRaw.length > 0 && factRaw.length <= 90 ? factRaw : ''
  const hostname = hostnameOf(site.url)

  // ≥120 档：原样用，只为 broken 前缀/事实后缀预留长度截正文；
  // 正文不含 hostname 且 broken+正文+hostname槽+fact ≤160 时才追加
  // hostname 槽消歧，超限不追加、不截正文换槽。
  if (raw.length >= SITE_DESCRIPTION_MIN) {
    const budget = SITE_DESCRIPTION_MAX - broken.length - factSuffix.length
    const body =
      raw.length <= budget
        ? raw
        : raw.slice(0, Math.max(0, budget - 1)).replace(/[。？！.!?]?$/, '。')
    const hostnameSlot =
      hostname && !body.includes(hostname) ? `官网域名：${hostname}。` : ''
    const withSlot = `${broken}${body}${hostnameSlot}${factSuffix}`
    return (withSlot.length <= SITE_DESCRIPTION_MAX
      ? withSlot
      : `${broken}${body}${factSuffix}`
    ).slice(0, SITE_DESCRIPTION_MAX)
  }

  // 60–119 档（仅 seo 种子）：seo + hostname槽 + 分类/标签槽，
  // 不拼子站槽/导航句。超160丢弃序写死：减标签（逐个）→丢标签→
  // 丢fact后缀→丢分类槽→丢hostname槽→仍超才按≥120口径截种子；
  // 禁 slice 槽位半句，broken 前缀完整保留。
  if (seo.length >= 60) {
    const title = (site.title ?? '').trim()
    const category = categoryName?.trim() || ''
    let useTags = [...new Set((site.tags ?? []).map((t) => t.trim()).filter(Boolean))]
      .filter((t) => t !== title && t !== category)
      .slice(0, 4)
    let includeFact = factSuffix.length > 0
    let includeCategorySlot = true
    let includeHostnameSlot = Boolean(hostname) && !seo.includes(hostname)
    const seedSentence = /[。？！.!?]$/.test(seo) ? seo : `${seo}。`
    const buildMid = (): string => {
      const catTagSlot = !includeCategorySlot
        ? ''
        : category
          ? `收录于${category}分类${useTags.length > 0 ? `，标签：${useTags.join('、')}` : ''}。`
          : useTags.length > 0
            ? `标签：${useTags.join('、')}。`
            : ''
      return `${broken}${seedSentence}${includeHostnameSlot ? `官网域名：${hostname}。` : ''}${catTagSlot}${includeFact ? factSuffix : ''}`
    }
    let composedMid = buildMid()
    while (composedMid.length > SITE_DESCRIPTION_MAX) {
      if (useTags.length > 1) useTags = useTags.slice(0, -1)
      else if (useTags.length === 1) useTags = []
      else if (includeFact) includeFact = false
      else if (includeCategorySlot && category) includeCategorySlot = false
      else if (includeHostnameSlot) includeHostnameSlot = false
      else break
      composedMid = buildMid()
    }
    if (composedMid.length > SITE_DESCRIPTION_MAX) {
      const budget = SITE_DESCRIPTION_MAX - broken.length
      const body = seedSentence
        .slice(0, Math.max(0, budget - 1))
        .replace(/[。？！.!?]?$/, '。')
      return `${broken}${body}`.slice(0, SITE_DESCRIPTION_MAX)
    }
    return composedMid
  }

  const title = (site.title ?? '').trim()
  const category = categoryName?.trim() || ''
  // 标签：去重、去与站名/分类名重复，取前 4（规格 §2）。
  const tags = [...new Set((site.tags ?? []).map((t) => t.trim()).filter(Boolean))]
    .filter((t) => t !== title && t !== category)
    .slice(0, 4)
  // 子站 label：知名度前 4；label 与站名相同、或为站名子串（不提供新
  // 信息）时剔除；「百度地图」这类站名+功能名的 label 保留——按字面
  // 「互为子串」会把生态大站子站槽整槽剔空，与规格意图相悖。
  // 同 label 不同 URL 去重（2026-12-24 复核小瑕疵）：摘要里重复入口名是噪音。
  const allLabels = [
    ...new Set(
      sortSubLinks(directSubLinks(site.actions))
        .map((link) => link.label.trim())
        .filter((label) => label && label !== title && !title.includes(label)),
    ),
  ]
  const labels = allLabels.slice(0, 4)

  const seedSentence = raw
    ? /[。？！.!?]$/.test(raw)
      ? raw
      : `${raw}。`
    : ''
  // hostname 消歧槽（全档）：种子已含域名时不重复。
  const hostnameSlot =
    seedSentence && hostname && !seedSentence.includes(hostname)
      ? `官网域名：${hostname}。`
      : ''

  let useLabels = labels
  let useTags = tags
  // 导航句降级（线253 brief）：仅非导航拼装长度（含 broken+fact）<80
  // 时保留，≥80 整槽省略——全站共用句在信息量已足的摘要里是骨架噪音，
  // 薄样本保留防整删。超160既有丢弃序不变（导航句仍最先丢）。
  let includeNav = false
  let includeFact = factSuffix.length > 0
  let includeCategorySlot = true
  const build = (): string => {
    const subSlot =
      useLabels.length > 0
        ? // 「等」只在有未展示 label 时加（截断取 4 或超长减 label 后）；
          // 全展示仍加「等」会暗示还有未列入口（2026-12-24 复核必修）。
          `常用入口：${useLabels.join('、')}${allLabels.length > useLabels.length ? '等' : ''}。`
        : ''
    const catTagSlot = !includeCategorySlot
      ? ''
      : category
        ? `收录于${category}分类${useTags.length > 0 ? `，标签：${useTags.join('、')}` : ''}。`
        : useTags.length > 0
          ? `标签：${useTags.join('、')}。`
          : ''
    const slots = `${subSlot}${catTagSlot}`
    // D 档空种子：「{title}（{hostname}）：」+槽位；无槽位时句号收尾接导航句。
    const base = seedSentence
      ? `${seedSentence}${hostnameSlot}`
      : `${title}${hostname ? `（${hostname}）` : ''}${slots ? '：' : '。'}`
    return `${broken}${base}${slots}${includeNav ? SITE_NAV_SLOT : ''}${includeFact ? factSuffix : ''}`
  }
  includeNav = build().length < 80
  let composed = build()
  while (composed.length > SITE_DESCRIPTION_MAX) {
    if (includeNav) includeNav = false
    else if (useLabels.length > 1) useLabels = useLabels.slice(0, -1)
    else if (useTags.length > 1) useTags = useTags.slice(0, -1)
    else if (useLabels.length === 1) useLabels = []
    else if (useTags.length === 1) useTags = []
    else if (includeFact) includeFact = false
    else if (includeCategorySlot && category) includeCategorySlot = false
    else break
    composed = build()
  }
  // 病理兜底：broken+本义句本身超上限时才硬截（正常数据走不到）。
  return composed.slice(0, SITE_DESCRIPTION_MAX)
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
