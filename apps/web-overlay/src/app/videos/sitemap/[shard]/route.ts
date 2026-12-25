import { buildVideoSitemapShardXml } from '@/lib/video-sitemap-server'
import { configuredSiteOrigin } from '@/lib/seo/origin'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * 视频 sitemap 子片 /videos/sitemap/{n}.xml（n 从 1 起，每片 1000 条，
 * 由 /videos/sitemap.xml 的 sitemap index 列全）。非法片号/越界回 404，
 * 取数失败/空目录回 503 可重试；生成与缓存纪律见 lib/video-sitemap-server.ts。
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ shard: string }> }
) {
  const { shard } = await params
  const match = /^([1-9]\d*)\.xml$/.exec(shard)
  if (!match) {
    return new Response('sitemap shard not found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }

  // origin 只认 NAVHUB_SITE_URL 配置，与 index 路由同纪律（防 Host 投毒进长缓存）。
  // configuredSiteOrigin() 在生产配置非公网时抛错，须与主 sitemap
  // 同纪律收敛为可重试 503，不裸奔成未捕获 500。
  let siteUrl: string | null = null
  try {
    siteUrl = configuredSiteOrigin()
  } catch {
    console.error('[videos] origin rejected: non-public NAVHUB_SITE_URL')
    return new Response('sitemap origin unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }
  if (!siteUrl) {
    return new Response('sitemap origin unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }

  let sitemap: string | null
  try {
    sitemap = await buildVideoSitemapShardXml(siteUrl, Number(match[1]) - 1)
  } catch {
    return new Response('video catalog temporarily unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }
  if (sitemap === null) {
    return new Response('sitemap shard not found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    })
  }

  return new Response(sitemap, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
    },
  })
}
