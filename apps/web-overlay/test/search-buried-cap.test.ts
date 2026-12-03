/**
 * 1722 W9 切片 B：单页误埋 ≤2 站次治理。
 *
 * 384 轮五词合计误埋 35 站次、w5 单组 20 站：loadSearchPage 补取的 broken 池
 * 按字面命中过滤后无上限交 UnavailableSection。本文件钉住三点：
 * 埋区展示截断到 2 站、exact 通道命中优先保留、截断后只计数不展开
 *（unavailableHiddenCount + 「另有 N 个……未列出」文案）。
 * 不动 isLexicalHit、不动 semanticOnlyMinSimilarity 0.55、不动主结果 hits。
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { HubSearchHit, HubSearchResult } from '../src/lib/navhub-api'

const HERE = dirname(fileURLToPath(import.meta.url))

const mocks = vi.hoisted(() => ({
  hubGet: vi.fn(),
}))

vi.mock('../src/lib/server/hub', () => ({
  hubGet: mocks.hubGet,
}))

import { loadSearchPage, SEARCH_UNAVAILABLE_CAP } from '../src/lib/server/search'

function hit(siteId: string, title: string, channels: string[]): HubSearchHit {
  return {
    siteId,
    score: 1,
    contributions: Object.fromEntries(channels.map((c) => [c, { rank: 1, value: 1 }])),
    site: { id: siteId, title } as HubSearchHit['site'],
  } as HubSearchHit
}

function result(hits: HubSearchHit[]): HubSearchResult {
  return { hits } as unknown as HubSearchResult
}

function setup(mainHits: HubSearchHit[], brokenHits: HubSearchHit[]) {
  mocks.hubGet.mockReset()
  mocks.hubGet.mockImplementation(async (path: string) => {
    if (path.includes('/api/plugins/search')) return null
    if (path.includes('status=broken')) return result(brokenHits)
    return result(mainHits)
  })
}

describe('单页误埋 ≤2 站次治理（1722 W9 切片 B）', () => {
  it('埋区截断到 2 站，余数如实计入 unavailableHiddenCount', async () => {
    // 384w5 形态：5 个 fts 字面命中，主结果为空
    setup(
      [],
      [
        hit('a', 'AI 工具 A', ['fts']),
        hit('b', 'AI 工具 B', ['fts']),
        hit('c', 'AI 工具 C', ['fts']),
        hit('d', 'AI 工具 D', ['fts']),
        hit('e', 'AI 工具 E', ['fts']),
      ],
    )
    const data = await loadSearchPage('AI 工具', 1)
    expect(SEARCH_UNAVAILABLE_CAP).toBe(2)
    expect(data.unavailable).toHaveLength(2)
    expect(data.unavailable.map((h) => h.siteId)).toEqual(['a', 'b'])
    expect(data.unavailableHiddenCount).toBe(3)
    // 主结果不动：空主结果仍为空
    expect(data.result?.hits).toHaveLength(0)
  })

  it('exact 通道命中优先保留，再按返回序（RRF 序）补足到 2 站', async () => {
    // 返回序 [fts A, fts B, exact C]：C 必须提到首位，A 补足第 2 位，B 被截断
    setup(
      [],
      [hit('a', 'AI 工具 A', ['fts']), hit('b', 'AI 工具 B', ['fts']), hit('c', 'AI 工具', ['exact'])],
    )
    const data = await loadSearchPage('AI 工具', 1)
    expect(data.unavailable.map((h) => h.siteId)).toEqual(['c', 'a'])
    expect(data.unavailableHiddenCount).toBe(1)
  })

  it('截断后分区标题如实计数「另有 N 个巡检打不开的字面匹配站点未列出」，只计数不展开', () => {
    const view = readFileSync(resolve(HERE, '..', 'src/app/search/search-results.tsx'), 'utf8')
    expect(view).toContain('另有 ${hiddenCount} 个巡检打不开的字面匹配站点未列出')
    expect(view).toContain('<UnavailableSection hits={unavailable} hiddenCount={unavailableHiddenCount}')
    // 不展开：UnavailableSection 块内只渲染 hits（截断后的 2 站），没有「展开其余」入口
    //（「查看全部插件结果」是插件分区的既有入口，不在埋区块内，不算数）
    const section = view.slice(view.indexOf('function UnavailableSection'), view.indexOf('PluginSection'))
    expect(section).not.toMatch(/展开|查看全部|显示更多/)
    const page = readFileSync(resolve(HERE, '..', 'src/app/search/page.tsx'), 'utf8')
    expect(page).toContain('unavailableHiddenCount')
    // 零结果状态行用总数（含被截断的），不谎报只剩 2 个
    expect(view).toContain('unavailable.length + unavailableHiddenCount')
  })

  it('埋区 ≤2 站时 hiddenCount 为 0，不渲染「另有」文案分支', async () => {
    setup([], [hit('a', 'AI 工具 A', ['fts'])])
    const data = await loadSearchPage('AI 工具', 1)
    expect(data.unavailable).toHaveLength(1)
    expect(data.unavailableHiddenCount).toBe(0)
  })
})
