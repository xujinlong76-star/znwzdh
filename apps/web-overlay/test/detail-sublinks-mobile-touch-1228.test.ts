/**
 * W1274 详情页子站区移动端 44px 触控守卫。
 *
 * 390 实测复现：.sl-pill 36px / .sl-gb 32px <44px；docScroll 380/390 无横向溢出；
 * 展开按钮 348x44 且 scrollIntoView 可达。本守卫锁 44px 下限与展开按钮可达性：
 * 1) .sl-gb（分组折叠按钮）与 .sl-pill（分类导航胶囊）均 min-h-11，无 <44px 覆盖；
 * 2) 子站卡 min-h-11 与展开按钮 min-h-11 w-full + aria-expanded 在位。
 */
import { describe, expect, it } from 'vitest'
import { parse } from 'postcss'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '')
const css = () => noComments(readFileSync(resolve(ROOT, 'src/styles/globals.css'), 'utf-8'))
const component = () => readFileSync(resolve(ROOT, 'src/components/site-sub-links.tsx'), 'utf-8')

function block(src: string, selector: string): string {
  const anchor = src.indexOf(selector)
  expect(anchor, `找不到 ${selector}`).toBeGreaterThan(-1)
  const open = src.indexOf('{', anchor)
  expect(open, `${selector} 后缺少 {`).toBeGreaterThan(anchor)
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}') {
      depth--
      if (depth === 0) return src.slice(open + 1, i)
    }
  }
  throw new Error(`${selector} 块未闭合`)
}

describe('W1274 详情页子站区移动端 44px 触控', () => {
  it('矮横屏 Tab 到子站时，保留 2px 焦点线且外沿不越过可视底边', () => {
    // W1477：844×390、手动切换办公组后筛选 Docs，卡片 y=289 / h=97.75。
    // 按实际 @apply 依次取普通规则与横屏覆盖，不把阴影当作布局尺寸。
    const sheet = parse(css())
    const tokens: string[] = []
    const compact: string[] = []
    sheet.walkRules(rule => {
      if (!rule.selectors.includes('[data-sub-links-wall] > a:focus-visible')) return
      const parent = rule.parent
      if (parent?.type === 'atrule') {
        const limit = parent.params.match(/max-height:\s*(\d+)px/)
        if (parent.name !== 'media' || !/orientation:\s*landscape/.test(parent.params) ||
          !limit || Number(limit[1]) < 390 || Number(limit[1]) >= 768) return
      } else if (parent?.type !== 'root') return
      rule.walkAtRules('apply', apply => {
        const classes = apply.params.split(/\s+/)
        tokens.push(...classes)
        if (parent.type === 'atrule') compact.push(...classes)
      })
    })
    const width = tokens.map(t => t.match(/^ring-(\d+)$/)?.[1]).filter(Boolean).at(-1)
    const gap = tokens.map(t => t.match(/^ring-offset-(\d+)$/)?.[1]).filter(Boolean).at(-1)
    expect(Number(width)).toBeGreaterThanOrEqual(2)
    expect(289 + 97.75 + Number(width) + Number(gap)).toBeLessThanOrEqual(390)
    expect(compact.length).toBeGreaterThan(0)
    expect(compact.every(t => /^ring-offset-\d+$/.test(t))).toBe(true)
  })

  it('.sl-gb 与 .sl-pill 触控下限均 ≥44px（min-h-11，无 <44px 覆盖）', () => {
    const src = css()
    for (const sel of ['.sl-gb', '.sl-pill']) {
      const b = block(src, sel)
      expect(/min-h-11/.test(b), `${sel} 触控回退到 <44px`).toBe(true)
      expect(/min-h-(8|9|10)\b/.test(b), `${sel} 残留 <44px 覆盖`).toBe(false)
    }
  })

  it('子站卡与展开按钮保持 44px + aria-expanded 可达', () => {
    const src = css()
    expect(/min-h-11/.test(block(src, '[data-sub-links-wall] > a')), '子站卡 min-h-11 回退').toBe(true)
    const tsx = component()
    expect(tsx).toContain('aria-expanded={expanded}')
    expect(tsx).toContain('min-h-11 w-full')
  })

  it('移动端 <=639px 同步第 2 组 openGroups，避免 .sl-mc 隐藏卡片时箭头/aria-expanded 误标展开', () => {
    const tsx = component()
    expect(tsx).toMatch(/max-width:\s*639px/)
    expect(tsx).toMatch(/setOpenGroups\([\s\S]*?\.delete\(/)
  })
})
