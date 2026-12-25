import { cacheLife, cacheTag } from 'next/cache'
import { loadVideoCatalog } from '@/lib/video-catalog-read'
import { VIDEOS_INDEX_PATH } from '@/lib/video-catalog-paths'
import { storageTag } from '@/lib/storage-adapter'
import { enrichVideoItemSeo, generateVideoRssFeed } from '@/lib/video-seo'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import type { NavigationData, NavigationSubItem } from '@/types/navigation'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * 视频教程 RSS feed：输出全部视频条目。
 *
 * 数据来源：loadVideoCatalog（视频目录分片读）；无 origin 时返回 503。
 */
export async function GET() {
  // origin 口径与 sitemap.xml 完全一致：只认 NAVHUB_SITE_URL
  // （configuredSiteOrigin，不读请求头）。此前裸读 request.headers 的
  // Host——读 headers 本身会把路由钉死为动态（ƒ，ISR 永不生效），且
  // Host 可伪造、又带着 s-maxage 长缓存，等于把投毒结果放大。
  // 未配置时同 sitemap 返回 503，不用请求头兜底。
  // origin 在缓存作用域外解析后以参数传入（请求头兜底不许进缓存作用域）。
  // configuredSiteOrigin() 在生产配置非公网时抛错，须与主 sitemap
  // 同纪律收敛为可重试 503，不裸奔成未捕获 500。
  let siteUrl: string | null = null
  try {
    siteUrl = configuredSiteOrigin()
  } catch {
    console.error('[videos] origin rejected: non-public NAVHUB_SITE_URL')
    return new Response('feed origin unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }
  if (!siteUrl) {
    return new Response('feed origin unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }

  let feed: string
  try {
    feed = await buildVideoFeedXml(siteUrl)
  } catch {
    // 取数失败/空目录：503 可重试，不把「全站无视频」版 feed
    // 以 s-maxage=3600 缓存给爬虫/聚合器（与 sitemap.xml 同纪律）。
    return new Response('video catalog temporarily unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }

  return new Response(feed, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
    },
  })
}
/**
 * 生成层缓存（2026-12-18，与 sitemap.xml 同修）：此前只有响应头
 * s-maxage，缓存过期/未命中时每个聚合器轮询都要整份重算 6000+ 条。
 * 与顶层 /feed.xml 同款 'use cache' 包住取数+生成，cacheLife 与
 * s-maxage=3600 同档；cacheTag 挂视频索引存储标签，写侧失效能命中。
 */
async function buildVideoFeedXml(siteUrl: string): Promise<string> {
  'use cache'
  cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })
  cacheTag(storageTag(VIDEOS_INDEX_PATH))

  // 走分片读（loadVideoCatalog），理由同 sitemap.xml/route.ts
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

  // 空目录必然是上游取数失败（视频目录正常数千条）：抛错让 GET 回 503，
  // 抛错不进 'use cache'，下一次轮询可重试，不缓存空版 feed。
  if (items.length === 0) {
    throw new Error('video catalog empty')
  }

  return generateVideoRssFeed(items, siteUrl)
}
