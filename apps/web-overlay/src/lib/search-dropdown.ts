/**
 * 搜索下拉两区组合（#4：最近搜索 + 大家都在搜）。
 *
 * 本模块只放纯函数，不碰 fetch / localStorage / DOM；渲染行为断言写不了
 * jsdom（根 vitest 只有 node 环境），接线由源码断言、端到端点按靠 CI E2E
 * 闭合（与 lib/recent-search.ts 同款口径）。
 *
 * 词源口径（已定，不改）：
 *  - 热搜词 = GET /api/search/hotwords（站内 180 天高频查询去零结果后取
 *    前 8 条，见 lib/hotwords-fetch.ts）；/hot 是站点榜不是热搜词，不用
 *    /api/rank/trending；不 hardcode 池子条数，按实际返回动态算。
 *  - 每页 4 条，池 8 条时恰好两页循环；池 ≤4 条时不设换批（按钮藏）。
 *  - 去重键与 components/search/recent-search-chips.tsx 的
 *    excludeHotwords 同口径（trim + 小写），最近搜索优先、热词区让位；
 *    这里不 import 那个 .tsx（会把 react/next-link 拉进 lib 层），只复用
 *    同一归一化规则，test/search-dropdown.test.ts 有等价性断言守着。
 */

/** 下拉热词每页条数：与 /search 空态前 8 对齐，切两页。 */
export const HOTWORD_PAGE_SIZE = 4

/** 下拉最近搜索上限：与面板 fetchSearchHistoryPage(limit: 8) 对齐。 */
export const RECENT_DROPDOWN_LIMIT = 8

/** 归一化键：去前后空白 + 小写（与 excludeHotwords 同口径）。 */
function normKey(word: string): string {
  return word.trim().toLowerCase()
}

/** 清洗词表：去空、去重（只留首次出现）、保序；不改传入数组。 */
function cleanWords(words: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const word of words) {
    if (typeof word !== 'string') continue
    const trimmed = word.trim()
    if (!trimmed) continue
    const key = normKey(trimmed)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(trimmed)
  }
  return out
}

/**
 * 热搜轮换取数：取第 page 页（0 起），每页 pageSize 条。
 *
 *  - 页码取模循环：第 2 页（池 8 条、每页 4 条）回到第 0 页，不抛错；
 *  - 末页不足一页不补空、不重复（如池 6 条第 1 页只给 2 条）；
 *  - 空池 → []；页码为负/NaN → 按 0 页计；pageSize <= 0 → []；
 *  - 不改传入数组。
 */
export function rotateHotwords(
  hotwords: readonly string[],
  page: number,
  pageSize: number = HOTWORD_PAGE_SIZE,
): string[] {
  if (!Number.isFinite(pageSize) || pageSize <= 0) return []
  const size = Math.trunc(pageSize)
  const pool = cleanWords(hotwords)
  if (pool.length === 0) return []
  if (pool.length <= size) return pool
  const pageCount = Math.ceil(pool.length / size)
  const safePage = Number.isFinite(page) ? Math.trunc(page) : 0
  const index = ((safePage % pageCount) + pageCount) % pageCount
  return pool.slice(index * size, index * size + size)
}

/** 热词总页数：池空或 pageSize <= 0 时为 0。 */
export function hotwordPageCount(total: number, pageSize: number = HOTWORD_PAGE_SIZE): number {
  if (!Number.isFinite(total) || total <= 0) return 0
  if (!Number.isFinite(pageSize) || pageSize <= 0) return 0
  return Math.ceil(Math.trunc(total) / Math.trunc(pageSize))
}

export interface SearchDropdownSectionsInput {
  /** 最近搜索查询词（面板已按词去重，入参仍做上限与清洗兜底）。 */
  recent: readonly string[]
  /** 热词池（GET /api/search/hotwords 返回的原始词表）。 */
  hotwords: readonly string[]
  /** 当前热词页（0 起，取模循环）。 */
  hotPage: number
  /** 每页条数，默认 4。 */
  hotPageSize?: number
}

export interface SearchDropdownSections {
  /** 最近搜索区：前 8 条，保序。 */
  recent: string[]
  /** 热词区：当页 4 条，已去掉在最近搜索区出现的词。 */
  hot: string[]
  /** 热词池总量（排重后）：供换批按钮显隐与总页数计算，不 hardcode 池子。 */
  hotTotal: number
}

/**
 * 两区合并：最近搜索优先展示（上限 8 条）；热词区先去掉已在最近搜索区
 * 出现的词（大小写/空白归一），再按 hotPage 轮换取数——排重不占换批名额。
 * 两区皆空时调用方整组隐藏（不渲染、不提示，见面板接线）。
 */
export function buildSearchDropdownSections(input: SearchDropdownSectionsInput): SearchDropdownSections {
  const recent = cleanWords(input.recent).slice(0, RECENT_DROPDOWN_LIMIT)
  const recentKeys = new Set(recent.map(normKey))
  const hotPool = cleanWords(input.hotwords).filter((word) => !recentKeys.has(normKey(word)))
  return {
    recent,
    hot: rotateHotwords(hotPool, input.hotPage, input.hotPageSize ?? HOTWORD_PAGE_SIZE),
    hotTotal: hotPool.length,
  }
}

/**
 * 换批后的读屏播报：只有多页时才播报（单页无换批按钮，播报为空串）。
 * 文案只报批号不报全部词，避免刷屏。
 */
export function hotwordRotateAnnouncement(page: number, pageCount: number): string {
  if (!Number.isFinite(pageCount) || pageCount <= 1) return ''
  const safePage = Number.isFinite(page) ? Math.trunc(page) : 0
  const index = ((safePage % pageCount) + pageCount) % pageCount
  return `已换一批，大家都在搜第 ${index + 1} 批，共 ${pageCount} 批`
}
