import { cacheLife, cacheTag } from 'next/cache'
import { loadVideoCatalog } from '@/lib/video-catalog-read'
import { VIDEOS_INDEX_PATH } from '@/lib/video-catalog-paths'
import { storageTag } from '@/lib/storage-adapter'
import {
  enrichVideoItemSeo,
  generateVideoSitemapIndexXml,
  generateVideoSitemapXml,
  videoSitemapShardCount,
} from '@/lib/video-seo'
import type { NavigationData, NavigationSubItem } from '@/types/navigation'

/**
 * videos sitemap 生成层（2026-12-23 分片改造）：
 * /videos/sitemap.xml 输出 sitemap index，子片 /videos/sitemap/{n}.xml
 * 每片 1000 条（单文件 6063 条/7.92MB/41.6s 的真实旧错，见
 * test/videos-sitemap-sharding.test.ts）。index 与子片共用同一取数+
 * enrich 路径，生成进 'use cache'（cacheLife 与响应 s-maxage=3600 同档，
 * cacheTag 挂视频索引存储标签，写侧 revalidateTag 即时失效）；
 * origin 由路由在缓存外解析后以参数传入，请求头不进缓存作用域。
 */

async function loadEnrichedVideoItems(): Promise<NavigationSubItem[]> {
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

  // 空目录必然是上游取数失败（视频目录正常数千条）：抛错让路由回 503，
  // 抛错不进 'use cache'，下一次抓取可重试，不缓存空版清单。
  if (items.length === 0) {
    throw new Error('video catalog empty')
  }
  return items
}

export async function buildVideoSitemapIndexXml(siteUrl: string): Promise<string> {
  'use cache'
  cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })
  cacheTag(storageTag(VIDEOS_INDEX_PATH))

  const items = await loadEnrichedVideoItems()
  return generateVideoSitemapIndexXml(items, siteUrl)
}

/** 子片越界哨兵：路由据此回 404，与取数失败的 503 区分。 */
export const VIDEO_SITEMAP_SHARD_OUT_OF_RANGE = 'video sitemap shard out of range'

/**
 * shardIndex 0 起；越界抛 VIDEO_SITEMAP_SHARD_OUT_OF_RANGE（路由回 404）。
 * 此前越界 return null，null 作为正常返回值被 'use cache' 按
 * 300/3600/86400 长缓存，与「不缓存空片」的原意相反：目录增长长出
 * 新子片后，index 已列出该片、子片却可能被缓存的 null 挡成 404
 * 直到 revalidate。抛错不进缓存，每次越界请求都按当前目录判定。
 */
export async function buildVideoSitemapShardXml(
  siteUrl: string,
  shardIndex: number
): Promise<string> {
  'use cache'
  cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })
  cacheTag(storageTag(VIDEOS_INDEX_PATH))

  const items = await loadEnrichedVideoItems()
  if (shardIndex < 0 || shardIndex >= videoSitemapShardCount(items)) {
    throw new Error(VIDEO_SITEMAP_SHARD_OUT_OF_RANGE)
  }
  return generateVideoSitemapXml(items, siteUrl, shardIndex)
}
