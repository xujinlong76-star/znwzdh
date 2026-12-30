import { readRaw, removeRaw, writeRawOrThrow } from './browser-storage'

/**
 * /brief 关注词（2026-12-31 同行研究落地项，TrendRadar 自选关键词的
 * 本机版）：用户在简报页添加关注词，命中的热榜标题置顶成组、高亮
 * 命中词；未命中条目仍在原榜可见，不隐藏、不重排原榜。
 *
 * 口径：
 *   - 只存本机 localStorage，免登录、不上传、不推送、不打扰；
 *   - 无关注词时页面与现状一致（只有一个紧凑入口，不出分组）；
 *   - 空词/纯空白词绝不匹配任何标题（防一词误伤全榜）；
 *   - 没有真实趋势/新增数据字段，就不做趋势/新增标记（不编造）。
 *
 * 本文件只放纯函数 + 存储读写，存储不可用时返回空/false，不抛。
 */

/** 关注词存储键。独立键，不与专注/收藏等既有键混在一起。 */
export const BRIEF_FOLLOW_STORAGE_KEY = 'navhub.brief.followKeywords.v1'
/** 最多关注这么多词：再多置顶分组就和全榜没区别了。 */
export const BRIEF_FOLLOW_MAX_KEYWORDS = 20
/** 单个关注词最多这么多字：标题子串匹配，长词几乎永不命中。 */
export const BRIEF_FOLLOW_MAX_LENGTH = 30

/** 规范化一个关注词：去首尾空白、连续空白折成一个空格、超长截断。空串 = 没内容。 */
export function normalizeFollowKeyword(raw: string): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/\s+/g, ' ').trim().slice(0, BRIEF_FOLLOW_MAX_LENGTH)
}

function keywordKey(keyword: string): string {
  return normalizeFollowKeyword(keyword).toLowerCase()
}

/** 清洗一串关注词：逐项规范化、去空、大小写不敏感去重（保留先出现写法）、截到上限。 */
export function cleanFollowKeywords(raw: readonly unknown[]): string[] {
  const seen = new Set<string>()
  const cleaned: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const keyword = normalizeFollowKeyword(entry)
    if (!keyword) continue
    const key = keyword.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    cleaned.push(keyword)
    if (cleaned.length >= BRIEF_FOLLOW_MAX_KEYWORDS) break
  }
  return cleaned
}

/** 解析存储里的关注词：坏 JSON、非数组、混入坏项一律清洗后返回，不抛。 */
export function parseFollowKeywords(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []
  return cleanFollowKeywords(parsed)
}

export type AddFollowKeywordResult =
  | { ok: true; keywords: string[] }
  | { ok: false; reason: 'empty' | 'duplicate' | 'full'; keywords: string[] }

/** 添加一个关注词：空词/重复/达上限时拒绝并原样返回现有词表（不改输入）。 */
export function addFollowKeyword(
  keywords: readonly string[],
  raw: string,
): AddFollowKeywordResult {
  const current = cleanFollowKeywords(keywords)
  const keyword = normalizeFollowKeyword(raw)
  if (!keyword) return { ok: false, reason: 'empty', keywords: current }
  if (current.some((k) => keywordKey(k) === keyword.toLowerCase())) {
    return { ok: false, reason: 'duplicate', keywords: current }
  }
  if (current.length >= BRIEF_FOLLOW_MAX_KEYWORDS) {
    return { ok: false, reason: 'full', keywords: current }
  }
  return { ok: true, keywords: [...current, keyword] }
}

/** 删除一个关注词（大小写不敏感）；删不存在/空词时原样返回。 */
export function removeFollowKeyword(keywords: readonly string[], raw: string): string[] {
  const current = cleanFollowKeywords(keywords)
  const key = keywordKey(raw)
  if (!key) return current
  return current.filter((k) => keywordKey(k) !== key)
}

/**
 * 标题命中了哪些关注词：子串匹配、大小写不敏感。
 * 空词/纯空白词先清洗掉，绝不匹配任何标题；空标题不命中。
 */
export function matchFollowKeywords(title: string, keywords: readonly string[]): string[] {
  if (typeof title !== 'string' || !title) return []
  const haystack = title.toLowerCase()
  return cleanFollowKeywords(keywords).filter((keyword) =>
    haystack.includes(keyword.toLowerCase()),
  )
}

export interface BriefFollowItem {
  title: string
  url: string
  sourceName: string
}

export interface BriefFollowMatch<T extends BriefFollowItem = BriefFollowItem> {
  item: T
  matchedKeywords: string[]
}

/**
 * 从榜单条目里挑命中项（置顶分组的原料）：保持原榜顺序、带命中词。
 * 只挑不删——未命中条目仍由原榜渲染，这里不改输入、不隐藏任何条目。
 */
export function selectFollowMatches<T extends BriefFollowItem>(
  items: readonly T[],
  keywords: readonly string[],
): Array<BriefFollowMatch<T>> {
  const cleaned = cleanFollowKeywords(keywords)
  if (cleaned.length === 0) return []
  const matches: Array<BriefFollowMatch<T>> = []
  for (const item of items) {
    const matchedKeywords = matchFollowKeywords(item.title, cleaned)
    if (matchedKeywords.length > 0) matches.push({ item, matchedKeywords })
  }
  return matches
}

/** 读本机关注词（服务端渲染 / 存储不可用 / 数据损坏时返回空数组，不抛）。 */
export function readFollowKeywords(): string[] {
  try {
    if (typeof window === 'undefined') return []
    return parseFollowKeywords(readRaw(BRIEF_FOLLOW_STORAGE_KEY))
  } catch {
    return []
  }
}

/** 写本机关注词：写不进去返回 false（调用方据此提示，不静默丢词）。 */
export function writeFollowKeywords(keywords: readonly string[]): boolean {
  try {
    if (typeof window === 'undefined') return false
    writeRawOrThrow(BRIEF_FOLLOW_STORAGE_KEY, JSON.stringify(cleanFollowKeywords(keywords)))
    return true
  } catch {
    return false
  }
}

/** 清空本机关注词（一键清空）：失败返回 false。 */
export function clearFollowKeywords(): boolean {
  try {
    if (typeof window === 'undefined') return false
    return removeRaw(BRIEF_FOLLOW_STORAGE_KEY)
  } catch {
    return false
  }
}
