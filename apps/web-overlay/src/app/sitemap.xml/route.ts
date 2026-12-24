import { buildSitemapIndexXml } from '@/lib/seo/sitemap-server'
import { configuredSiteOrigin } from '@/lib/seo/origin'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * 主 sitemap index：列全子片 /sitemap/{name}.xml（每片 ≤1000 条）。
 * 2026-12-24 前此处是 Next MetadataRoute 单文件全量（~7.5k 条/964KB、
 * 无 s-maxage、冷生成曾间歇 500），改 index 后 robots.txt 登记的本 URL
 * 不变，爬虫顺 index 抓子片。生成与缓存纪律见 lib/seo/sitemap-server.ts。
 */
export async function GET() {
  // origin 只能来自 NAVHUB_SITE_URL 配置：裸读 Host 头 + 长缓存会让一次
  // 投毒把整份 sitemap 缓存成攻击者域名（视频 sitemap 同纪律）。
  // 未配置返回 503，不用可伪造的请求头兜底。
  const origin = configuredSiteOrigin()
  if (!origin) {
    return new Response('sitemap origin unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }

  let xml: string
  try {
    xml = await buildSitemapIndexXml(origin)
  } catch {
    // 站点清单不完整：503 可重试，不把缺条目版 index 缓存给爬虫。
    return new Response('sitemap temporarily unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }

  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      // index 只列片清单，变化要快感知：s-maxage=300 与生成层同频。
      'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=86400',
    },
  })
}
