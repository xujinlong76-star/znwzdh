import { buildSitemapShardXml } from '@/lib/seo/sitemap-server'
import { configuredSiteOrigin } from '@/lib/seo/origin'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * 主 sitemap 子片 /sitemap/{name}.xml（core / sites-{rootSlug} /
 * taxonomy / plugins，超限族 {name}-{n}，每片 ≤1000 条，由
 * /sitemap.xml 的 index 列全）。非法片名/未知片回 404，取数失败回
 * 503 可重试；生成与缓存纪律见 lib/seo/sitemap-server.ts。
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ shard: string }> },
) {
  const { shard } = await params
  const match = /^([a-z0-9][a-z0-9-]*)\.xml$/.exec(shard)
  if (!match) {
    return new Response('sitemap shard not found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }
  const shardName = match[1]!

  // origin 只认 NAVHUB_SITE_URL 配置，与 index 路由同纪律（防 Host 投毒）。
  const origin = configuredSiteOrigin()
  if (!origin) {
    return new Response('sitemap origin unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }

  let xml: string | null
  try {
    xml = await buildSitemapShardXml(origin, shardName)
  } catch {
    return new Response('sitemap temporarily unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }
  if (xml === null) {
    return new Response('sitemap shard not found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }

  // core/taxonomy 含类目与枢纽页：健康巡检标 broken 后类目页 404，
  // 缓存须与生成层 300s 同频，不得长缓存持续提交死链；
  // sites/plugins 内容型变化慢，s-maxage=3600 与视频子片同档。
  const cacheControl =
    shardName === 'core' ||
    shardName.startsWith('core-') ||
    shardName === 'taxonomy' ||
    shardName.startsWith('taxonomy-')
      ? 'public, s-maxage=300, stale-while-revalidate=86400'
      : 'public, s-maxage=3600, stale-while-revalidate=86400'

  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': cacheControl,
    },
  })
}
