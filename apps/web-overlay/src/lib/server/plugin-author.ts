import { hubGetProbe, type HubProbe } from './hub'
import type { HubPluginAuthorResponse } from '@/lib/navhub-api/plugins'
import { AUTHOR_KEY_RE } from '@/lib/plugins/author-key'

export { AUTHOR_KEY_RE }

/**
 * 拉取某作者名下的插件列表（服务端直取中枢作者接口，前 100 条）。
 * @param key 作者标识
 * @param revalidate 缓存秒数，默认 60
 * @returns 插件作者响应（含探测包装）
 */
export function loadPluginAuthor(
  key: string,
  revalidate = 60,
): Promise<HubProbe<HubPluginAuthorResponse>> {
  return hubGetProbe<HubPluginAuthorResponse>(
    '/api/plugins/author/' + encodeURIComponent(key) + '?limit=100',
    revalidate,
  )
}
