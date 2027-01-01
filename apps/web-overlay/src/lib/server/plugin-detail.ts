import { cacheLife, cacheTag } from 'next/cache'
import { hubGetProbe, type HubProbe } from './hub'
import { HUB_CACHE_TAG } from './hub-cache'
import type { HubPluginItem } from '@/lib/navhub-api/plugins';

/** /api/plugins/:slug 的公开摘要；具体字段随插件类型变化，但页面只读常用计数。 */
export type PluginSummary = {
  siteCount?: number
  categoryCount?: number
  engineCount?: number
  themeTokenCount?: number
  boardCount?: number
  bundleItemCount?: number
  enginePrefixes?: string[]
  hosts?: string[]
  [key: string]: unknown
}

type PluginDetail = {
  plugin: HubPluginItem
  summary: PluginSummary | null
}

/**
 * 插件详情统一走中枢直连，不再通过公开域名自取 /api/hub/plugins：
 * 自取会无条件调用 headers()，把详情页、metadata 和 OG 都钉成动态渲染。
 * 三态 probe 让「确认不存在」走 404，「中枢抖动」保留降级渲染。
 */
export async function loadPluginDetail(slug: string, revalidate = 60): Promise<HubProbe<PluginDetail>> {
  // Cache Components：详情取数走 'use cache' 一档（原 fetch 级 TTL 等价物），
  // 使详情页/布局/OG 可预渲染；内部探针传 0 不叠 Data Cache，写侧经
  // HUB_CACHE_TAG 失效。revalidate<=0 时退化为实时探针（预览类调用方）。
  if (revalidate <= 0) {
    return hubGetProbe<PluginDetail>('/api/plugins/' + encodeURIComponent(slug), 60)
    // revalidate 必须 >0：本函数在 'use cache' 内，探针 fetch 不进 Data Cache
    // 会被 Cache Components 判为运行时数据，预渲染被拦（同 site/[id] 口径）。
  }
  return loadPluginDetailCached(slug, revalidate)
}

async function loadPluginDetailCached(slug: string, revalidate: number): Promise<HubProbe<PluginDetail>> {
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  const probe = await hubGetProbe<PluginDetail>('/api/plugins/' + encodeURIComponent(slug), 60)
  // failed/miss 短命（与首页 homeCacheLife 同口径）：中枢抖动的降级壳与
  // 确认不存在不进长缓存，恢复/新建后 5s 级自愈；ok 守原 revalidate 契约。
  cacheLife(probe.status === 'ok' ? { stale: Math.min(30, revalidate), revalidate, expire: revalidate * 10 } : { stale: 5, revalidate: 5, expire: 30 })
  return probe
    // revalidate 必须 >0：本函数在 'use cache' 内，探针 fetch 不进 Data Cache
    // 会被 Cache Components 判为运行时数据，预渲染被拦（同 site/[id] 口径）。
}
