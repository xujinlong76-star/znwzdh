/**
 * 图标兜底去字母（William 红线）· 公开导航预览卡（2026-12-16 续派）。
 *
 * public-nav-preview-card.tsx:100 原先用 site.name.slice(0, 1) 作站点图标
 * （写死示例站：GitHub→G、Figma→F…）。用户裁定改为中性 lucide 图标。
 * 该组件是纯展示、可 renderToString，守卫走真渲染层而非源码 toContain：
 *   1. 渲染 HTML 里站点图标位不再输出各站首字字母；
 *   2. 图标位渲染 aria-hidden 的 lucide <svg>（以 Globe 为例）；
 *   3. 站点名/域名等可见文案与 12 站数量不受影响（无回归）。
 */
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PublicNavPreviewCard } from '../src/components/public-nav-preview-card'

const html = renderToString(createElement(PublicNavPreviewCard))

/** 图标 span：class 含 size-5 且 rounded-md（预览卡每站图标位），截到闭合 </span> */
function iconSpans(source: string): string[] {
  const out: string[] = []
  const re = /<span[^>]*size-5[^>]*>[\s\S]*?<\/span>/g
  let m: RegExpExecArray | null
  while ((m = re.exec(source))) out.push(m[0])
  return out
}

describe('公开导航预览卡：站点图标不用字母替代', () => {
  it('有 12 个站点图标位（锚点在位，防 0 匹配静默绿）', () => {
    expect(iconSpans(html).length).toBeGreaterThanOrEqual(12)
  })

  it('图标位不再输出站点首字字母', () => {
    const spans = iconSpans(html)
    // 真实渲染为 >G</span>（无注释分隔符）；图标 span 的纯文本不得是单个字母
    for (const s of spans) {
      const text = [...s.matchAll(/>([^<]+)</g)].map((m) => m[1]).join('').trim()
      expect(text, s.slice(0, 120)).not.toMatch(/^[A-Za-z]$/)
    }
  })

  it('图标位渲染 aria-hidden 的中性 lucide svg', () => {
    const spans = iconSpans(html)
    expect(spans.filter((s) => s.includes('<svg')).length).toBeGreaterThanOrEqual(12)
    for (const s of spans) expect(s, s.slice(0, 120)).toContain('aria-hidden="true"')
  })

  it('可见文案与站点数不受影响（无回归）', () => {
    expect(html.replace(/<!-- -->/g, '')).toContain('12 个精选站点')
    for (const name of ['GitHub', 'Figma', 'Vercel', 'Notion']) expect(html).toContain(name)
  })
})
