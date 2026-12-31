import { configuredSiteOrigin } from '@/lib/seo/origin'
import {
  API_CATALOG_CONTENT_TYPE,
  buildApiCatalog,
} from '@/lib/seo/api-catalog'

/**
 * GET /.well-known/api-catalog —— RFC 9727 智能体发现入口。
 *
 * 只登记真实存在的公开出口（见 lib/seo/api-catalog.ts，守卫逐条核对），
 * 不登记不存在的 MCP 端点。origin 只读 NAVHUB_SITE_URL 配置
 * （与 opensearch.xml 同纪律）：裸读 Host 头 + 长缓存会把投毒域名
 * 烤进智能体的发现缓存；未配置回 503 可重试，不用请求头兜底。
 * 机器面文件，不加任何用户面入口。
 */
export async function GET() {
  // configuredSiteOrigin 对非法/非公网 NAVHUB_SITE_URL fail-loud 抛错
  // （不是回 null）；与未配置同款 503 可重试，不让它变 500。
  let origin: string | null
  try {
    origin = configuredSiteOrigin()
  } catch {
    origin = null
  }
  if (!origin) {
    return new Response('api-catalog origin unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }
  return new Response(JSON.stringify(buildApiCatalog(origin)), {
    status: 200,
    headers: {
      'content-type': API_CATALOG_CONTENT_TYPE,
      'cache-control': 'public, max-age=3600',
    },
  })
}
