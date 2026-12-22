/**
 * 零结果转多引擎（P1 机会第一，FIX-QUEUE #6）。
 *
 * 背景：/search 零结果的「全网穿透」此前只有 Google/GitHub/Devv/Bilibili
 * 四个偏开发者的引擎，中文用户最常用的百度/必应/搜狗/知乎缺席——而搜索
 * 浮层里这四家都在，同一产品前后不一致，零结果页反而成了死胡同。
 *
 * 口径：
 * - 通用引擎在前（百度/必应/Google/搜狗/知乎），垂直引擎在后
 *   （GitHub/Devv/Bilibili），与 quick-search-engines 的排序原则一致；
 * - 任务意图只调顺序不删引擎：视频/教程类查询把 Bilibili 提前，
 *   代码/开源类把 GitHub/Devv 提前——用户要办的事不同，第一出口就不同；
 * - 纯函数，地址在此一处拼，组件只渲染；外跳由调用方加
 *   target=_blank + rel="noopener noreferrer nofollow"，不预取。
 */

export type TaskIntent = 'general' | 'video' | 'code'

export interface ZeroResultEngine {
  id: string
  name: string
  url: string
}

const VIDEO_HINTS = ['视频', '教程', '短剧', '直播', '剪辑', 'video', 'tutorial']
const CODE_HINTS = ['代码', '开源', 'github', 'api', 'sdk', '仓库', '编程', '开发工具', 'code', 'repo']

/**
 * 提示词命中：中文无词边界概念，保持子串；英文必须整词命中（允许复数 s），
 * 否则 capital/rapid 里的 api、annual report 里的 repo、decode 里的 code
 * 会把普通查询误判成代码意图（独立复核 ISSUE 2）。
 */
function matchesHint(q: string, hint: string): boolean {
  if (!/^[a-z]+$/.test(hint)) return q.includes(hint)
  return new RegExp(`(?<![a-z0-9])${hint}s?(?![a-z0-9])`).test(q)
}

/** 从查询词判任务意图：只认明确词，不猜；视频与代码同时命中时代码优先（更具体）。 */
export function classifyTaskIntent(query: string): TaskIntent {
  const q = query.trim().toLowerCase()
  if (!q) return 'general'
  if (CODE_HINTS.some((h) => matchesHint(q, h))) return 'code'
  if (VIDEO_HINTS.some((h) => matchesHint(q, h))) return 'video'
  return 'general'
}

const ENGINE_DEFS: Array<{ id: string; name: string; buildUrl: (enc: string) => string }> = [
  { id: 'baidu', name: '百度', buildUrl: (e) => `https://www.baidu.com/s?wd=${e}` },
  { id: 'bing', name: '必应 Bing', buildUrl: (e) => `https://www.bing.com/search?q=${e}` },
  { id: 'google', name: 'Google', buildUrl: (e) => `https://www.google.com/search?q=${e}` },
  { id: 'sogou', name: '搜狗', buildUrl: (e) => `https://www.sogou.com/web?query=${e}` },
  { id: 'zhihu', name: '知乎', buildUrl: (e) => `https://www.zhihu.com/search?type=content&q=${e}` },
  { id: 'github', name: 'GitHub 仓库代码', buildUrl: (e) => `https://github.com/search?q=${e}&type=repositories` },
  { id: 'devv', name: 'Devv 开发者专搜', buildUrl: (e) => `https://devv.ai/search?q=${e}` },
  { id: 'bilibili', name: 'Bilibili 技术视频', buildUrl: (e) => `https://search.bilibili.com/all?keyword=${e}` },
]

const INTENT_ORDER: Record<TaskIntent, string[]> = {
  general: ['baidu', 'bing', 'google', 'sogou', 'zhihu', 'github', 'devv', 'bilibili'],
  video: ['bilibili', 'baidu', 'bing', 'google', 'sogou', 'zhihu', 'github', 'devv'],
  code: ['github', 'devv', 'google', 'bing', 'baidu', 'sogou', 'zhihu', 'bilibili'],
}

/** 零结果多引擎出口：空词返回空数组（不硬凑），其余按任务意图排序。 */
export function buildZeroResultEngines(query: string): ZeroResultEngine[] {
  const q = query.trim()
  if (!q) return []
  const enc = encodeURIComponent(q)
  const byId = new Map(ENGINE_DEFS.map((d) => [d.id, d]))
  return INTENT_ORDER[classifyTaskIntent(q)].map((id) => {
    const def = byId.get(id)!
    return { id: def.id, name: def.name, url: def.buildUrl(enc) }
  })
}
