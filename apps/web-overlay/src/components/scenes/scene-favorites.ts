/**
 * 场景收藏（本机）：localStorage 版，解决「收藏入口」缺失而暂不引入新后端表。
 *
 * 为什么先用本机：站点收藏已有账号同步，但场景是编辑清单、数量只有 24+，
 * 跨端同步的收益远小于建表 + BFF 身份链路的成本；先让收藏可用，等场景
 * 数量上来（AI 生成/UGC 上线后）再迁到账号域，键名带 v1 以便迁移时区分。
 *
 * 纪律：
 * - 只存场景 id 字符串数组，不存标题/站点（清单刷新后标题会变）；
 * - 任何 localStorage 异常（隐私模式、配额满、坏 JSON）都不抛给 UI，
 *   退化为空集合，页面照常渲染。
 */

export const SCENE_FAVORITES_KEY = 'navhub.scene-favorites.v1'

export function toggleFavoriteId(list: readonly string[], sceneId: string): string[] {
  const id = sceneId.trim()
  if (!id) return [...list]
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id]
}

export function parseFavoriteIds(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const seen = new Set<string>()
    for (const item of parsed) {
      if (typeof item !== 'string') continue
      const id = item.trim()
      if (id) seen.add(id)
    }
    return [...seen]
  } catch {
    return []
  }
}

function storageOf(): Storage | null {
  try {
    if (typeof window === 'undefined') return null
    return window.localStorage
  } catch {
    return null
  }
}

export function readFavoriteIds(): string[] {
  const storage = storageOf()
  if (!storage) return []
  try {
    return parseFavoriteIds(storage.getItem(SCENE_FAVORITES_KEY))
  } catch {
    return []
  }
}

export function writeFavoriteIds(ids: readonly string[]): void {
  const storage = storageOf()
  if (!storage) return
  try {
    storage.setItem(SCENE_FAVORITES_KEY, JSON.stringify(ids))
  } catch {
    // 配额满/隐私模式：收藏不落盘，但当前会话内的 UI 状态仍由组件自己维护
  }
}

export function isFavoriteId(ids: readonly string[], sceneId: string): boolean {
  return ids.includes(sceneId)
}
