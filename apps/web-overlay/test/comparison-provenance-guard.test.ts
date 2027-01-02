// @vitest-environment jsdom
/**
 * Batch 4 Phase 2 P2-5：第 4 步前端标注守卫测试。
 *
 * 徽标检查实际渲染的文案及同一节点的样式；逐字段接线继续检查去注释源码。
 *  - model_generated 格：徽标“模型生成”+“仅供参考”文案双通道（不只颜色）；
 *  - measured 格：“已核实”徽标，与模型生成格样式与文案都不同；
 *  - unverified 格：显式“未验证”，且不渲染原值；
 *  - 缺标注按模型生成处理，绝不默认 measured；
 *  - search-palette 把 matrix 透传给 TechComparisonCard（渲染块接线）；
 *  - core 镜像已同步：overlay lib/comparison.ts 含三态类型与纯函数。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { countPalette } from '../../../scripts/check-no-raw-palette.mjs'
import { TechComparisonCard } from '@/components/tech-comparison-card'
import type { ComparisonProvenance, TechComparisonSpec } from '@/lib/comparison'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位并读取 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

/** 去掉块注释与行注释：守卫断言的是「代码真的用了」，不是「注释里提到了」 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
}

const card = stripComments(overlaySource('src/components/tech-comparison-card.tsx'))
// 渲染块已随组件抽取迁到 search/InstantIntentCard.tsx（仍在搜索浮层内）
const palette = stripComments(overlaySource('src/components/search/InstantIntentCard.tsx'))
const mirror = overlaySource('src/lib/comparison.ts')

// 摘要全部标为未验证，确保“已核实”或“模型生成”只能来自带 withNote 的结论。
function renderVerdict(verdictProvenance: ComparisonProvenance) {
  const item: TechComparisonSpec = {
    name: 'A', category: '', license: '', primaryPros: [], tradeoffs: [], bestFor: '',
    provenance: { category: 'unverified', license: 'unverified', primaryPros: 'unverified' },
  }
  const html = renderToStaticMarkup(createElement(TechComparisonCard, {
    matrix: {
      id: 'test', title: 'A vs B', itemA: item, itemB: { ...item, name: 'B' },
      dimensions: [], verdict: '比较结论', verdictProvenance,
    },
  }))
  return new DOMParser().parseFromString(html, 'text/html').body
}

// 当前主题的警示色为 pinned。检查语义色组，不固定透明度或类名排列。
function expectBadge(root: HTMLElement, label: string, tone: 'success' | 'pinned') {
  const badges = Array.from(root.querySelectorAll('span')).filter((s) => s.textContent?.trim() === label)
  expect(badges).toHaveLength(1)
  const classes = Array.from(badges[0].classList)
  expect(classes).toEqual(expect.arrayContaining([
    'border', `text-${tone}-foreground`,
    expect.stringMatching(new RegExp(`^border-${tone}(?:/[1-9]\\d*)?$`)),
    expect.stringMatching(new RegExp(`^bg-${tone}(?:/[1-9]\\d*)?$`)),
  ]))
  const opposite = tone === 'success' ? 'pinned' : 'success'
  expect(classes.some((c) => c.includes(`-${opposite}`))).toBe(false)
  return badges[0]
}

describe('三态徽标：模型生成格双通道区分', () => {
  it('model_generated 格有“模型生成”徽标与“仅供参考”文案（徽标样式 + 文案，不只颜色）', () => {
    const root = renderVerdict('model_generated')
    const badge = expectBadge(root, '模型生成', 'pinned')
    expect(badge.nextElementSibling?.textContent?.trim()).toBe('仅供参考')
    expect(root.textContent).not.toContain('已核实')
    // “仅供参考”由 withNote 开关控制，随徽标一起出现，不是散落的静态文案
    expect(card).toContain('withNote')
    expect(card).toContain('<ProvenanceTag provenance={p} withNote />')
  })

  it('measured 格有“已核实”徽标，样式与模型生成格不同', () => {
    const root = renderVerdict('measured')
    expectBadge(root, '已核实', 'success')
    expect(root.textContent).not.toMatch(/模型生成|仅供参考/)
  })

  it('卡片所有分支均不得混入裸调色板类，包括暗色与悬停变体', () => {
    expect(countPalette(card, 'tech-comparison-card.tsx')).toBe(0)
  })

  it('unverified 格显式“未验证”，且不渲染原值', () => {
    expect(card).toContain('未验证')
    expect(card).toContain('border-dashed')
    // 未验证分支直接返回徽标，不走到值渲染
    expect(card).toContain("if (p === 'unverified' || !value.trim() || value === '未验证')")
  })

  it('缺标注按模型生成处理：绝不把来源不明的格子标成“已核实”', () => {
    expect(card).toContain("provenance ?? 'model_generated'")
    expect(card).not.toContain("?? 'measured'")
  })
})

describe('三态标注接线：逐字段 provenance 真进渲染', () => {
  it('维度格按 provenanceA / provenanceB 分别标注', () => {
    expect(card).toContain('provenanceA')
    expect(card).toContain('provenanceB')
    expect(card).toContain('<DimensionValue value={dim.valueA} provenance={dim.provenanceA}')
    expect(card).toContain('<DimensionValue value={dim.valueB} provenance={dim.provenanceB}')
  })

  it('结论与摘要字段也标注：verdict、license、category、primaryPros', () => {
    expect(card).toContain('matrix.verdictProvenance')
    expect(card).toContain('matrix.itemA.provenance?.license')
    expect(card).toContain('matrix.itemB.provenance?.license')
    expect(card).toContain('matrix.itemA.provenance?.category')
    expect(card).toContain('matrix.itemA.provenance?.primaryPros')
    expect(card).toContain('matrix.itemB.provenance?.primaryPros')
  })

  it('search-palette 把矩阵透传给 TechComparisonCard（渲染块接线未断）', () => {
    expect(palette).toContain("import('@/components/tech-comparison-card')")
    expect(palette).toContain('<TechComparisonCard matrix=')
  })
})

describe('core 镜像已同步：前端类型含三态标注', () => {
  it('overlay lib/comparison.ts 含三态类型与纯函数，且保持零 import', () => {
    expect(mirror).toContain('ComparisonProvenance')
    expect(mirror).toContain('verdictProvenance')
    expect(mirror).toContain('assignComparisonProvenance')
    expect(mirror).toContain('buildStructuredMatrix')
    expect(mirror).toContain('buildStructuredComparisonContext')
    // 镜像逐字复用 core：facets.ts 不在前端镜像里，comparison.ts 绝不能 import 它
    expect(mirror).not.toContain('./facets')
    expect(mirror).not.toContain('./types')
  })
})
