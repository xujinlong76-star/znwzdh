/**
 * 健康面板拆分守卫（Wave 3 §6.3）：巨型面板拆分后每文件 <600 行量级、
 * 数据层带 AbortController 取消、派生计算行为等价。
 *
 * 派生函数的期望值按拆分前 useMemo 口径手算（同输入同输出），
 * 若口径变更须同步改此处并说明原因。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  computeCounts,
  computeGlobalMetrics,
  filterPacks,
  selectIssueAndUntestedPacks,
} from '@/components/plugins/plugin-url-health/panel-derivations'
import type {
  AuditResult,
  HistoricalSummary,
  SitePackListItem,
} from '@/components/plugins/plugin-url-health/types'

const SPLIT_FILES = [
  'src/components/plugins/plugin-url-health-panel.tsx',
  'src/components/plugins/plugin-url-health/types.ts',
  'src/components/plugins/plugin-url-health/pack-row-parts.tsx',
  'src/components/plugins/plugin-url-health/pack-deep-panel.tsx',
  'src/components/plugins/plugin-url-health/pack-tab-lists.tsx',
  'src/components/plugins/plugin-url-health/pack-ai-heal.tsx',
  'src/components/plugins/plugin-url-health/pack-row-item.tsx',
  'src/components/plugins/plugin-url-health/panel-derivations.ts',
  'src/components/plugins/plugin-url-health/use-url-health-data.ts',
  'src/components/plugins/plugin-url-health/use-url-health-actions.ts',
  'src/components/plugins/plugin-url-health/use-url-health-batch.ts',
  'src/components/plugins/plugin-url-health/panel-toolbar.tsx',
]

function readOverlay(rel: string): string {
  return readFileSync(join(process.cwd(), 'apps/web-overlay', rel), 'utf8')
}

describe('健康面板拆分守卫', () => {
  it('拆分后每文件 <600 行（原 3,122 行巨型组件已拆解）', () => {
    for (const f of SPLIT_FILES) {
      const lines = readOverlay(f).split('\n').length
      expect(lines, f).toBeLessThan(600)
    }
  })

  it('数据层 loadData 带 AbortController：新一轮取消上一轮、卸载取消', () => {
    const data = readOverlay('src/components/plugins/plugin-url-health/use-url-health-data.ts')
    expect(data).toContain('new AbortController()')
    expect(data).toContain('loadCtrlRef.current?.abort()')
    expect(data).toContain('actionCtrlRef.current?.abort()')
    // hubGet 的 signal 是位置参数（getJson(path, signal)），两条加载请求都必须传 ctrl.signal 真取消
    expect((data.match(/ctrl\.signal/g) ?? []).length).toBeGreaterThanOrEqual(2)
    expect(data).toContain("'/plugins?kind=site-pack&limit=200', ctrl.signal")
    expect(data).toContain("'/plugins/url-health/summary', ctrl.signal")
  })

  it('操作层与批量层请求全部带 actionSignal，批量循环判 aborted 停', () => {
    const actions = readOverlay('src/components/plugins/plugin-url-health/use-url-health-actions.ts')
    const batch = readOverlay('src/components/plugins/plugin-url-health/use-url-health-batch.ts')
    // 每个动作入口捕获一次 signal（8 个动作），每条 hub 请求都把 signal 传进去真取消
    expect((actions.match(/const signal = actionSignal\(\)/g) ?? []).length).toBe(8)
    const actionCalls = (actions.match(/hub(?:Send|Get)</g) ?? []).length
    const actionSignals = (actions.match(/, signal\)|^\s+signal,$/gm) ?? []).length
    expect(actionSignals).toBe(actionCalls)
    expect((actions.match(/if \(signal\.aborted\) return/g) ?? []).length).toBe(8)
    expect((batch.match(/const signal = actionSignal\(\)/g) ?? []).length).toBe(2)
    const batchCalls = (batch.match(/hub(?:Send|Get)</g) ?? []).length
    const batchSignals = (batch.match(/, signal\)/g) ?? []).length
    expect(batchSignals).toBe(batchCalls)
    expect(batch).toContain('signal.aborted')
    expect(batch).toContain('cancelBatchRef.current || signal.aborted')
  })
})

const pack = (slug: string, name: string, sites = 10): SitePackListItem =>
  ({ slug, name, siteCount: sites }) as unknown as SitePackListItem

const audit = (over: Partial<AuditResult>): AuditResult =>
  ({
    slug: 'x',
    auditedAt: 1_700_000_000_000,
    sampled: 10,
    okCount: 10,
    blockedCount: 0,
    suspiciousCount: 0,
    brokenCount: 0,
    reachability: 1,
    broken: [],
    suspicious: [],
    blocked: [],
    ...over,
  }) as unknown as AuditResult

describe('派生计算行为等价（拆分前 useMemo 口径）', () => {
  const packs = [pack('a', 'Alpha'), pack('b', 'Beta'), pack('c', 'Gamma')]
  const results: Record<string, AuditResult> = {
    a: audit({ okCount: 8, brokenCount: 2, reachability: 0.8 }),
    b: audit({ okCount: 10, reachability: 1 }),
  }
  const history: Record<string, HistoricalSummary> = {}

  it('computeGlobalMetrics 汇总已体检包与抽样计数', () => {
    const m = computeGlobalMetrics(packs, results, history)
    expect(m.auditedPacks).toBe(2)
    expect(m.totalSampled).toBe(20)
    expect(m.totalOk).toBe(18)
    expect(m.totalBroken).toBe(2)
  })

  it('computeCounts 按问题/健康/未体检分档', () => {
    const c = computeCounts(packs, results, history)
    expect(c.issues).toBe(1)
    expect(c.healthy).toBe(1)
    expect(c.untested).toBe(1)
  })

  it('filterPacks 支持问题筛选与名称搜索', () => {
    expect(filterPacks(packs, results, history, 'issues', '', 'default').map((p) => p.slug)).toEqual(['a'])
    expect(filterPacks(packs, results, history, 'all', 'beta', 'name').map((p) => p.slug)).toEqual(['b'])
    expect(filterPacks(packs, results, history, 'untested', '', 'name').map((p) => p.slug)).toEqual(['c'])
  })

  it('selectIssueAndUntestedPacks 取有问题与未体检包', () => {
    expect(selectIssueAndUntestedPacks(packs, results, history).map((p) => p.slug).sort()).toEqual(['a', 'c'])
  })
})
