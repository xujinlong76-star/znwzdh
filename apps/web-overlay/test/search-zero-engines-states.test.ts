/**
 * /search 多引擎出口三态守卫（2026-12-23）。
 *
 * 旧错：八引擎只挂在 hits.length===0 的 EmptyResults 底部。两种等价
 * 「站内没找到」态没有出口——① semanticOnly（整页无关键词命中、只有
 * 语义近邻，乱码/生僻词常见）用户被近邻结果堵住；② failed（检索
 * 服务无响应）只有重试/浏览。两态都应给 buildZeroResultEngines 八引擎。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const src =
  readFileSync(join(__dirname, '../src/app/search/search-results.tsx'), 'utf8') +
  '\n' +
  readFileSync(join(__dirname, '../src/app/search/search-results-extras.tsx'), 'utf8')

describe('/search 多引擎出口三态', () => {
  it('共享 EngineLinks 组件渲染八引擎表（单一来源）', () => {
    expect(src).toContain('function EngineLinks')
    expect(src).toContain('buildZeroResultEngines(q).map')
  })

  it('语义近似态（无关键词命中）给多引擎出口', () => {
    expect(src).toMatch(/semanticOnly && q \? <EngineLinks/)
  })

  it('语义态文案方向与版面一致：EngineLinks 在结果列表上方，近似结果在下方', () => {
    expect(src).toContain('下方为语义近似')
    expect(src).not.toContain('上方为语义近似')
  })

  it('检索失败态给多引擎出口', () => {
    expect(src).toMatch(/failed && q \? <EngineLinks/)
  })

  it('零结果态复用同一组件，不再内联第二份引擎表', () => {
    expect(src.match(/buildZeroResultEngines\(q\)\.map/g)).toHaveLength(1)
    expect(src).toContain('<EngineLinks q={q}')
  })
})
