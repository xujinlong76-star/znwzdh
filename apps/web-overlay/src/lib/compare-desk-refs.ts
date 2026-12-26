/**
 * A4 决策对比台轻量引用工具（零 import，供详情页按钮与客户端控件独立复用）。
 *
 * 与重型 compare-desk.ts（证据组装、子站种子、健康/死链口径）解耦，
 * 避免详情页「加入对比」按钮与客户端控件静态拖入无关模块。
 */
export const COMPARE_DESK_MIN_SITES = 2
export const COMPARE_DESK_MAX_SITES = 4
export const COMPARE_DESK_QUERY_PARAM = 'sites'

export interface CompareDeskSuggestion {
  ref: string
  id: string
  slug: string | null
  title: string
  url: string
  categoryTitle: string | null
}

export type CompareDeskValidation =
  | { ok: true; refs: string[] }
  | { ok: false; reason: 'too_few' | 'too_many'; refs: string[]; message: string }

const MAX_REF_LENGTH = 200

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/** 逗号分隔的站点 id/slug 列表归一化：trim、过滤空值/控制字符/超长串、按原序去重。 */
export function parseCompareDeskRefs(raw: string | null | undefined): string[] {
  if (!raw) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const part of raw.split(',')) {
    const token = part.trim()
    if (!token || token.length > MAX_REF_LENGTH || hasControlChar(token)) continue
    if (seen.has(token)) continue
    seen.add(token)
    out.push(token)
  }
  return out
}

/** 从路由 searchParams 解析对比目标：优先 sites，缺失时兼容旧 siteIds 参数。 */
export function resolveCompareDeskQuery(
  params: Record<string, string | string[] | undefined>,
): string[] {
  const firstValue = (raw: string | string[] | undefined): string | null => {
    if (typeof raw === 'string') return raw
    if (Array.isArray(raw)) return raw.join(',')
    return null
  }
  const primary = firstValue(params[COMPARE_DESK_QUERY_PARAM])
  if (primary && primary.trim()) return parseCompareDeskRefs(primary)
  const legacy = firstValue(params.siteIds)
  return parseCompareDeskRefs(legacy)
}

/** 2–4 站数量校验：去重后再判上下限。 */
export function validateCompareDeskRefs(refs: readonly string[]): CompareDeskValidation {
  const normalized = parseCompareDeskRefs(refs.join(','))
  if (normalized.length < COMPARE_DESK_MIN_SITES) {
    return {
      ok: false,
      reason: 'too_few',
      refs: normalized,
      message: `请选择 ${COMPARE_DESK_MIN_SITES}–${COMPARE_DESK_MAX_SITES} 个站点进行对比（当前已选 ${normalized.length} 个）。`,
    }
  }
  if (normalized.length > COMPARE_DESK_MAX_SITES) {
    return {
      ok: false,
      reason: 'too_many',
      refs: normalized,
      message: `一次最多对比 ${COMPARE_DESK_MAX_SITES} 个站点，请先移除多余站点。`,
    }
  }
  return { ok: true, refs: normalized }
}

/** 规范分享引用：有 slug 用 slug，缺失或空白退回 id。 */
export function canonicalCompareSiteRef(site: { id: string; slug?: string | null }): string {
  const slug = typeof site.slug === 'string' ? site.slug.trim() : ''
  return slug || site.id.trim()
}

/** 跨 id / slug / 大小写判重：防止同一站点以 slug 与 id 重复加入对比。 */
export function isDuplicateCompareRef(
  candidate: { ref: string; id?: string | null; slug?: string | null },
  activeRefs: readonly string[],
  activeIds: readonly string[] = [],
  activeSlugs: readonly string[] = [],
): boolean {
  const existing = new Set<string>()
  for (const list of [activeRefs, activeIds, activeSlugs]) {
    for (const raw of list) {
      const key = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
      if (key) existing.add(key)
    }
  }
  for (const raw of [candidate.ref, candidate.id, candidate.slug]) {
    const key = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
    if (key && existing.has(key)) return true
  }
  return false
}

/** 构造可分享 SSR URL（逐项 encodeURIComponent）；allowPartial 仅放行 1 站预填。 */
export function buildCompareDeskHref(
  refs: readonly string[],
  options?: { allowPartial?: boolean },
): string {
  const normalized = parseCompareDeskRefs(refs.join(','))
  if (normalized.length > COMPARE_DESK_MAX_SITES) {
    throw new Error(`一次最多对比 ${COMPARE_DESK_MAX_SITES} 个站点，请先移除多余站点。`)
  }
  if (options?.allowPartial) {
    if (normalized.length === 0) return '/compare/desk'
  } else {
    const validated = validateCompareDeskRefs(normalized)
    if (!validated.ok) throw new Error(validated.message)
  }
  return `/compare/desk?${COMPARE_DESK_QUERY_PARAM}=${normalized.map(encodeURIComponent).join(',')}`
}
