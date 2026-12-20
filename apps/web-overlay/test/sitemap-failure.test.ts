import { describe, expect, it } from 'vitest'
import { failedSitemapSources, siteBatchOutcome } from '../src/lib/seo/sitemap-failure'

const ok = {
  sites: [1],
  tags: [],
  categories: [1],
  collections: [],
  scenes: { scenes: [] },
  plugins: [],
}

describe('failedSitemapSources', () => {
  it('全部取到（含合法空数组/空对象）不判失败', () => {
    expect(failedSitemapSources(ok)).toEqual([])
  })

  it('任一路单独失败即点名，不等全线失败', () => {
    expect(failedSitemapSources({ ...ok, sites: null })).toEqual(['sites'])
    expect(failedSitemapSources({ ...ok, tags: null })).toEqual(['tags'])
    expect(failedSitemapSources({ ...ok, plugins: null })).toEqual(['plugins'])
    expect(failedSitemapSources({ ...ok, scenes: undefined })).toEqual(['scenes'])
  })

  it('多路失败全部点名', () => {
    expect(failedSitemapSources({ ...ok, sites: null, categories: null })).toEqual([
      'sites',
      'categories',
    ])
  })
})

describe('siteBatchOutcome', () => {
  const full = [1, 2, 3]

  it('满页批次继续取下一批', () => {
    expect(siteBatchOutcome([full, full], 3)).toEqual({
      rows: [1, 2, 3, 1, 2, 3],
      done: false,
      failed: false,
    })
  })

  it('短页结束并丢弃其后结果（含其后的失败页）', () => {
    expect(siteBatchOutcome([full, [4], null], 3)).toEqual({
      rows: [1, 2, 3, 4],
      done: true,
      failed: false,
    })
  })

  it('空页是正常结束', () => {
    expect(siteBatchOutcome([full, []], 3)).toEqual({
      rows: [1, 2, 3],
      done: true,
      failed: false,
    })
  })

  it('短页之前出现失败页判整路失败，不静默截断', () => {
    expect(siteBatchOutcome([full, null, full], 3)).toEqual({
      rows: [],
      done: false,
      failed: true,
    })
    expect(siteBatchOutcome([null], 3).failed).toBe(true)
  })

  it('非数组/超页大小的响应形状无效判整路失败', () => {
    expect(siteBatchOutcome([{} as never], 3).failed).toBe(true)
    expect(siteBatchOutcome([[1, 2, 3, 4]], 3).failed).toBe(true)
  })
})
