import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * /similar 平替页目录快照完整性守卫（fixall 2026-12-21 04:47，#844）。
 *
 * loadCatalogSnapshot 并发读分类 + 6 页站点，hubGet 失败一律返回 null。
 * 修复前：任一页/分类失败仍把部分（甚至空）快照写入 60s 缓存并覆盖上一份
 * 完整快照——缺页站点从平替计算中消失，目标站落在缺页时零命中下发
 * noindex 并被页面缓存放大。修复后：完整才入缓存；不完整保留旧完整快照；
 * 冷启动不完整不入缓存、下个请求重试。
 */

const { hubGet } = vi.hoisted(() => ({ hubGet: vi.fn() }))
vi.mock('@/lib/server/hub', () => ({ hubGet }))
vi.mock('@/lib/ssrf-guard', () => ({ safeFetch: vi.fn() }))

type Mode = 'complete' | 'page-fail' | 'categories-fail'
let mode: Mode = 'complete'
let now = 0

const site = (id: string) => ({ id, status: 'active', url: `https://${id}.example`, title: id })

function mockHub() {
  hubGet.mockImplementation(async (path: string) => {
    if (path === '/api/categories') {
      return mode === 'categories-fail' ? null : [{ id: 'cat-1', title: '分类一' }]
    }
    const offset = Number(new URL(path, 'https://example.test').searchParams.get('offset'))
    if (mode === 'page-fail' && offset === 1000) return null
    // 每页放一个可辨认站点，其余页为空数组（真实短页/越界页同形态）
    return offset === 0 ? [site('alpha')] : offset === 1000 ? [site('beta')] : []
  })
}

async function loadFresh() {
  vi.resetModules()
  const mod = await import('../src/lib/server/similar-fallback')
  return mod.loadCatalogSnapshot
}

beforeEach(() => {
  hubGet.mockReset()
  mode = 'complete'
  now = 1_000_000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  mockHub()
})
afterEach(() => vi.restoreAllMocks())

describe('similar 目录快照：部分失败不入缓存、不覆盖完整旧快照', () => {
  it('刷新时一页失败：仍返回上一份完整站点集，且下个请求重试刷新', async () => {
    const load = await loadFresh()
    const first = await load()
    expect(first.sites.map((s) => s.id)).toEqual(['alpha', 'beta'])

    now += 61_000 // 过 TTL
    mode = 'page-fail'
    const degraded = await load()
    expect(degraded.sites.map((s) => s.id)).toEqual(['alpha', 'beta'])

    // 旧快照 loadedAt 未被刷新：中枢恢复后下个请求立即拿到完整新快照
    mode = 'complete'
    const callsBefore = hubGet.mock.calls.length
    const recovered = await load()
    expect(hubGet.mock.calls.length).toBeGreaterThan(callsBefore)
    expect(recovered.sites.map((s) => s.id)).toEqual(['alpha', 'beta'])
  })

  it('冷启动部分失败：只返回部分结果不入缓存，下个请求重新取数', async () => {
    const load = await loadFresh()
    mode = 'page-fail'
    const partial = await load()
    expect(partial.sites.map((s) => s.id)).toEqual(['alpha'])

    mode = 'complete'
    const callsBefore = hubGet.mock.calls.length
    const complete = await load() // 未过 TTL 也必须重试，而非命中残缺缓存
    expect(hubGet.mock.calls.length).toBeGreaterThan(callsBefore)
    expect(complete.sites.map((s) => s.id)).toEqual(['alpha', 'beta'])
  })

  it('刷新时分类失败：保留旧快照的分类与站点', async () => {
    const load = await loadFresh()
    const first = await load()
    expect(first.categories.map((c) => c.id)).toEqual(['cat-1'])

    now += 61_000
    mode = 'categories-fail'
    const degraded = await load()
    expect(degraded.categories.map((c) => c.id)).toEqual(['cat-1'])
    expect(degraded.sites.map((s) => s.id)).toEqual(['alpha', 'beta'])
  })
})
