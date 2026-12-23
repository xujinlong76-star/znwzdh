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
  // 共享缓存（2026-12-23 子片 502/504 根因修复）：无参 → 全站只有一份缓存键。
  // 此前只有外层 index/子片各自 'use cache'，而每个子片 shardIndex 缓存键不同；
  // 冷缓存或并发抓子片时 7 片各自独立执行全量读目录 + enrich 6000+ 条，
  // 把中枢与 2 核本机同时打满（线上实测子片 502/504）。共享缓存后同一时刻
  // 全站只算一次取数+enrich，子片只切片拼 XML；缓存标签与外层一致，写侧可即时失效。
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

/** shardIndex 0 起；越界返回 null（路由回 404，不缓存空片）。 */
export async function buildVideoSitemapShardXml(
  siteUrl: string,
  shardIndex: number
): Promise<string | null> {
  'use cache'
  cacheLife({ stale: 300, revalidate: 3600, expire: 86400 })
  cacheTag(storageTag(VIDEOS_INDEX_PATH))

  const items = await loadEnrichedVideoItems()
  if (shardIndex < 0 || shardIndex >= videoSitemapShardCount(items)) return null
  return generateVideoSitemapXml(items, siteUrl, shardIndex)
}
