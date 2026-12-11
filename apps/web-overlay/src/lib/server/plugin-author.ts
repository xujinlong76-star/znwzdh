import { hubGetProbe, type HubProbe } from './hub'
import type { HubPluginAuthorResponse } from '@/lib/navhub-api/plugins';

/** 与 API 路由保持同一格式门槛：非法 key 是 404，不是「上游失败」。 */
export const AUTHOR_KEY_RE = /^[a-f0-9]{8,64}$/i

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
