/**
 * 网址包体检面板的纯派生计算（指标/计数/筛选），无 React 依赖，可独立单测。
 * 由 plugin-url-health-panel.tsx 拆分（Wave 3 §6.3），口径不变。
 */

import {
  SitePackListItem,
  HistoricalSummary,
  AuditResult,
  ownGet,
} from './types'

export type HealthFilter = 'all' | 'issues' | 'healthy' | 'untested'

/** 6 维全局实时汇总指标 */
export function computeGlobalMetrics(
  packs: SitePackListItem[],
  results: Record<string, AuditResult>,
  history: Record<string, HistoricalSummary>,
) {
    let auditedPacks = 0
    let totalSampled = 0
    let totalOk = 0
    let totalBlocked = 0
    let totalSuspicious = 0
    let totalBroken = 0

    for (const pack of packs) {
      const snap = ownGet(results, pack.slug) || ownGet(history, pack.slug)
      if (snap && snap.auditedAt) {
        auditedPacks++
        totalSampled += snap.sampled ?? 0
        totalOk += snap.okCount ?? 0
        totalBlocked += snap.blockedCount ?? 0
        totalSuspicious += snap.suspiciousCount ?? 0
        totalBroken += snap.brokenCount ?? 0
      }
    }

    const reachability = totalSampled > 0 ? Math.round(((totalOk + totalBlocked) / totalSampled) * 1000) / 10 : null

    return {
      auditedPacks,
      totalPacks: packs.length,
      totalSampled,
      totalOk,
      totalBlocked,
      totalSuspicious,
      totalBroken,
      reachability,
    }
}

/** 各筛选档位的包计数 */
export function computeCounts(
  packs: SitePackListItem[],
  results: Record<string, AuditResult>,
  history: Record<string, HistoricalSummary>,
) {
    let issues = 0
    let healthy = 0
    let untested = 0
    for (const p of packs) {
      const snap = ownGet(results, p.slug) || ownGet(history, p.slug)
      if (!snap || !snap.auditedAt) {
        untested++
      } else if ((snap.brokenCount ?? 0) > 0 || (snap.suspiciousCount ?? 0) > 0) {
        issues++
      } else {
        healthy++
      }
    }
    return { issues, healthy, untested }
}

/** 按筛选/搜索/排序派生可见包列表 */
export function filterPacks(
  packs: SitePackListItem[],
  results: Record<string, AuditResult>,
  history: Record<string, HistoricalSummary>,
  filter: HealthFilter,
  deferredSearch: string,
  sortBy: 'default' | 'reachability_asc' | 'broken_desc' | 'name',
) {
    return packs
      .filter((pack) => {
        const snap = ownGet(results, pack.slug) || ownGet(history, pack.slug)
        const hasTested = Boolean(snap && snap.auditedAt)
        const hasIssues = snap ? (snap.brokenCount ?? 0) > 0 || (snap.suspiciousCount ?? 0) > 0 : false

        if (filter === 'issues' && (!hasTested || !hasIssues)) return false
        if (filter === 'healthy' && (!hasTested || hasIssues)) return false
        if (filter === 'untested' && hasTested) return false

        if (deferredSearch.trim()) {
          const term = deferredSearch.toLowerCase().trim()
          const matchName = pack.name.toLowerCase().includes(term)
          const matchSlug = pack.slug.toLowerCase().includes(term)
          const matchDesc = pack.description ? pack.description.toLowerCase().includes(term) : false
          const matchTags = pack.tags ? pack.tags.some((t) => t.toLowerCase().includes(term)) : false
          if (!matchName && !matchSlug && !matchDesc && !matchTags) return false
        }
        return true
      })
      .sort((a, b) => {
        const snapA = ownGet(results, a.slug) || ownGet(history, a.slug)
        const snapB = ownGet(results, b.slug) || ownGet(history, b.slug)

        if (sortBy === 'reachability_asc') {
          const rateA = snapA?.reachability ?? 999
          const rateB = snapB?.reachability ?? 999
          return rateA - rateB
        }
        if (sortBy === 'broken_desc') {
          const brokenA = snapA?.brokenCount ?? 0
          const brokenB = snapB?.brokenCount ?? 0
          return brokenB - brokenA
        }
        if (sortBy === 'name') {
          return a.name.localeCompare(b.name, 'zh-Hans-CN')
        }
        return 0
      })
}

/** 有问题或未体检的包（批量体检目标集） */
export function selectIssueAndUntestedPacks(
  packs: SitePackListItem[],
  results: Record<string, AuditResult>,
  history: Record<string, HistoricalSummary>,
) {
    return packs.filter((pack) => {
      const snap = ownGet(results, pack.slug) || ownGet(history, pack.slug)
      if (!snap || !snap.auditedAt) return true
      return (snap.brokenCount ?? 0) > 0 || (snap.suspiciousCount ?? 0) > 0 || (snap.reachability ?? 1) < 0.85
    })
}

/** 勾选中的包实体列表 */
export function selectCheckedPacks(packs: SitePackListItem[], selectedPacks: Set<string>) {
  return packs.filter((p) => selectedPacks.has(p.slug))
}
