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

export interface Crumb {
  label: string
  /** 站内路径，如 '/sites'；由 absUrl 拼 origin */
  path: string
}

interface ItemListSite {
  id: string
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
 * origin 归一 + 路径拼接。
 * 保证协议头之外不会出现 `//`（canonical / sitemap 曾因尾斜杠踩过这个坑）。
 */
export function absUrl(origin: string, path: string): string {
  const base = (origin ?? '').trim().replace(/\/+$/, '')
  const p = (path ?? '').trim().replace(/^\/+/, '').replace(/\/+$/, '')
  return p ? `${base}/${p}` : `${base}/`
}

/** 山羊胡系别名消歧：主名之外的常用名进 alternateName；非山羊胡系名称不声明别名。 */
function brandAlternateNames(name: string): string[] {
  if (!name.includes('山羊胡')) return []
  return ['山羊胡导航', '山羊胡', '58q8.com'].filter((alias) => alias !== name)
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
): Record<string, unknown> {
  const cleanName = (name ?? '').trim()
  const cleanDesc = typeof description === 'string' ? description.trim() : ''
  const target = (searchTargetTemplate ?? '').trim()
  const entityName = cleanName || '山羊胡'
  const alternateName = brandAlternateNames(entityName)
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${absUrl(origin, '/')}#website`,
    name: entityName,
    ...(alternateName.length ? { alternateName } : {}),
    url: absUrl(origin, '/'),
    inLanguage: 'zh-CN',
    publisher: { '@id': `${absUrl(origin, '/')}#organization` },
    ...(cleanDesc ? { description: cleanDesc.slice(0, 300) } : {}),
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
  const cleanDesc = typeof description === 'string' ? description.trim() : ''
  const logo = (logoPath ?? '').trim() || '/icons/icon-512.png'
  const entityName = cleanName || '山羊胡'
  const alternateName = brandAlternateNames(entityName)
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': `${absUrl(origin, '/')}#organization`,
    name: entityName,
    ...(alternateName.length ? { alternateName } : {}),
    url: absUrl(origin, '/'),
    logo: absUrl(origin, logo),
    ...(cleanDesc ? { description: cleanDesc.slice(0, 300) } : {}),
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
 * URL 走 `/site/{id}`，与 sitemap-entries.siteEntries 同一编码规则。
 */
export function itemListLd(origin: string, sites: ItemListSite[], name = '站点目录'): Record<string, unknown> {
  const items = (sites ?? [])
    .map((s) => ({ id: (s?.id ?? '').trim(), title: (s?.title ?? '').trim() }))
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
      url: absUrl(origin, `/site/${encodeURIComponent(s.id)}`),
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
  const desc = typeof plugin?.description === 'string' ? plugin.description.trim() : ''
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: name || '山羊胡插件',
    ...(desc ? { description: desc.slice(0, 300) } : {}),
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
  const desc = typeof input?.description === 'string' ? input.description.trim() : ''
  return {
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    inLanguage: 'zh-CN',
    mainEntity: {
      '@type': 'Person',
      name: name || '山羊胡插件作者',
      ...(path ? { url: absUrl(origin, path) } : {}),
      ...(desc ? { description: desc.slice(0, 300) } : {}),
    },
  }
}

export interface SiteWebPageRef {
  id: string
  title: string
  /** 站点官网地址（about.url）；只接受 http(s)，其余省略（#848 嫁接） */
  url?: string | null
  description?: string | null
  /** 站点收录时间（中枢 createdAt，秒或毫秒） */
  createdAt?: number | null
  /** 站点条目更新时间（中枢 updatedAt，秒或毫秒；与 sitemap lastModified 同源） */
  updatedAt?: number | null
}

/**
 * 站点详情页的 WebPage 主实体。
 *
 * 此前详情页只有 BreadcrumbList + FAQPage，没有声明页面本身的实体与
 * 发布/更新日期（#844 登记缺口）：搜索引擎只能从 sitemap lastmod 猜
 * 新鲜度。datePublished/dateModified 只取中枢真实时间戳，非法/未来
 * 省略；updatedAt 早于 createdAt 的脏行省略 dateModified，不写自相
 * 矛盾的日期。可见层由详情页档案区「收录时间/更新时间」同源渲染，
 * 与结构化日期保持一致（Google 要求可见日期与结构化日期一致）。
 * 不写 aggregateRating / offers / review（无评价与交易事实，见红线 2）。
 * about 只声明站点名与官网（http(s) 才写，#848 嫁接），不把所有站点
 * 都谎称 SoftwareApplication。nowMs 必填注入（#901 ISR 红根因：旧默认值 Date.now() 在预渲染
 * /site/[id] 时被 Cache Components 判 unstable value）：服务端经
 * metadata.loadNowMs（'use cache'）取时钟，单测传固定时刻；nowMs 非法
 * 时日期省略，绝不回退读真实时钟。
 */
export function siteWebPageLd(
  origin: string,
  site: SiteWebPageRef,
  nowMs: number,
): Record<string, unknown> {
  const id = (site?.id ?? '').trim()
  const name = (site?.title ?? '').trim()
  const desc = typeof site?.description === 'string' ? site.description.trim() : ''
  const published = siteIsoDate(site?.createdAt, nowMs)
  const modifiedRaw = siteIsoDate(site?.updatedAt, nowMs)
  const modified = modifiedRaw && (!published || modifiedRaw >= published) ? modifiedRaw : null
  const url = id ? absUrl(origin, `/site/${encodeURIComponent(id)}`) : absUrl(origin, '/')
  const siteUrl = typeof site?.url === 'string' ? site.url.trim() : ''
  const aboutUrl = /^https?:\/\/\S+$/.test(siteUrl) ? siteUrl : undefined
  return {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    '@id': `${url}#webpage`,
    url,
    name: name || '站点详情',
    ...(desc ? { description: desc.slice(0, 300) } : {}),
    inLanguage: 'zh-CN',
    isPartOf: { '@id': `${absUrl(origin, '/')}#website` },
    ...(published ? { datePublished: published } : {}),
    ...(modified ? { dateModified: modified } : {}),
    about: {
      '@type': 'Thing',
      name: name || '站点详情',
      ...(aboutUrl ? { url: aboutUrl } : {}),
    },
  }
}
