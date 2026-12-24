import type { MetadataRoute } from 'next'
import { categoryUrlKey, isHiddenCategory } from './category-url'
import { MIN_SITES_FOR_CATEGORY_INDEX, MIN_SITES_FOR_TAG_INDEX } from './thresholds'

/**
 * sitemap 条目纯函数。
 *
 * 抽成纯函数的目的：sitemap 生成涉及「去重 / 阈值过滤 / 时间戳降级」三类容易
 * 静默出错的逻辑，接在单测里比在生成时肉眼检查可靠得多（沿用 test/sitemap.test.ts
 * 对插件条目的做法）。
 *
 * 不写 changeFrequency/priority：Google 明确忽略两字段，线上实测
 * 7,463 条 URL 中两字段合计 410,462 B（占 sitemap 1,298,464 B 的 32%），
 * 纯属传输与解析浪费；只保留 loc + 真实 lastModified。
 *
 * 两条实测事实，改这里前先读：
 * - `/api/sites` 与 `/api/tags` 返回**裸数组**，不是 `{ items, total }`；
 * - 标签的计数字段是 `count`，不是 `siteCount`。
 */

export interface SiteRef {
  id: string
  /** 站点 URL（view=sitemap 提供）；平替种子同源判定按域名匹配目标站 */
  url?: string | null
  updatedAt?: number | null
  /** 分类计数的双指针（建站时父级与子级都挂；计数只取主指针） */
  categoryId?: string | null
  subCategoryId?: string | null
  /** 停用站点与 search 一样不对外可见，不能进 sitemap，也不能凑分类达标数 */
  enabled?: boolean | null
}

export interface TagRef {
  slug: string
  count?: number | null
}

export interface CollectionRef {
  slug: string
  enabled?: boolean | null
  updatedAt?: number | null
  /** 合集内站点数；接口运行时带此字段，明确为 0 时不进 sitemap（与列表页 visibleCols 同口径） */
  siteCount?: number | null
}

export interface CategoryRef {
  id: string
  /** URL 标识；历史行可能为空，此时退回 id 保证不产死链 */
  slug?: string | null
  enabled?: boolean | null
  /** `/api/categories` 实际返回 updatedAt；有值就写 lastModified */
  updatedAt?: number | null
  /**
   * 父级 id。`categoryEntries` 自己不读它——但一级根的计数必须是后代聚合，
   * 调用方要用 `descendantSiteCounts(categories, counts)` 才能拿到非 0 的根计数。
   */
  parentId?: string | null
}

/**
 * 进 sitemap 的静态页（/category 随分类 hub 上线）。
 *
 * `/videos` 收录：视频库实测是真实内容（video_items 5578 条，含 platform /
 * duration_sec / quality_score），不是占位；页面也已改为 index:true。
 * 此前「仍是占位内容 → noindex 并移出 sitemap」的判据不成立，判据与 robots 一起改。
 */
export const STATIC_PATHS = [
  '/',
  '/marketplace',
  '/hot',
  '/brief',
  '/drama',
  '/tags',
  '/collections',
  '/category',
  '/graph',
  // 平替枢纽：可索引、canonical 自指（?q= 变体 noindex 在页面层），
  // P0 平替词簇承接页，此前不在 sitemap 只能靠内链被发现（#884 登记跟进）。
  '/similar',
  '/sites',
  '/videos',
  '/scenes',
  '/about',
  '/privacy',
  '/terms',
] as const

/** origin 归一：去掉末尾斜杠，避免拼出 `//` 这类重复斜杠 URL */
function normOrigin(origin: string): string {
  return origin.replace(/\/+$/, '')
}

/** 时间戳非法（NaN / 负数 / 未来）时不写 lastModified，宁缺勿错。 */
export function toDate(value: number | null | undefined): Date | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  const ms = value > 1e12 ? value : value * 1000 // 兼容秒级与毫秒级
  if (ms > Date.now() + 24 * 3600 * 1000) return undefined
  return new Date(ms)
}

/**
 * 生成 sitemap 的静态入口。
 * @param origin 站点根地址
 * @returns 静态页的 sitemap 条目
 */
export function staticEntries(origin: string): MetadataRoute.Sitemap {
  const base = normOrigin(origin)
  return STATIC_PATHS.map((p) => ({
    url: `${base}${p}`,
  }))
}

/**
 * 生成 sitemap 的站点详情页入口：去重、跳过禁用站点。
 * @param origin 站点根地址
 * @param sites 站点引用（含 id、启用态与更新时间）
 * @returns 站点详情页的 sitemap 条目
 */
export function siteEntries(origin: string, sites: SiteRef[]): MetadataRoute.Sitemap {
  const seen = new Set<string>()
  const out: MetadataRoute.Sitemap = []
  for (const s of sites ?? []) {
    const id = typeof s?.id === 'string' ? s.id.trim() : ''
    if (!id || s?.enabled === false || seen.has(id)) continue
    seen.add(id)
    out.push({
      url: `${normOrigin(origin)}/site/${encodeURIComponent(id)}`,
      ...(toDate(s.updatedAt) ? { lastModified: toDate(s.updatedAt) } : {}),
    })
  }
  return out
}

/**
 * 生成 sitemap 的标签页入口：站点数不足下限的标签不入 sitemap。
 * @param origin 站点根地址
 * @param tags 标签引用（含 slug 与站点数）
 * @param minSites 标签入选的最少站点数，默认取常量下限
 * @returns 标签页的 sitemap 条目
 */
export function tagEntries(
  origin: string,
  tags: TagRef[],
  minSites: number = MIN_SITES_FOR_TAG_INDEX,
): MetadataRoute.Sitemap {
  const seen = new Set<string>()
  const out: MetadataRoute.Sitemap = []
  for (const t of tags ?? []) {
    const slug = typeof t?.slug === 'string' ? t.slug.trim() : ''
    const count = typeof t?.count === 'number' ? t.count : 0
    if (!slug || count < minSites || seen.has(slug)) continue
    seen.add(slug)
    out.push({
      url: `${normOrigin(origin)}/tags/${encodeURIComponent(slug)}`,
    })
  }
  return out
}

/** 分类计数：只按主指针（category_id），与类目页 search、/api/categories/counts 同口径 */
export function countCategorySites(sites: SiteRef[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const site of sites ?? []) {
    // 停用站点在 search 里不可见，不能凑分类达标数；否则 sitemap 会提交
    // 一个实际 404 的分类页。
    if (site?.enabled === false) continue
    // 单主指针：副指针（subCategoryId）在浏览侧不可见，计入会让一级根的
    // 子树合计重复计算同根副指针站点（如 jobs-and-career 11 → 13），
    // 产出指向 404 的 sitemap 条目。
    const id = site.categoryId
    if (typeof id === 'string' && id.trim()) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return counts
}

/**
 * 分类 hub 条目：只收录 enabled 且存活站点数达标的分类。
 *
 * URL 用 slug 形态（`/category/{slug}`）：sitemap 是「告诉爬虫哪批 URL 值得
 * 长期抓」的清单，提交 uuid 等于把 301 前的旧地址再喂一遍。
 * 计数由调用方提供：叶子用主指针 `category_id` 的自身计数，
 * **一级根必须传后代聚合值**（`descendantSiteCounts`）——新树站点只挂叶子，
 * 原始计数里每个根都是 0，不聚合就是「18 个根全站缺席」。
 * 详情页对未达标分类直接 404，这里若照单全收就是主动提交死链。
 * 「未分类」不提交：它是归类失败的兜底桶，不是可浏览入口。
 */
export function categoryEntries(
  origin: string,
  categories: CategoryRef[],
  counts: Map<string, number> | null,
  minSites: number = MIN_SITES_FOR_CATEGORY_INDEX,
): MetadataRoute.Sitemap {
  const seen = new Set<string>()
  const out: MetadataRoute.Sitemap = []
  for (const c of categories ?? []) {
    const id = typeof c?.id === 'string' ? c.id.trim() : ''
    if (!id || c?.enabled === false || isHiddenCategory(c)) continue
    const key = categoryUrlKey(c)
    if (seen.has(key)) continue
    if ((counts?.get(id) ?? 0) < minSites) continue
    seen.add(key)
    const lastModified = toDate(c.updatedAt)
    out.push({
      url: `${normOrigin(origin)}/category/${encodeURIComponent(key)}`,
      ...(lastModified ? { lastModified } : {}),
    })
  }
  return out
}

/**
 * 生成 sitemap 的合集页入口：去重、跳过禁用合集。
 * @param origin 站点根地址
 * @param collections 合集引用（含 slug、启用态与更新时间）
 * @returns 合集页的 sitemap 条目
 */
export function collectionEntries(origin: string, collections: CollectionRef[]): MetadataRoute.Sitemap {
  const seen = new Set<string>()
  const out: MetadataRoute.Sitemap = []
  for (const c of collections ?? []) {
    const slug = typeof c?.slug === 'string' ? c.slug.trim() : ''
    if (!slug || c?.enabled === false || c?.siteCount === 0 || seen.has(slug)) continue
    seen.add(slug)
    const lastModified = toDate(c.updatedAt)
    out.push({
      url: `${normOrigin(origin)}/collections/${encodeURIComponent(slug)}`,
      ...(lastModified ? { lastModified } : {}),
    })
  }
  return out
}

/** 场景接口（GET /api/scenes）摘要里 sitemap 需要的最小形状 */
export interface SceneRef {
  id: string
  /** 页面所含站点最近更新时间（毫秒戳）；接口按真实召回算，无站点时缺省 */
  updatedAt?: number | null
  /** 场景内站点数；明确为 0 时详情页 noindex（#1126 口径），sitemap 同步不提交，未知保留 */
  siteCount?: number | null
}

/**
 * 场景落地页条目（/scenes/{id}）：lastmod 用接口给的真实更新时间
 * （页面站点 updatedAt 最大值），没有就不写——不拿生成时刻冒充内容更新。
 */
export function sceneEntries(origin: string, scenes: SceneRef[]): MetadataRoute.Sitemap {
  const seen = new Set<string>()
  const out: MetadataRoute.Sitemap = []
  for (const s of scenes ?? []) {
    const id = typeof s?.id === 'string' ? s.id.trim() : ''
    if (!id || s?.siteCount === 0 || seen.has(id)) continue
    seen.add(id)
    const lastModified = toDate(s.updatedAt)
    out.push({
      url: `${normOrigin(origin)}/scenes/${encodeURIComponent(id)}`,
      ...(lastModified ? { lastModified } : {}),
    })
  }
  return out
}

/**
 * 平替详情页精选种子（/similar/{domain}）：P0 平替词簇长尾承接页。
 *
 * 线上旧部署 sitemap 长期在册这 5 条（2026-12-22 06:47 实测完整态
 * 7,642 条中 similar 族 6 条 = 枢纽 + 本表 5 条），main 重写 sitemap 时
 * 只保留了枢纽 /similar，详情页种子丢失——部署后这 5 个已提交 URL 将
 * 失去 sitemap 发现通道，只剩内链（#1112 已补详情页 SSR 内链）。
 * 本表恢复已提交种子，不扩围：任意域名都能拼出 /similar/{domain}，
 * 零命中页靠页面层 noindex 兜底；把全部站点域名批量提交等于制造
 * 数千张机器生成的平替薄页，扩围须先有命中数/质量门数据再议。
 * 种子增删须有实测依据（页面有真实命中、可索引），不凭感觉加词。
 */
export const SIMILAR_SEED_DOMAINS = [
  'cursor.com',
  'midjourney.com',
  'notion.so',
  'chatgpt.com',
  'deepseek.com',
] as const

/** 域名形状校验：小写主机名（可含连字符与多级子域），拒绝 scheme/路径/空白/端口 */
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/

/** URL → 可注册域名（去 www/子域；com.cn 等双段后缀取三段），解析失败回空串 */
function registrableDomainOf(url: string | null | undefined): string {
  if (typeof url !== 'string' || !url.trim()) return ''
  let host = ''
  try {
    host = new URL(url.trim()).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
  const parts = host.split('.').filter(Boolean)
  if (parts.length <= 2) return host
  const lastTwo = parts.slice(-2).join('.')
  return /^(com|org|net|gov|edu|ac|co)\.[a-z]{2}$/.test(lastTwo)
    ? parts.slice(-3).join('.')
    : lastTwo
}

/**
 * 生成 sitemap 的平替详情页入口：去重、跳过非法域名。
 *
 * 传 sites（sitemap 已取的同一份活跃站点清单）时做同源资格判定，
 * 不逐种子发 lookup 请求：目标站必须在册启用、且同主分类至少有
 * 一个启用候选——同分类候选在详情本地报告里必然计分入围
 * （categoryScore=1，校准分 ≥20），故入地图的种子详情必有内容
 * 回 200 自 canonical；目标缺席/停用/同分类孤站的种子详情零命中
 * 真 404，绝不提交。判定保守：靠标签/语义命中的种子会被漏掉，
 * 漏提交可接受，提交死链不可接受。不传 sites 保留纯清单口径
 * （仅供单测与无清单调用方，sitemap 接线必须传）。
 * @param origin 站点根地址
 * @param domains 精选域名清单，默认取 SIMILAR_SEED_DOMAINS
 * @param sites 同一份活跃站点清单（view=sitemap 形状）
 * @returns 平替详情页的 sitemap 条目
 */
export function similarEntries(
  origin: string,
  domains: readonly string[] = SIMILAR_SEED_DOMAINS,
  sites?: readonly SiteRef[],
): MetadataRoute.Sitemap {
  const eligible = (domain: string): boolean => {
    if (!sites) return true
    const enabled = sites.filter((s) => s && s.enabled !== false)
    const target = enabled.find((s) => registrableDomainOf(s.url) === domain)
    if (!target || !target.categoryId) return false
    return enabled.some((s) => s.id !== target.id && s.categoryId === target.categoryId)
  }
  const seen = new Set<string>()
  const out: MetadataRoute.Sitemap = []
  for (const raw of domains ?? []) {
    const domain = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
    if (!domain || !DOMAIN_RE.test(domain) || seen.has(domain)) continue
    seen.add(domain)
    if (!eligible(domain)) continue
    out.push({
      url: `${normOrigin(origin)}/similar/${encodeURIComponent(domain)}`,
    })
  }
  return out
}
