import { NextResponse } from 'next/server'
import { loadVideoCatalog } from '@/lib/video-catalog-read'
import { enrichVideoItemSeo, generateVideoRssFeed } from '@/lib/video-seo'
import { siteOrigin } from '@/lib/seo/origin'
import type { NavigationData, NavigationSubItem } from '@/types/navigation'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

// 与顶层 /feed.xml 同款：显式声明 ISR 周期（与下方 Cache-Control 的
// s-maxage=3600 对齐）。缺这行时 Next 不会把该 Route Handler 纳入静态
// 生成，实测为 ƒ 动态——每个聚合器轮询都会整份重算 6007 条。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

/**
 * 视频教程 RSS feed：输出全部视频条目。
 *
 * 数据来源：loadVideoCatalog（视频目录分片读）；无 origin 时返回 503。
 */
export async function GET() {
  try {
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

    const siteUrl = await siteOrigin()
    if (!siteUrl) {
      return new Response('feed origin unavailable', {
        status: 503,
        headers: { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '300' },
      })
    }

    const feed = generateVideoRssFeed(items, siteUrl)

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
