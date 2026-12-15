import type { HubSite } from '@/lib/navhub-api'

export const SITE_DESCRIPTION_MIN = 20
export const SITE_DESCRIPTION_MAX = 160

/**
 * 站点详情 meta description：原始描述够长就直接用；短于 20 字时**保留原句
 * 开头**、只补分类/标签等真实字段扩展到可读长度（与 categoryMetaDescription
 * 同一范式）。旧版整句丢弃换模板，导致 201/298 站（67.4%）的搜索摘要与分享
 * 卡片千篇一律、看不出各站是干什么的；业界共识也是每页摘要必须唯一具体，
 * 重复模板是最常见的失败。不编造评分、排名、安装量，也不使用「最好 / 必备 /
 * 第一」这类词。空描述时仍用站点名 + 真实字段兜底，绝不留白。
 */
export function siteMetaDescription(
  site: Pick<HubSite, 'title' | 'description' | 'tags'>,
  categoryName: string | null,
): string {
  const raw = (site.description ?? '').trim()
  if (raw.length >= SITE_DESCRIPTION_MIN) return raw.slice(0, SITE_DESCRIPTION_MAX)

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
    return `${raw}${sep}${suffix}`.slice(0, SITE_DESCRIPTION_MAX)
  }
  return `${site.title}：${suffix}`.slice(0, SITE_DESCRIPTION_MAX)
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
  if (/(大全|导航)$/.test(n)) return n
  // 双口径裁定（2026-12-02 W287）：total 必须是 categoryPageTotal 实算真值、
  // year 取运行时当前年——两数都真实才拼数字；任一缺失退回无数字模板，
  // 绝不拿估算或写死年份冒充「最新」。
  if (typeof total === 'number' && total > 0 && typeof year === 'number' && year > 0) {
    return `${total} 个${n}网站大全（${year}年最新）`
  }
  return `${n}网站大全`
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
  if (totalCollected <= 0 || curatedNavigable <= 0) return rawDescription
  const roots = rootCount > 0 ? `按 ${rootCount} 个大类` : '按使用场景'
  return (
    `${brand}收录 ${totalCollected} 个网站（在架活跃口径），` +
    `精选 ${curatedNavigable} 个可导航（目录导航口径），${roots}与场景包整理；` +
    `覆盖 AI 工具、热门短剧、效率办公、学习考试与设计创作，输入一句需求即可找到顺手的网站。`
  )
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

/** 标签自带描述达到该长度视为人工精选，原样采用 */
export const TAG_DESCRIPTION_MIN = 25

/**
 * 标签详情页 meta description（2026-12-13 SEO 关键词打磨）：
 * 此前 650+ 无人工描述的标签页共用同一条无关键词模板，SERP 区分度极低。
 * 现在与 categoryMetaDescription 同口径：有足够长的人工描述直接用；
 * 否则拼入真实收录数、代表站点名与关联主题标签，绝不编造评分或排名。
 */
export function tagMetaDescription(input: {
  name: string
  rawDescription?: string | null
  siteCount: number
  truncated?: boolean
  topSiteTitles?: string[]
  relatedNames?: string[]
}): string {
  const raw = (input.rawDescription ?? '').trim()
  if (raw.length >= TAG_DESCRIPTION_MIN) return raw.slice(0, SITE_DESCRIPTION_MAX)

  const name = (input.name ?? '').trim() || '主题'
  const tops = (input.topSiteTitles ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 4)
  const related = (input.relatedNames ?? []).map((s) => s.trim()).filter(Boolean).slice(0, 3)

  const countPart =
    input.siteCount > 0
      ? input.truncated
        ? `已展示 ${input.siteCount}+ 个优质网站`
        : `收录 ${input.siteCount} 个优质网站`
      : '聚合相关实用网站与工具'

  let composed = `「${name}」相关网站推荐与工具合集：${countPart}`
  if (tops.length > 0) composed += `，代表站点包含 ${tops.join('、')}`
  if (related.length > 0) composed += `；关联主题：${related.join('、')}`
  composed += '。可直达官网并查看简介与同类平替。'

  const merged = raw.length >= 8 ? `${raw}。${composed}` : composed
  return merged.slice(0, SITE_DESCRIPTION_MAX)
}
