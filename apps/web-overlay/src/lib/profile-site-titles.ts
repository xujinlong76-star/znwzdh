import { hubGet, type HubSite } from '@/lib/navhub-api'

/** 一次最多补全的标题数（与页面展示的最近访问上限一致）。 */
export const PROFILE_SITE_TITLE_LIMIT = 20

/**
 * 批量取站点标题：预取命中直接用，缺失的逐个走公开接口补齐。
 *
 * 为什么不能继续用 `/api/sites?ids=`：那是枢纽的 read 面（管理列表），
 * `/api/hub` 网关要求管理员会话，匿名访客会拿到 403 —— 个人偏好页对
 * 所有登录用户开放，不能靠管理员权限取标题。
 *
 * 公开面只有 `/api/sites/:id`（scope=public）：逐 id 取，已删除/待审站点
 * 回 404，正好由展示层过滤，不会把内部 id 暴露成标题。
 *
 * @param ids 站点 id 列表（按调用方顺序，最多取前 20 个）
 * @param prefetched 画像接口已下发的标题映射
 * @param fetchSite 站点读取函数（测试可注入）
 * @returns id 到标题的映射；取不到的项不写入
 */
export async function loadProfileSiteTitles(
  ids: string[],
  prefetched?: Record<string, string>,
  fetchSite: (id: string) => Promise<{ id: string; title?: string | null } | null> = (id) =>
    hubGet<HubSite>('/api/sites/' + encodeURIComponent(id)),
): Promise<Record<string, string>> {
  const selected = ids.slice(0, PROFILE_SITE_TITLE_LIMIT)
  const out: Record<string, string> = { ...(prefetched ?? {}) }
  const missing = selected.filter((id) => !out[id])
  if (missing.length === 0) return out

  // 用 allSettled：单个站点失败（删除/待审/网络抖动）不能拖垮其余标题。
  const results = await Promise.allSettled(missing.map((id) => fetchSite(id)))
  results.forEach((result, index) => {
    const id = missing[index]
    if (!id || result.status !== 'fulfilled') return
    const title = result.value?.title
    if (title) out[id] = title
  })
  return out
}
