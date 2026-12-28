import { cacheLife, cacheTag } from 'next/cache'
import { getFileContentWithStatus } from '@/lib/github'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { homeCacheLife } from '@/lib/server/home-cache-life'
import { normalizeSettings, SITE_CONTENT_PATH, type SiteSettings } from '@/lib/site-settings'

/**
 * 读站点设置（带状态的读取只取 settings 部分）。
 * @returns 站点设置
 */
export async function readSiteSettings(): Promise<SiteSettings> {
  // 本身即 'use cache'：根布局与元数据链直接 await 本函数时，预渲染只
  // 认直接 await 的缓存函数（隔一层普通 async 包装会被判 runtime data）。
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  const { settings, degraded } = await readSiteSettingsWithStatus()
  // 降级基线短命（与首页 homeCacheLife 同口径）：内层短命而外层无条件
  // 30/60/600 时，默认设置仍被外层钉住 expire=600，中枢恢复后品牌/
  // 公告/外链策略持续用基线值分钟级。成功守原 60s 契约。
  cacheLife(homeCacheLife(degraded))
  return settings
}

// Cache Components：品牌配置是全站壳的一部分，走 'use cache' 一档
// （60s + HUB_CACHE_TAG）。根布局出现在所有页的渲染树里，这次读必须可
// 预渲染进静态壳，不能是 readStorageFresh 的 no-store 读（会让整棵树在
// 运行时被判成动态，实测 /category/[slug]/p/[n] 500 "Page changed from
// static to dynamic"）。「保存后刷新即见新值」由 /api/site 写成功后的
// 对同一标签做立即过期（revalidateTag 的 expire: 0 口径）负责——对 'use cache' 条目
// 同样立即过期，不靠绕过缓存。
export async function readSiteSettingsWithStatus(): Promise<{
  settings: SiteSettings
  degraded: boolean
}> {
  'use cache'
  cacheTag(HUB_CACHE_TAG)
  const { data, degraded } = await getFileContentWithStatus(SITE_CONTENT_PATH)
  // degraded=构建期基线（中枢不可达/空内容，github.ts FAILURE_TTL 仅 1s）：
  // 短命 5/5/30，不把一次抖动放大成 600s 的全站默认设置；成功守 30/60/600。
  cacheLife(homeCacheLife(degraded))
  return { settings: normalizeSettings(data), degraded }
}
