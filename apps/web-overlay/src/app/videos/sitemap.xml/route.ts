import { NextResponse } from 'next/server'
import { cacheLife, cacheTag } from 'next/cache'
import { loadVideoCatalog } from '@/lib/video-catalog-read'
import { VIDEOS_INDEX_PATH } from '@/lib/video-catalog-paths'
import { storageTag } from '@/lib/storage-adapter'
import { enrichVideoItemSeo, generateVideoSitemapXml } from '@/lib/video-seo'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import type { NavigationData, NavigationSubItem } from '@/types/navigation'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * 视频 sitemap：输出全部视频条目 URL。
 *
 * 数据来源：loadVideoCatalog（分片读，失败回落整包读）；无 origin 时返回 503。
 */
export async function GET() {
  try {
    // origin 只能来自 NAVHUB_SITE_URL（经 normalizeConfiguredOrigin 收敛）；
    // 裸读 Host 头 + s-maxage=3600 会让一次投毒把整份 sitemap 缓存成攻击者域名。
    // 未配置时与 feed.xml 同口径返回 503，不用可伪造的请求头兜底。
    // 空目录必然是上游取数失败（视频目录正常数千条）：503 可重试，
    // 不把「全站无视频」版 sitemap 以 s-maxage=3600 缓存给爬虫/聚合器
    if (items.length === 0) {
      return new Response('video catalog temporarily unavailable', {
        status: 503,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
      })
    }

    // origin 在缓存作用域外解析后以参数传入（请求头兜底不许进缓存作用域）。
    const siteUrl = await siteOrigin()
    const siteUrl = configuredSiteOrigin()
    if (!siteUrl) {
      return new Response('sitemap origin unavailable', {
        status: 503,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
      })
    }

    const sitemap = await buildVideoSitemapXml(siteUrl)

    return new Response(sitemap, {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
      },
    })
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to generate video sitemap' }, { status: 500 })
  }
}

/**
 * 生成层缓存（2026-12-18）：6063 条 / 7.92MB，未压缩公网总耗时 23.5s。
 * 此前只有响应头 s-maxage，nginx 缓存过期/未命中时每次都要全量读目录 +
 * enrich 6000+ 条 + 拼整份 XML，2 核小机上爬虫抓取直接超时。与顶层
 * /feed.xml、主 sitemap 同款 'use cache' 包住取数+生成，cacheLife 与
 * s-maxage=3600 同档；cacheTag 挂视频索引存储标签，写侧
 * revalidateTag(storageTag(VIDEOS_INDEX_PATH)) 能即时失效本份清单。
 */
async function buildVideoSitemapXml(siteUrl: string): Promise<string> {
  'use cache'
  cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })
  cacheTag(storageTag(VIDEOS_INDEX_PATH))

  // 走分片读（loadVideoCatalog）：整包读是 no-store 实时打中枢，自托管无 CDN
  // 时爬虫每次抓取都是一次 7MB 整包读；分片进 Data Cache 后稳态零穿透，
  // 分片不可用时自动回落整包读，产物逐字不变。
  const rawData = (await loadVideoCatalog()).data as NavigationData
  const items: NavigationSubItem[] = []

  for (const cat of rawData?.navigationItems || []) {
    if (cat.items) {
      for (const it of cat.items) items.push(enrichVideoItemSeo(it, cat.title))
    }
    if (cat.subCategories) {
      for (const sub of cat.subCategories) {
        if (sub.items) {
          for (const it of sub.items) items.push(enrichVideoItemSeo(it, `${cat.title} ${sub.title}`))
        }
      }
    }
  }

  return generateVideoSitemapXml(items, siteUrl)
}
