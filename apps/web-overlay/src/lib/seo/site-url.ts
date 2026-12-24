/**
 * 站点详情规范 URL（2026-12-24 SEO slug 化）。
 *
 * 规范形态 /site/{slug}；旧 /site/{uuid} 由详情页 permanentRedirect
 * 单跳到 slug。所有内链、sitemap、canonical、JSON-LD、feed 必须经
 * 这里构造（守卫 test/site-slug-url.test.ts 扫描 /site/${ 直拼）。
 * slug 缺失（回填前的过渡行/只有 id 的载荷）退回 id，保证不产死链。
 */
export interface SiteUrlRef {
  id: string
  slug?: string | null
}

/** 详情 URL 的路径段：slug 优先，缺失退 id */
export function siteDetailKey(site: SiteUrlRef): string {
  const slug = typeof site?.slug === 'string' ? site.slug.trim() : ''
  return slug || site.id
}

/** 详情页站内路径 /site/{slug|id} */
export function siteDetailPath(site: SiteUrlRef): string {
  return `/site/${encodeURIComponent(siteDetailKey(site))}`
}
