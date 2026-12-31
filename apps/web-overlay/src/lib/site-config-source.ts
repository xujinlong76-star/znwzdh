import { cacheLife, cacheTag } from 'next/cache'
import { getFileContentWithStatus } from '@/lib/github'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { normalizeSettings, SITE_CONTENT_PATH, type SiteSettings } from '@/lib/site-settings'

type SiteSettingsWithStatus = {
  settings: SiteSettings
  degraded: boolean
}

class SiteSettingsCacheBypassError extends Error {
  readonly fallback: SiteSettingsWithStatus
  constructor(fallback: SiteSettingsWithStatus) {
    super('site-settings-degraded')
    this.fallback = fallback
  }
}

async function readSiteSettingsWithStatusCached(): Promise<SiteSettingsWithStatus> {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  const { data, degraded } = await getFileContentWithStatus(SITE_CONTENT_PATH)
  const result: SiteSettingsWithStatus = { settings: normalizeSettings(data), degraded }
  // 降级结果绝不进 'use cache'：避免中枢短暂抖动把全站品牌配置锁死 10 分钟空壳；
  // 抛错携带当次归一化默认值，由外层 catch 当次降级返回。
  if (degraded) {
    throw new SiteSettingsCacheBypassError(result)
  }
  return result
}

/**
 * 读站点设置（带状态的读取只取 settings 部分）。
 * 复用 readSiteSettingsWithStatus：外层不额外套 'use cache' 避免锁死降级默认值，
 * 且不引入 no-store / headers() / Date.now() 等动态 API，保持 Cache Components 预渲染兼容。
 * @returns 站点设置
 */
export async function readSiteSettings(): Promise<SiteSettings> {
  return (await readSiteSettingsWithStatus()).settings
}

// Cache Components：品牌配置是全站壳的一部分，走 'use cache' 一档
// （60s + HUB_CACHE_TAG）。根布局出现在所有页的渲染树里，这次读必须可
// 预渲染进静态壳，不能是 readStorageFresh 的 no-store 读（会让整棵树在
// 运行时被判成动态，实测 /category/[slug]/p/[n] 500 "Page changed from
// static to dynamic"）。「保存后刷新即见新值」由 /api/site 写成功后的
// 对同一标签做立即过期（revalidateTag 的 expire: 0 口径）负责——对 'use cache' 条目
// 同样立即过期，不靠绕过缓存。
export async function readSiteSettingsWithStatus(): Promise<SiteSettingsWithStatus> {
  try {
    return await readSiteSettingsWithStatusCached()
  } catch (err) {
    if (err instanceof SiteSettingsCacheBypassError) return err.fallback
    return { settings: normalizeSettings(null), degraded: true }
  }
}
