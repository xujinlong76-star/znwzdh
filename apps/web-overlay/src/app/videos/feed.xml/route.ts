import { NextResponse } from 'next/server'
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
  try {
    // origin 口径与 sitemap.xml 完全一致：只认 NAVHUB_SITE_URL（siteOrigin）。
    // 此前裸读 request.headers 的 Host——读 headers 本身会把路由钉死为动态
    // （ƒ，ISR 永不生效），且 Host 可伪造、又带着 s-maxage 长缓存，等于把
    // 投毒结果放大。未配置时同 sitemap 返回 503，不用请求头兜底。
    // 空目录必然是上游取数失败（视频目录正常数千条）：503 可重试，
    // 不把「全站无视频」版 feed 以 s-maxage=3600 缓存给爬虫/聚合器
    if (items.length === 0) {
      return new Response('video catalog temporarily unavailable', {
        status: 503,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
      })
    }

    // origin 在缓存作用域外解析后以参数传入（请求头兜底不许进缓存作用域）。
    const siteUrl = await siteOrigin()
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

    // origin 口径与 sitemap.xml 完全一致：只认 NAVHUB_SITE_URL（configuredSiteOrigin，不读请求头）。
    const siteUrl = configuredSiteOrigin()
    if (!siteUrl) {
      return new Response('feed origin unavailable', {
        status: 503,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
      })
    }

    const feed = await buildVideoFeedXml(siteUrl)

    return new Response(feed, {
      status: 200,
      headers: {
        'Content-Type': 'application/xml; charset=utf-8',
        'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
      },
    })
  } catch (error: any) {
    return NextResponse.json({ error: error?.message || 'Failed to generate video RSS feed' }, { status: 500 })
  }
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

  return generateVideoRssFeed(items, siteUrl)
}
