/**
 * 待找（搜索容错纠错 · 出口一）前端客户端。
 *
 * 两条路（协调人决定 4）：
 * - 登录态：调 BFF /api/me/wanted（navhub-api 的 saveWanted/listWanted/
 *   deleteWanted），收录时站内通知；
 * - 匿名：localStorage `navhub.wanted.v1` 只存查询串（仿 WATCHLIST_STORAGE_KEY），
 *   界面明示「登录后才能在收录时通知你」——存着但不通知。
 *
 * 本文件只做「存/列/删 + 匿名回退」的判定；UI 在
 * components/search/wanted-actions.tsx。
 */
import { deleteWanted, listWanted, saveWanted, type WantedSearchItem } from './navhub-api/favorites'
import { readRaw, writeRaw, writeRawOrThrow } from './browser-storage'

export const WANTED_STORAGE_KEY = 'navhub.wanted.v1'
export const WANTED_QUERY_MAX_LENGTH = 256

interface LocalWantedItem {
  query: string
  correctedQuery: string | null
  createdAt: number
}

type WantedSaveResult =
  | { mode: 'server'; item: WantedSearchItem; duplicate: boolean }
  | { mode: 'local'; item: LocalWantedItem; duplicate: boolean }

/**
 * 规范化待找搜索词：控制字符换空格、连续空白压成一个、截断到上限。
 * @param raw 原始搜索词
 * @returns 规范化后的搜索词
 */
export function normalizeWantedQuery(raw: string): string {
  return (raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, WANTED_QUERY_MAX_LENGTH)
    .trim()
}

// 读本地待找列表：解析失败或结构不对返回空数组
function readLocal(): LocalWantedItem[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = readRaw(WANTED_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as LocalWantedItem[]
    return Array.isArray(parsed) ? parsed.filter((i) => i && typeof i.query === 'string') : []
  } catch {
    return []
  }
}

// 写本地待找列表到 localStorage：写入成功返回 true，失败返回 false
function writeLocal(items: LocalWantedItem[]): boolean {
  if (typeof window === 'undefined') return false
  try {
    writeRawOrThrow(WANTED_STORAGE_KEY, JSON.stringify(items))
    return true
  } catch {
    return false
  }
}

/**
 * 列出本地待找搜索：按创建时间倒序排列。
 * @returns 本地待找列表
 */
export function listLocalWanted(): LocalWantedItem[] {
  return readLocal().sort((a, b) => b.createdAt - a.createdAt)
}

/**
 * 存为待找：先调服务端（登录态），401 即匿名 → 本地存一份。
 * 返回 mode 告诉调用方渲染哪句文案（本地态必须明示「登录后才能通知」）。
 */
export async function saveWantedSearch(
  query: string,
  correctedQuery?: string | null,
): Promise<WantedSaveResult> {
  const q = normalizeWantedQuery(query)
  if (!q) throw new Error('查询词为空')
  try {
    const { item, duplicate } = await saveWanted(q, correctedQuery ?? null)
    return { mode: 'server', item, duplicate: duplicate ?? false }
  } catch (err) {
    if ((err as { status?: number })?.status !== 401) throw err
    const items = readLocal()
    const existing = items.find((i) => i.query === q)
    if (existing) return { mode: 'local', item: existing, duplicate: true }
    const item: LocalWantedItem = { query: q, correctedQuery: correctedQuery ?? null, createdAt: Date.now() }
    // 写入失败（配额满/隐私模式）必须抛错：忽略 false 会向用户假报「已存为待找」，
    // 实际什么都没存下；两个调用方都已有 catch 显示「这次没能存下来」。
    if (!writeLocal([item, ...items])) throw new Error('本地待找写入失败')
    return { mode: 'local', item, duplicate: false }
  }
}

/**
 * 我的待找列表：登录态读服务端；401 时读本地（匿名也能看到自己存过的）。
 * anonymous 必须随结果一起返回（DS1204-A3）：本地列表为空时视图无从判断
 * 匿名与否，空态会向匿名用户承诺「收录了就通知你」——匿名存的待找不通知，
 * 文案必须据此如实区分。
 */
export async function listWantedSearches(): Promise<{
  items: Array<WantedSearchItem | LocalWantedItem>
  anonymous: boolean
}> {
  try {
    return { items: await listWanted(), anonymous: false }
  } catch (err) {
    if ((err as { status?: number })?.status !== 401) throw err
    return { items: listLocalWanted(), anonymous: true }
  }
}

/**
 * 删除一条待找搜索：本地模式改 localStorage，服务端模式调服务端接口。
 * @param idOrQuery 待找 id 或搜索词
 * @param mode 删除模式：local 本地或 server 服务端
 * @returns 删除成功返回 true，否则返回 false
 */
export async function deleteWantedSearch(idOrQuery: string, mode: 'server' | 'local'): Promise<boolean> {
  if (mode === 'local') {
    const items = readLocal().filter((i) => i.query !== idOrQuery)
    return writeLocal(items)
  }
  return deleteWanted(idOrQuery)
}
