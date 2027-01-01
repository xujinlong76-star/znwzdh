import { buildVideoSitemapIndexXml } from '@/lib/video-sitemap-server'
import { configuredSiteOrigin } from '@/lib/seo/origin'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * 视频 sitemap index：列全子片 /videos/sitemap/{n}.xml（每片 1000 条）。
 * 2026-12-23 前此处是单文件全量 urlset（6063 条/7.92MB/41.6s/0 lastmod），
 * 改 index 后 robots.txt 登记的本 URL 不变，爬虫顺 index 抓子片。
 * 生成与缓存纪律见 lib/video-sitemap-server.ts。
 */
export async function GET() {
  // origin 只能来自 NAVHUB_SITE_URL（经 normalizeConfiguredOrigin 收敛）；
  // 裸读 Host 头 + s-maxage=3600 会让一次投毒把整份 sitemap 缓存成攻击者域名。
  // 未配置时与 feed.xml 同口径返回 503，不用可伪造的请求头兜底。
  // origin 在缓存作用域外解析后以参数传入（请求头兜底不许进缓存作用域）。
  // origin 解析必须在 try 内（与主 sitemap/videos feed 同口径）：生产环境
  // NAVHUB_SITE_URL 指向非公网地址时 configuredSiteOrigin 抛错，裸奔在
  // try 外会把可重试的 503 变成未捕获 500。日志只记原因类别，不打印 env 原值。
  let siteUrl: string | null
  try {
    siteUrl = configuredSiteOrigin()
  } catch (err) {
    const msg = err instanceof Error ? err.message : ''
    const reason = msg.includes('非公网') ? 'non-public NAVHUB_SITE_URL' : 'invalid NAVHUB_SITE_URL'
    console.error(`[video-sitemap] index origin rejected: ${reason}`)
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

  let sitemap: string
  try {
    sitemap = await buildVideoSitemapIndexXml(siteUrl)
  } catch {
    // 取数失败/空目录：503 可重试，不把「全站无视频」版 sitemap
    // 以 s-maxage=3600 缓存给爬虫/聚合器（与 feed.xml 同纪律）。
    return new Response('video catalog temporarily unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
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
