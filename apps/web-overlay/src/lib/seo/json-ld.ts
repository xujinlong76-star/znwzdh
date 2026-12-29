/**
 * JSON-LD 结构化数据（纯函数层）。
 *
 * 三条红线，改这里前先读（都有对应单测在 test/json-ld.test.ts 守着）：
 *
 * 1. **SearchAction 只在调用方显式传入已验证的搜索端点时才写**：红线原版是
 *    「/search 未接入前不得声明」（2026-10-31 立）。前置条件已于 2026-11-11
 *    复验消失：/search 结果页已上线（f8967544），SSR 输出真实结果、`?q=` 参数
 *    实测可达（本地生产构建 curl /search?q=短剧 → 200 且结果真实）。因此改为：
 *    `webSiteLd` 默认仍不输出 potentialAction；只有首页调用方把验证过的
 *    urlTemplate 传进来才输出。改这条前必须先复验端点，没验证不许传。
 * 2. **不写 aggregateRating / 假 star**：站内没有评价体系；
 *    `liveMetrics.githubStars` 历史上被硬编码污染过（125000/86000），
 *    既渲染又参与 DIY 排序，在数据修复前任何星级数字都不能进结构化数据。
 * 3. **必须经 `jsonLdScript()` 序列化**：站点标题来自数据库（管理员可改），
 *    直接 JSON.stringify 拼进 `<script>`，一个 `</script>` 就能越狱脚本上下文。
 */

// 日期守卫（秒/毫秒归一、未来省略）唯一口径在 lib/seo/site-dates，
// 与详情页可见「更新时间」行同源；本文件绝不内嵌 Date.now()。
import { siteIsoDate } from './site-dates'
import { siteDetailKey, siteDetailPath } from './site-url'

export interface Crumb {
  label: string
  /** 站内路径，如 '/sites'；由 absUrl 拼 origin */
  path: string
}

interface ItemListSite {
  id: string
  slug?: string | null
  title: string
}

interface PluginRef {
  slug: string
  name: string
  description?: string | null
}

/** ItemList 单页上限：目录页一页 60 条，留一倍余量防误传全量 */
export const MAX_ITEM_LIST = 100

/**
 * description 截断到 300 个 UTF-16 单元，绝不产出孤代理。
 *
 * 直接 slice(0, 300) 时，第 300 个单元若落在增补平面字符（emoji 等）
 * 的代理对中间，末尾会留下孤立高代理，JSON.stringify 输出未配对的
 * \ud83d 类转义——非法 Unicode 标量，严格解析器/搜索引擎可能整段
 * 丢弃结构化数据。输入本身带有的孤代理（脏数据）同样剔除。
 * 普通文本（BMP 内）截断结果与 slice(0, 300) 逐字一致。
 */
function truncateDescription(desc: string): string {
  let out = ''
  for (const ch of desc) {
    const code = ch.codePointAt(0) ?? 0
    if (code >= 0xd800 && code <= 0xdfff) continue // 孤代理：剔除
    if (out.length + ch.length > 300) break // 不拆代理对
    out += ch
  }
  return out
}

/**
 * origin 归一 + 路径拼接。
 * 保证协议头之外不会出现 `//`（canonical / sitemap 曾因尾斜杠踩过这个坑）。
 */
export function absUrl(origin: string, path: string): string {
  const base = (origin ?? '').trim().replace(/\/+$/, '')
  const p = (path ?? '').trim().replace(/^\/+/, '').replace(/\/+$/, '')
  return p ? `${base}/${p}` : `${base}/`
}

/** 58q8系别名消歧：主名之外的常用名进 alternateName；非58q8系名称不声明别名。 */
function brandAlternateNames(name: string): string[] {
  if (!name.includes('58q8')) return []
  return ['58q8导航', '58q8', '58q8.com'].filter((alias) => alias !== name)
}

/**
 * WebSite schema。
 * `searchTargetTemplate`：形如 `https://example.com/search?q={search_term_string}`
 * 的完整模板，只有调用方复验过端点真实可用时才传（见文件头红线 1）；
 * 不传则不输出 potentialAction。
 */
export function webSiteLd(
  origin: string,
  name: string,
  description?: string | null,
  searchTargetTemplate?: string | null,
  options?: { path?: string; inLanguage?: string },
): Record<string, unknown> {
  const cleanName = (name ?? '').trim()
  const cleanDesc = truncateDescription(typeof description === 'string' ? description.trim() : '')
  const target = (searchTargetTemplate ?? '').trim()
  const entityName = cleanName || '58q8'
  const alternateName = brandAlternateNames(entityName)
  // 语言变体（/en 英文入口）：url/@id 指该语言入口、inLanguage 如实标注；
  // publisher 仍指同一 Organization 实体（/#organization），不另造组织。
  const pageUrl = absUrl(origin, options?.path ?? '/')
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${pageUrl}#website`,
    name: entityName,
    ...(alternateName.length ? { alternateName } : {}),
    url: pageUrl,
    inLanguage: options?.inLanguage ?? 'zh-CN',
    publisher: { '@id': `${absUrl(origin, '/')}#organization` },
    ...(cleanDesc ? { description: cleanDesc } : {}),
    ...(target
      ? {
          potentialAction: {
            '@type': 'SearchAction',
            target: { '@type': 'EntryPoint', urlTemplate: target },
            'query-input': 'required name=search_term_string',
          },
        }
      : {}),
  }
}

/**
 * Organization schema（首页）。
 *
 * 只声明有事实依据的字段：名称、站点地址、logo。
 * 不写 sameAs（没有核验过的官方社交主页）、不写 address/telephone（导航站没有实体信息）、
 * 不写 aggregateRating（没有评价体系）——编造实体信息同样会触发人工处罚。
 */
export function organizationLd(
  origin: string,
  name: string,
  logoPath = '/icons/icon-512.png',
  description?: string | null,
): Record<string, unknown> {
  const cleanName = (name ?? '').trim()
  const cleanDesc = truncateDescription(typeof description === 'string' ? description.trim() : '')
  const logo = (logoPath ?? '').trim() || '/icons/icon-512.png'
  const entityName = cleanName || '58q8'
  const alternateName = brandAlternateNames(entityName)
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': `${absUrl(origin, '/')}#organization`,
    name: entityName,
    ...(alternateName.length ? { alternateName } : {}),
    url: absUrl(origin, '/'),
    logo: absUrl(origin, logo),
    ...(cleanDesc ? { description: cleanDesc } : {}),
  }
}

/**
 * BreadcrumbList schema。
 * 过滤空 label / 空 path，position 重新连续编号——
 * Google 要求 position 从 1 开始连续递增，中间断档会被整条丢弃。
 */
export function breadcrumbLd(origin: string, crumbs: Crumb[]): Record<string, unknown> {
  const items = (crumbs ?? [])
    .map((c) => ({ label: (c?.label ?? '').trim(), path: (c?.path ?? '').trim() }))
    .filter((c) => c.label && c.path)
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.label,
      item: absUrl(origin, c.path),
    })),
  }
}

/**
 * 一级根页的 ItemList：列的是**子分类页**，不是站点。
 *
 * 根页正文确实是子树站点的并集，但它的结构身份是目录：把站点喂进 ItemList
 * 等于让爬虫以为这一页是终点，215 个叶子页反而少一条被发现的入口。
 * `itemListLd` 的 URL 模板写死 `/site/{id}`，所以这里单独一份。
 */
export function categoryItemListLd(
  origin: string,
  categories: Array<{ slug: string; title: string }>,
  name = '子分类',
): Record<string, unknown> {
  const items = (categories ?? [])
    .map((c) => ({ slug: (c?.slug ?? '').trim(), title: (c?.title ?? '').trim() }))
    .filter((c) => c.slug && c.title)
    .slice(0, MAX_ITEM_LIST)
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name,
    numberOfItems: items.length,
    itemListElement: items.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.title,
      url: absUrl(origin, `/category/${encodeURIComponent(c.slug)}`),
    })),
  }
}

/**
 * 合集索引页的 ItemList：列的是**合集详情页**，不是站点。
 *
 * /collections 的结构身份是目录（与 /category 总览同形）：详情页已有
 * ItemList 列站点，索引层缺清单时发现链在总览层断一截。`itemListLd`
 * 的 URL 模板写死 `/site/{id}`，所以这里单独一份。slug 去重（同一
 * 合集重复出现只列一次），空 slug/title 剔除，position 连续编号。
 * 调用方负责只喂可见集（siteCount !== 0），本函数不判空合集。
 */
export function collectionItemListLd(
  origin: string,
  collections: Array<{ slug: string; title: string }>,
  name = '合集',
): Record<string, unknown> {
  const seen = new Set<string>()
  const items = (collections ?? [])
    .map((c) => ({ slug: (c?.slug ?? '').trim(), title: (c?.title ?? '').trim() }))
    .filter((c) => {
      if (!c.slug || !c.title || seen.has(c.slug)) return false
      seen.add(c.slug)
      return true
    })
    .slice(0, MAX_ITEM_LIST)
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name,
    numberOfItems: items.length,
    itemListElement: items.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.title,
      url: absUrl(origin, `/collections/${encodeURIComponent(c.slug)}`),
    })),
  }
}

/**
 * ItemList schema（目录页用）。
 * URL 走规范 slug 形态，与 sitemap-entries.siteEntries 同一编码规则。
 */
export function itemListLd(origin: string, sites: ItemListSite[], name = '站点目录'): Record<string, unknown> {
  const items = (sites ?? [])
    .map((s) => ({ id: (s?.id ?? '').trim(), slug: s?.slug ?? null, title: (s?.title ?? '').trim() }))
    .filter((s) => s.id && s.title)
    .slice(0, MAX_ITEM_LIST)
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name,
    numberOfItems: items.length,
    itemListElement: items.map((s, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: s.title,
      url: absUrl(origin, siteDetailPath(s)),
    })),
  }
}

/**
 * 详情页子站快捷入口 ItemList（2026-12-24 推广第一批）。
 * 与可见区块同源同序（调用方传 directSubLinks+sortSubLinks 后的同一份），
 * 上限 MAX_ITEM_LIST、numberOfItems 写实际输出数；空清单返回 null 不输出。
 * 不用 SiteNavigationElement：子站外链不是 58q8 的导航结构，套用属造假。
 * 不写 aggregateRating（红线 2）。
 */
export function subLinksItemListLd(
  name: string,
  links: ReadonlyArray<{ label: string; urlTemplate: string }>,
): Record<string, unknown> | null {
  const items = (links ?? [])
    .map((l) => ({ label: (l?.label ?? '').trim(), url: (l?.urlTemplate ?? '').trim() }))
    .filter((l) => l.label && /^https?:\/\//i.test(l.url) && !l.url.includes('{q}'))
    .slice(0, MAX_ITEM_LIST)
  if (items.length === 0) return null
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: (name ?? '').trim() || '官网子站与快捷入口',
    numberOfItems: items.length,
    itemListElement: items.map((l, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: l.label,
      url: l.url,
    })),
  }
}

/**
 * 序列化为可安全内插进 `<script>` 的字符串。
 *
 * `</script>` 会提前关闭脚本上下文（XSS），U+2028/2029 在 JS 里是行终止符
 * （历史上让一批 JSON 解析器炸过），统一转成 unicode 转义；
 * JSON.parse 回来与原文一致，结构化数据语义不变。
 */
export function jsonLdScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * 插件详情页的 SoftwareApplication。
 *
 * 刻意只给 name/description/applicationCategory/url 四个字段：
 * - **不加 aggregateRating / ratingValue / reviewCount**：插件有真实
 *   `ratingAvg`/`reviewCount` 字段，但样本量小、且人工处罚风险高，
 *   宁可没有富结果也不赌（方案 Phase 4 红线）。
 * - **不加 offers**：插件全部 MIT 免费，但"免费"不等于要声明交易信息。
 * - applicationCategory 取 'WebApplication'：插件装进的是一个 Web 应用，
 *   这是 schema.org 标准值里最接近的一个（site-pack 偏数据包，
 *   按插件市场列表惯例归入 WebApplication，语义略宽但不虚构）。
 */
export function softwareApplicationLd(origin: string, plugin: PluginRef): Record<string, unknown> {
  const name = (plugin?.name ?? '').trim()
  const slug = (plugin?.slug ?? '').trim()
  const desc = truncateDescription(typeof plugin?.description === 'string' ? plugin.description.trim() : '')
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: name || '58q8插件',
    ...(desc ? { description: desc } : {}),
    applicationCategory: 'WebApplication',
    ...(slug ? { url: absUrl(origin, `/marketplace/${encodeURIComponent(slug)}`) } : {}),
  }
}

/**
 * 插件作者公开主页的 ProfilePage。
 *
 * 只声明页面上真实存在的 Person 名称与主页地址；作者是哈希 key 背后的
 * 匿名主体，没有可核验的 sameAs / 头像 / 社交主页，一律不编造。
 */
export function profilePageLd(
  origin: string,
  input: { name: string; path: string; description?: string | null },
): Record<string, unknown> {
  const name = (input?.name ?? '').trim()
  const path = (input?.path ?? '').trim()
  const desc = truncateDescription(typeof input?.description === 'string' ? input.description.trim() : '')
  return {
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    inLanguage: 'zh-CN',
    mainEntity: {
      '@type': 'Person',
      name: name || '58q8插件作者',
      ...(path ? { url: absUrl(origin, path) } : {}),
      ...(desc ? { description: desc } : {}),
    },
  }
}

export interface SiteDetailRef {
  id: string
  slug?: string | null
  title: string
  /** 站点官网地址（about.url）；只接受 http(s)，其余省略 */
  url?: string | null
  description?: string | null
  /** 契约时间戳（秒或毫秒）；非法/未来值不写日期，见 isoDateOrUndefined */
  createdAt?: number | null
  updatedAt?: number | null
}

/**
 * 契约时间戳 → ISO 字符串。口径与 sitemap-entries.toDate 逐字一致
 * （秒/毫秒兼容、未来 24h 外不写）：sitemap lastModified 与详情页
 * dateModified 必须同源同判据，否则同一站点两处更新时间互相矛盾。
 * 不直接 import toDate：本文件被客户端组件（site-decision-kit）引用，
 * 拉进 sitemap-entries 会把分类 URL 依赖拖进客户端包。
 */
function isoDateOrUndefined(value: number | null | undefined, nowMs?: number): string | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined
  const ms = value > 1e12 ? value : value * 1000 // 兼容秒级与毫秒级
  if (ms > (nowMs ?? Date.now()) + 24 * 3600 * 1000) return undefined
  return new Date(ms).toISOString()
}

/**
 * 站点详情页的 WebPage。
 *
 * 此前详情页只有 BreadcrumbList + FAQPage，页面自身没有实体，
 * 更新时间只出现在 sitemap lastModified 里、页内结构化数据缺席——
 * 爬虫拿不到「这一页何时更新」的页内证据（#844 缺口）。
 *
 * 日期只写真实契约时间戳：createdAt→datePublished、updatedAt→
 * dateModified，非法/未来值省略（绝不拿渲染时刻冒充更新时间）；
 * updatedAt 早于 createdAt 的脏数据只保留 datePublished，
 * 不输出自相矛盾的日期对。about 只声明站点名与官网（http(s) 才写），
 * 不写 aggregateRating（红线 2）、不把所有站点都谎称 SoftwareApplication。
 */
export function siteDetailWebPageLd(origin: string, site: SiteDetailRef, nowMs?: number): Record<string, unknown> {
  const id = (site?.id ?? '').trim()
  const name = (site?.title ?? '').trim() || '站点详情'
  const desc = truncateDescription(typeof site?.description === 'string' ? site.description.trim() : '')
  const pageUrl = absUrl(origin, `/site/${encodeURIComponent(siteDetailKey({ id, slug: site?.slug }))}`)
  const datePublished = isoDateOrUndefined(site?.createdAt, nowMs)
  const rawModified = isoDateOrUndefined(site?.updatedAt, nowMs)
  const dateModified =
    rawModified && (!datePublished || rawModified >= datePublished) ? rawModified : undefined
  const siteUrl = typeof site?.url === 'string' ? site.url.trim() : ''
  const aboutUrl = /^https?:\/\/\S+$/.test(siteUrl) ? siteUrl : undefined
  return {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    '@id': `${pageUrl}#webpage`,
    url: pageUrl,
    name,
    ...(desc ? { description: desc } : {}),
    inLanguage: 'zh-CN',
    isPartOf: { '@id': `${absUrl(origin, '/')}#website` },
    ...(datePublished ? { datePublished } : {}),
    ...(dateModified ? { dateModified } : {}),
    about: {
      '@type': 'Thing',
      name,
      ...(aboutUrl ? { url: aboutUrl } : {}),
    },
  }
}
