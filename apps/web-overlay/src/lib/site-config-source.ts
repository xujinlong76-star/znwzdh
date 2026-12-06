import { cacheLife, cacheTag } from 'next/cache'
import { getFileContentWithStatus } from '@/lib/github'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { normalizeSettings, SITE_CONTENT_PATH, type SiteSettings } from '@/lib/site-settings'

/**
 * 读站点设置（带状态的读取只取 settings 部分）。
 * @returns 站点设置
 */
export async function readSiteSettings(): Promise<SiteSettings> {
  // 本身即 'use cache'：根布局与元数据链直接 await 本函数时，预渲染只
  // 认直接 await 的缓存函数（隔一层普通 async 包装会被判 runtime data）。
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  return (await readSiteSettingsWithStatus()).settings
}

// Cache Components：品牌配置是全站壳的一部分，走 'use cache' 一档
// （60s + HUB_CACHE_TAG）。根布局出现在所有页的渲染树里，这次读必须可
// 预渲染进静态壳，不能是 readStorageFresh 的 no-store 读（会让整棵树在
// 运行时被判成动态，实测 /category/[slug]/p/[n] 500 "Page changed from
// static to dynamic"）。「保存后刷新即见新值」由 /api/site 写成功后的
// revalidateTag(HUB_CACHE_TAG, { expire: 0 }) 负责——对 'use cache' 条目
// 同样立即过期，不靠绕过缓存。
export async function readSiteSettingsWithStatus(): Promise<{
  settings: SiteSettings
  degraded: boolean
}> {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  const { data, degraded } = await getFileContentWithStatus(SITE_CONTENT_PATH)
  return { settings: normalizeSettings(data), degraded }
}
