/**
 * A6 ⌘K / Spotlight 快捷直达纯匹配层：任务 / 场景包 / 子站。
 *
 * 复用纪律（绝不重复造轮子）：
 *  - 任务：直接读 HOME_TASK_CAPSULES（已由 home-task-capsule-hub.test 校验过真实路由与站点）；
 *  - 场景包：只接收 /api/hub/scenes 返回并校验后的真实数据，无源返回空数组，绝不编造；
 *  - 子站：直接消费检索命中 displayHits[].site.actions，经 directSubLinks 过滤（剔除 {q} 与危险 URL）；
 *  - 匹配：统一走 matchSuggestionTextWithPinyin + getPinyinKeysForTitle，零服务端模块 import。
 */
import { HOME_TASK_CAPSULES } from '../home-task-capsules'
import { getPinyinKeysForTitle } from '../palette-actions'
import { isSafeHttpUrl, safeHref } from '../safe-url'
import { matchSuggestionTextWithPinyin } from '../search-suggestions'
import { directSubLinks, type SiteSubLink } from '../site-sub-links'

export const MAX_TASK_JUMPS = 4
export const MAX_SCENE_JUMPS = 4
export const MAX_SUBSITE_JUMPS = 6
/** 场景包接口失败后的负缓存冷却窗口（毫秒）：防止短时间内反复开合弹窗轰炸上游。 */
export const SCENES_FAILURE_COOLDOWN_MS = 60_000

export interface SpotlightSceneSummary {
  id: string
  title: string
  description: string
  siteCount: number
  stepCount: number
}

export interface SpotlightSubsiteSourceHit {
  siteId: string
  site?: {
    id: string
    title?: string | null
    url: string
    actions?: readonly SiteSubLink[]
  } | null
}

export type SpotlightQuickJumpItem =
  | {
      kind: 'task'
      id: string
      taskId: string
      title: string
      subtitle: string
      href: string
    }
  | {
      kind: 'scene'
      id: string
      title: string
      subtitle: string
      href: string
    }
  | {
      kind: 'subsite'
      id: string
      title: string
      subtitle: string
      url: string
      parentSiteId: string
      parentTitle: string
    }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseSpotlightScenesResponse(raw: unknown): SpotlightSceneSummary[] {
  if (!isRecord(raw) || !Array.isArray(raw.scenes)) return []
  const out: SpotlightSceneSummary[] = []
  for (const s of raw.scenes) {
    if (!isRecord(s)) continue
    const id = typeof s.id === 'string' ? s.id.trim() : ''
    const title = typeof s.title === 'string' ? s.title.trim() : ''
    const siteCount = typeof s.siteCount === 'number' && Number.isFinite(s.siteCount) ? Math.trunc(s.siteCount) : 0
    if (!id || !title || siteCount <= 0) continue
    const stepCount = typeof s.stepCount === 'number' && Number.isFinite(s.stepCount) ? Math.trunc(s.stepCount) : 0
    const description = typeof s.description === 'string' ? s.description.trim() : ''
    out.push({ id, title, description, siteCount, stepCount })
  }
  return out
}

export function matchSpotlightTasks(query: string): SpotlightQuickJumpItem[] {
  const q = query.trim()
  if (!q) return []
  const labelHits: SpotlightQuickJumpItem[] = []
  const otherHits: SpotlightQuickJumpItem[] = []
  for (const capsule of HOME_TASK_CAPSULES) {
    const labelMatched = matchSuggestionTextWithPinyin(q, capsule.label, getPinyinKeysForTitle(capsule.label))
    const entryTitles = capsule.entries.map((e) => e.title).join(' ')
    const haystack = `${capsule.label} ${capsule.description} ${capsule.searchQuery} ${entryTitles}`
    if (!labelMatched && !matchSuggestionTextWithPinyin(q, haystack, getPinyinKeysForTitle(capsule.label))) continue
    const item: SpotlightQuickJumpItem = {
      kind: 'task',
      id: `task-${capsule.id}`,
      taskId: capsule.id,
      title: capsule.label,
      subtitle: capsule.description,
      href: `/?task=${encodeURIComponent(capsule.id)}`,
    }
    if (labelMatched) labelHits.push(item)
    else otherHits.push(item)
  }
  return [...labelHits, ...otherHits].slice(0, MAX_TASK_JUMPS)
}

export function matchSpotlightScenes(
  query: string,
  scenes: readonly SpotlightSceneSummary[],
): SpotlightQuickJumpItem[] {
  const q = query.trim()
  if (!q || scenes.length === 0) return []
  const out: SpotlightQuickJumpItem[] = []
  for (const scene of scenes) {
    const haystack = `${scene.title} ${scene.description} 场景 场景包`
    if (!matchSuggestionTextWithPinyin(q, haystack, getPinyinKeysForTitle(scene.title))) continue
    const countLabel = scene.stepCount > 0 ? `${scene.siteCount} 站 · ${scene.stepCount} 步` : `${scene.siteCount} 站`
    out.push({
      kind: 'scene',
      id: `scene-${scene.id}`,
      title: scene.title,
      subtitle: scene.description ? `${countLabel} · ${scene.description}` : countLabel,
      href: `/scenes/${encodeURIComponent(scene.id)}`,
    })
    if (out.length >= MAX_SCENE_JUMPS) break
  }
  return out
}

export function extractSpotlightSubsites(
  query: string,
  displayHits: readonly SpotlightSubsiteSourceHit[],
): SpotlightQuickJumpItem[] {
  const q = query.trim()
  if (!q || displayHits.length === 0) return []
  const out: SpotlightQuickJumpItem[] = []
  const seen = new Set<string>()
  for (const hit of displayHits) {
    const site = hit.site
    if (!site || !Array.isArray(site.actions) || site.actions.length === 0) continue
    const parentTitle = (site.title ?? '').trim() || site.url
    const links = directSubLinks(site.actions)
    for (const link of links) {
      const url = safeHref(link.urlTemplate, '')
      if (!url || !isSafeHttpUrl(url)) continue
      const haystack = `${link.label} ${link.description ?? ''} ${parentTitle}`
      if (!matchSuggestionTextWithPinyin(q, haystack, getPinyinKeysForTitle(link.label))) continue
      const dedupeKey = `${site.id}::${url}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      out.push({
        kind: 'subsite',
        id: `subsite-${site.id}-${link.id}`,
        title: link.label,
        subtitle: link.description ? `${parentTitle} · ${link.description}` : `${parentTitle} 子站入口`,
        url,
        parentSiteId: site.id,
        parentTitle,
      })
      if (out.length >= MAX_SUBSITE_JUMPS) return out
    }
  }
  return out
}

export function buildSpotlightQuickJumps({
  query,
  scenes,
  displayHits,
}: {
  query: string
  scenes: readonly SpotlightSceneSummary[]
  displayHits: readonly SpotlightSubsiteSourceHit[]
}): SpotlightQuickJumpItem[] {
  if (!query.trim()) return []
  return [
    ...matchSpotlightTasks(query),
    ...matchSpotlightScenes(query, scenes),
    ...extractSpotlightSubsites(query, displayHits),
  ]
}

export function spotlightQuickJumpBadge(kind: SpotlightQuickJumpItem['kind']): string {
  if (kind === 'task') return '任务'
  if (kind === 'scene') return '场景包'
  return '子站'
}
