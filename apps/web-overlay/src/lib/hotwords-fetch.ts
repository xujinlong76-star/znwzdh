/**
 * 热搜词轻量读取端（#4：搜索下拉「大家都在搜」）。
 *
 * 仿 lib/recent-search-fetch.ts 的模式：只依赖 fetch，不 import 134KB 的
 * navhub-api；走同源代理 /api/hub/search/hotwords（中枢
 * GET /api/search/hotwords，public、无身份头、60s 缓存，返回前 8 条）。
 *
 * 失败一律返回 []：取不到就当没有，不抛错、不弹提示——热词组是附加信息，
 * 缺了整组隐藏（与 HotwordChips / RecentSearchChips 同口径），不阻塞面板
 * 其他分组。只在浏览器里调（面板是客户端组件）。
 */

const HOTWORDS_URL = '/api/hub/search/hotwords'

/** 取热搜词池（已去空去重、上限 8 条，与中枢 slice(0, 8) 对齐）。 */
export async function fetchHotwords(): Promise<string[]> {
  try {
    const res = await fetch(HOTWORDS_URL, { headers: { Accept: 'application/json' } })
    if (!res.ok) return []
    const data = (await res.json()) as { hotwords?: unknown }
    if (!data || !Array.isArray(data.hotwords)) return []
    const seen = new Set<string>()
    const out: string[] = []
    for (const word of data.hotwords) {
      if (typeof word !== 'string') continue
      const trimmed = word.trim()
      if (!trimmed) continue
      const key = trimmed.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(trimmed)
    }
    return out.slice(0, 8)
  } catch {
    return []
  }
}
