/**
 * 每日简报热点跨源去重纯函数。
 *
 * 与 feat/briefing-dedupe-a-1224 口径对齐：
 * - 以规范化标题键（NFKC + 小写 + 去空白与标点）为主键，以规范化 URL（去 hash 与末尾斜杠）为辅键；
 * - 同题多源上榜只保留首次出现条目（展示保留原文与原链接），并附上 sourceCount（不同源数）供 UI 标注「N源上榜」。
 */
import type { HubBriefHotPick } from '@/lib/server/brief'

export type DedupedBriefHotPick<T extends HubBriefHotPick = HubBriefHotPick> = T & {
  sourceCount: number
}

/** 规范化热搜标题键：NFKC + 小写 + 去空白与常见标点符号。 */
export function normalizeBriefTopicKey(title: string): string {
  return title
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
}

/** 规范化 URL 键：去除 hash 与多余末尾斜杠，解析失败时退回 trim 后原文。 */
function normalizeTopicUrlKey(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    parsed.hash = ''
    const cleaned = parsed.toString()
    return cleaned.length > 1 && cleaned.endsWith('/') ? cleaned.slice(0, -1) : cleaned
  } catch {
    return trimmed
  }
}

/**
 * 跨源去重每日简报精选条目，保留首次出现顺序并统计不同来源数量。
 * @param picks 原始热榜精选条目数组
 * @returns 去重后的精选条目数组（每项带 sourceCount）
 */
export function dedupeHotPicks<T extends HubBriefHotPick>(picks: readonly T[]): DedupedBriefHotPick<T>[] {
  const result: Array<DedupedBriefHotPick<T>> = []
  const indexByTitle = new Map<string, number>()
  const indexByUrl = new Map<string, number>()
  const sourcesByIdx: Array<Set<string>> = []

  for (const item of picks) {
    const titleKey = normalizeBriefTopicKey(item.title)
    const urlKey = normalizeTopicUrlKey(item.url)
    const existingIdx =
      (titleKey && indexByTitle.has(titleKey) ? indexByTitle.get(titleKey) : undefined) ??
      (urlKey && indexByUrl.has(urlKey) ? indexByUrl.get(urlKey) : undefined)

    if (existingIdx !== undefined) {
      sourcesByIdx[existingIdx].add(item.source)
      result[existingIdx].sourceCount = sourcesByIdx[existingIdx].size
      continue
    }

    const idx = result.length
    const sourceSet = new Set<string>([item.source])
    sourcesByIdx.push(sourceSet)
    result.push({ ...item, sourceCount: 1 })
    if (titleKey) indexByTitle.set(titleKey, idx)
    if (urlKey) indexByUrl.set(urlKey, idx)
  }

  return result
}
