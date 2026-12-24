import type { MetadataRoute } from 'next'
import { categoryUrlKey, isHiddenCategory } from './category-url'
import { siteDetailKey } from './site-url'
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
  /** 详情 URL 标识；缺失（回填前过渡行）退 id，见 site-url.ts */
  slug?: string | null
  updatedAt?: number | null
  /** 真实创建时间；种子行 updatedAt 常为 0/null，lastmod 回退它（与插件 publishedAt 同口径） */
  createdAt?: number | null
  /** 分类计数的双指针（建站时父级与子级都挂；计数只取主指针） */
  categoryId?: string | null
  subCategoryId?: string | null
  /** 停用站点与 search 一样不对外可见，不能进 sitemap，也不能凑分类达标数 */
  enabled?: boolean | null
}

export interface TagRef {
  slug: string
  count?: number | null
  /** 标签下存活站点最新真实更新时间（接口聚合；无站点时回退标签 created_at） */
  updatedAt?: number | null
}

export interface CollectionRef {
  slug: string
  enabled?: boolean | null
  updatedAt?: number | null
  /** 合集内站点数；接口运行时带此字段，明确为 0 时不进 sitemap（与列表页 visibleCols 同口径） */
  siteCount?: number | null
  /** 成员站真实更新 max（接口聚合，只算可见成员）；全无真实日期为 null（S2-C） */
  memberMaxUpdatedAt?: number | null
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
  // 插件分类浏览：页面可索引（canonical 自指、无 noindex）、站内有入链
  // （首页 spotlight + 分类页），此前不在 sitemap（#844 量化发现的 sitemap 孤儿）。
  '/marketplace/categories',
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
  // 英文入口（INT 波次）：/en 真实英文页，canonical 自指、hreflang 双向。
  '/en',
  '/changelog',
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

/** 一组真实时间戳的最大值（毫秒归一后比较）；全非法返回 null。枢纽页聚合 lastmod 用。 */
export function maxTimestamp(
  values: Iterable<number | null | undefined>,
): number | null {
  let max: number | null = null
  for (const v of values) {
    const d = toDate(v)
    if (d && (max === null || d.getTime() > max)) max = d.getTime()
  }
  return max
}

/**
 * 生成 sitemap 的静态入口。
 * @param origin 站点根地址
 * @param lastModifiedByPath 枢纽页真实聚合时间（成员最新更新 / changelog 最新日期），
 *   按路径给；未给或非法的静态页不写 lastModified，绝不拿生成时刻造假。
 * @returns 静态页的 sitemap 条目
 */
export function staticEntries(
  origin: string,
  lastModifiedByPath?: Record<string, number | string | null | undefined>,
): MetadataRoute.Sitemap {
  const base = normOrigin(origin)
  return STATIC_PATHS.map((p) => {
    const raw = lastModifiedByPath?.[p]
    const lastModified =
      typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw)
        ? new Date(`${raw}T00:00:00Z`)
        : toDate(typeof raw === 'number' ? raw : null)
    return {
      url: `${base}${p}`,
      ...(lastModified && !Number.isNaN(lastModified.getTime()) ? { lastModified } : {}),
    }
  })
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
    // updatedAt 缺失/为 0（种子行 live 实测 1129 条）回退真实 createdAt，皆无才省略
    const lastModified = toDate(s.updatedAt) ?? toDate(s.createdAt)
    out.push({
      url: `${normOrigin(origin)}/site/${encodeURIComponent(siteDetailKey(s))}`,
      ...(lastModified ? { lastModified } : {}),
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
    const lastModified = toDate(t.updatedAt)
    out.push({
      url: `${normOrigin(origin)}/tags/${encodeURIComponent(slug)}`,
      ...(lastModified ? { lastModified } : {}),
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
 * 每分类成员站真实更新时间的最大值（毫秒），与 `countCategorySites` 同口径：
 * 只认主指针、停用站不算。站点真实日期与 `siteEntries` 同口径
 * （updatedAt → createdAt 回退，非法/未来不计）。
 * 无真实日期的分类不入表——调用方据此省略 lastmod，绝不造假。
 * 根分类要含后代成员，调用方再走 `descendantMaxTimestamps` 聚合
 * （与计数走 `descendantSiteCounts` 对称）。
 */
export function categoryMemberMaxTimestamps(sites: SiteRef[]): Map<string, number> {
  const max = new Map<string, number>()
  for (const site of sites ?? []) {
    if (site?.enabled === false) continue
    const id = site.categoryId
    if (typeof id !== 'string' || !id.trim()) continue
    const date = toDate(site.updatedAt) ?? toDate(site.createdAt)
    if (!date) continue
    const ms = date.getTime()
    if (ms > (max.get(id) ?? 0)) max.set(id, ms)
  }
  return max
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
 *
 * lastmod = max(分类行 updatedAt, 成员站真实 max)：只取行日期时成员
 * 增删改不反映，分类页长期虚假陈旧（115 缺陷 B）。`memberMaxTimestamps`
 * 由调用方给后代聚合值（`descendantMaxTimestamps(categories,
 * categoryMemberMaxTimestamps(sites))`，与计数聚合对称）；未给时退回
 * 行日期。两者皆无真实日期则省略，绝不拿生成时刻造假。
 */
export function categoryEntries(
  origin: string,
  categories: CategoryRef[],
  counts: Map<string, number> | null,
  minSites: number = MIN_SITES_FOR_CATEGORY_INDEX,
  memberMaxTimestamps?: Map<string, number> | null,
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
    const lastModified = toDate(maxTimestamp([c.updatedAt, memberMaxTimestamps?.get(id)]))
    out.push({
      url: `${normOrigin(origin)}/category/${encodeURIComponent(key)}`,
      ...(lastModified ? { lastModified } : {}),
    })
  }
  return out
}

/**
 * 生成 sitemap 的合集页入口：去重、跳过禁用合集。
 * lastmod = max(合集行 updatedAt, 成员站真实 max memberMaxUpdatedAt)，
 * 与 category S2-B 同口径：只取行日期时成员增删改不反映、合集页虚假
 * 陈旧（115 缺陷 C）。成员 max 由接口聚合下发（复用列表 join，零 N+1）；
 * 两者皆无真实日期则省略，绝不拿生成时刻造假。过滤口径不变，
 * 条目集并集与加字段前一致。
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
    const lastModified = toDate(maxTimestamp([c.updatedAt, c.memberMaxUpdatedAt]))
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

/**
 * 生成 sitemap 的平替详情页入口：去重、跳过非法域名。
 * @param origin 站点根地址
 * @param domains 精选域名清单，默认取 SIMILAR_SEED_DOMAINS
 * @returns 平替详情页的 sitemap 条目
 */
export function similarEntries(
  origin: string,
  domains: readonly string[] = SIMILAR_SEED_DOMAINS,
): MetadataRoute.Sitemap {
  const seen = new Set<string>()
  const out: MetadataRoute.Sitemap = []
  for (const raw of domains ?? []) {
    const domain = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
    if (!domain || !DOMAIN_RE.test(domain) || seen.has(domain)) continue
    seen.add(domain)
    out.push({
      url: `${normOrigin(origin)}/similar/${encodeURIComponent(domain)}`,
    })
  }
  return out
}

/**
 * 国内直连承接页条目（/cn-direct）：条件收录，不进 STATIC_PATHS。
 * 只有新鲜 direct 证据达到收录门槛（lib/cn-direct.ts 的 indexable）
 * 才提交；证据过期降级时页面同步 noindex，sitemap 必须同频摘除，
 * 不能把已降级的薄页继续喂给爬虫。lastModified 用 direct 条目最晚
 * 核验日期（真实内容时间），不拿生成时刻冒充。
 */
export function cnDirectEntries(
  origin: string,
  selection: { indexable: boolean; newestVerifiedAt: string | null },
): MetadataRoute.Sitemap {
  if (!selection.indexable) return []
  const lastModified =
    selection.newestVerifiedAt && /^\d{4}-\d{2}-\d{2}$/.test(selection.newestVerifiedAt)
      ? new Date(`${selection.newestVerifiedAt}T00:00:00Z`)
      : undefined
  return [
    {
      url: `${normOrigin(origin)}/cn-direct`,
      ...(lastModified && !Number.isNaN(lastModified.getTime()) ? { lastModified } : {}),
    },
  ]
}
