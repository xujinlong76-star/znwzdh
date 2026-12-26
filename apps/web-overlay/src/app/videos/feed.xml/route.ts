import { cacheLife, cacheTag } from 'next/cache'
import { loadVideoCatalog } from '@/lib/video-catalog-read'
import { VIDEOS_INDEX_PATH } from '@/lib/video-catalog-paths'
import { storageTag } from '@/lib/storage-adapter'
import { enrichVideoItemSeo, generateVideoRssFeed } from '@/lib/video-seo'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { videoFeedLastGood } from '@/lib/seo/feed-last-good'
import { feedBuildError, feedErrorReason, logFeedDegraded } from '@/lib/seo/feed-log'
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
  // origin 解析必须在 try 内（F1，顶层 feed #844 同型）：env 配了但非公网
  // 时 configuredSiteOrigin 抛错，裸奔在 try 外会把可重试的 503 变成 500。
  let siteUrl: string | null
  try {
    siteUrl = configuredSiteOrigin()
  } catch (err) {
    logFeedDegraded({
      route: '/videos/feed.xml',
      reason: 'origin_invalid',
      served: '503',
      detail: err instanceof Error ? err.name : typeof err,
    })
    return new Response('feed origin unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }
  if (!siteUrl) {
    logFeedDegraded({ route: '/videos/feed.xml', reason: 'origin_unavailable', served: '503' })
    return new Response('feed origin unavailable', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
    })
  }

  let feed: string
  try {
    feed = await buildVideoFeedXml(siteUrl)
    videoFeedLastGood.set(siteUrl, feed)
  } catch (err) {
    // 取数失败/空目录：先回 last-good 旧版 200（与顶层 feed 同纪律，F1），
    // 无快照才 503 可重试；绝不把「全站无视频」版 feed 以 s-maxage=3600
    // 缓存给爬虫/聚合器。降级每请求一行结构化日志，带快照年龄。
    const stale = videoFeedLastGood.get(siteUrl)
    logFeedDegraded({
      route: '/videos/feed.xml',
      ...feedErrorReason(err),
      served: stale ? 'last_good' : '503',
      ...(stale ? { snapshot_age_ms: Date.now() - stale.storedAt } : {}),
      origin: siteUrl,
    })
    if (stale) {
      return new Response(stale.xml, {
        status: 200,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=86400',
          'x-feed-cache': 'stale-if-error',
          'x-feed-cached-at': new Date(stale.storedAt).toISOString(),
        },
      })
    }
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

  // 走分片读（loadVideoCatalog），理由同 sitemap.xml/route.ts。
  // 读失败与空目录分开记（F1）：catalog_load_failed 是取数问题，
  // detail 只带 err.name；'use cache' 内不打日志，原因带到 GET 层。
  let rawData: NavigationData
  try {
    rawData = (await loadVideoCatalog()).data as NavigationData
  } catch (err) {
    throw feedBuildError('video catalog load failed', 'catalog_load_failed', {
      detail: err instanceof Error ? err.name : typeof err,
    })
  }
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
    throw feedBuildError('video catalog empty', 'empty_catalog')
  }

  return generateVideoRssFeed(items, siteUrl)
}
