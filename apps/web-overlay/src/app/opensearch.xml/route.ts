import { configuredSiteOrigin } from '@/lib/seo/origin'
import { buildOpenSearchXml } from '@/lib/seo/opensearch'
import { readSiteSettings } from '@/lib/site-config-source'
import { normalizeBrandName } from '@/lib/brand'

/**
 * OpenSearch 描述文件：浏览器经 layout 的 rel=search 链接发现后，
 * 可把本站添加为地址栏搜索引擎。origin 只读 NAVHUB_SITE_URL 配置
 * （与 videos sitemap 同纪律）：裸读 Host 头 + 长缓存会把投毒域名
 * 烤进用户浏览器搜索引擎列表；未配置回 503 可重试，不用请求头兜底。
 */
export async function GET() {
  // configuredSiteOrigin 对非法/非公网 NAVHUB_SITE_URL fail-loud 抛错
  // （不是回 null）；与未配置同款 503 可重试，不让它变 500
  // （feed.xml #844 先例：origin 解析进 try）。
  let origin: string | null
  try {
    origin = configuredSiteOrigin()
  } catch {
    origin = null
  }
  if (!origin) {
    return new Response('opensearch origin unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }
  const settings = await readSiteSettings().catch(() => {
    /* 站点设置读取失败时保留已确定的 origin，用空品牌继续生成可用的搜索描述 */
    return null
  })
  const brand = normalizeBrandName(settings?.basic.title ?? '')
  return new Response(buildOpenSearchXml(origin, brand), {
    headers: {
      'content-type': 'application/opensearchdescription+xml; charset=utf-8',
      'cache-control': 'public, s-maxage=3600, stale-while-revalidate=86400',
    },
  })
}
