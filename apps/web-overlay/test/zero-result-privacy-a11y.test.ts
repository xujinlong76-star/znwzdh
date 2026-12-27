/**
 * 零结果多引擎转接残余守卫（2026-12-24，124 收口规格 §3）。
 *
 * 旧错（真实，先红）：主体八引擎已合并（PR #1372），但两入口均无
 * 「搜索词将发送给第三方引擎」隐私近场提示、引擎链接无 aria-label
 * 说明新窗口打开、Spotlight 两处引擎按钮 py-1/py-0.5 远低于 44px
 * 触控高。360/神马未纳入（待产品定），断言 4 锁死现行八引擎集合，
 * 纳入决策后同步改断言并注明原因（R7 不删断言）。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const searchResults = readFileSync(
  join(__dirname, '../src/app/search/search-results.tsx'),
  'utf8',
)
const spotlight = readFileSync(
  join(__dirname, '../src/components/search/spotlight-presentation.tsx'),
  'utf8',
)
const engines = readFileSync(join(__dirname, '../src/lib/zero-result-engines.ts'), 'utf8')

const PRIVACY = '点击后将在新窗口打开第三方搜索引擎，你的搜索词会发送给该引擎。'

describe('零结果多引擎隐私与无障碍残余', () => {
  it('隐私近场提示：两入口均常驻小字明示搜索词发送给第三方引擎', () => {
    expect(searchResults).toContain(PRIVACY)
    // Spotlight 有零结果聚合区与有结果底部条两处，均须提示
    expect(spotlight.split(PRIVACY).length - 1).toBeGreaterThanOrEqual(2)
  })

  it('aria-label：两入口每条引擎链接说明在新窗口打开', () => {
    expect(searchResults).toContain('aria-label={`${engine.name}，在新窗口打开`}')
    expect(spotlight.split('aria-label={`${engine.name}，在新窗口打开`}').length - 1).toBe(2)
  })

  it('Spotlight 触控高：两处引擎链接 min-h-11（44px）', () => {
    const blocks = spotlight.split('buildZeroResultEngines(query.trim()).map').slice(1)
    expect(blocks).toHaveLength(2)
    for (const block of blocks) {
      expect(block.slice(0, 600)).toContain('min-h-11')
    }
  })

  it('防回归：不预取引擎域，八引擎集合与 https 单插值模板锁死', () => {
    for (const src of [searchResults, spotlight]) {
      expect(src).not.toMatch(/preconnect|dns-prefetch/)
    }
    const ids = [...engines.matchAll(/\{ id: '([a-z]+)', name:/g)].map((m) => m[1])
    expect(ids).toEqual(['baidu', 'bing', 'google', 'sogou', 'zhihu', 'github', 'devv', 'bilibili'])
    const urls = [...engines.matchAll(/buildUrl: \(e\) => `([^`]+)`/g)].map((m) => m[1])
    expect(urls).toHaveLength(8)
    for (const url of urls) {
      expect(url.startsWith('https://')).toBe(true)
      expect(url.split('${e}').length - 1).toBe(1)
    }
  })
})
