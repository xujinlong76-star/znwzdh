import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { resolveTrustBadges } from '../src/lib/trust-badge'

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('单34 详情页全链路守卫（子站 / 信任禁假绿 / 失效态 / SEO一致 / 移动双风格融合）', () => {
  it('链路1：site-sub-links 弹窗/抽屉图标含 width/height/decoding，移动端关闭钮 ≥44px，展开钮禁 transition-all', () => {
    const src = overlayFile('src/components/site-sub-links.tsx')
    const popoverIcons = src.match(/<img\b(?:(?!\/>)[\s\S])*?sl-popover-icon(?:(?!\/>)[\s\S])*?\/>/g) ?? []
    expect(popoverIcons.length).toBe(2)
    for (const tag of popoverIcons) {
      expect(tag).toContain('width={40}')
      expect(tag).toContain('height={40}')
      expect(tag).toContain('decoding="async"')
    }
    const closeIdx = src.indexOf('aria-label="关闭说明"')
    expect(closeIdx).toBeGreaterThan(-1)
    const closeBtn = src.slice(Math.max(0, closeIdx - 80), closeIdx + 240)
    expect(closeBtn).toContain('h-11 w-11 sm:h-9 sm:w-9')
    const expandIdx = src.indexOf('展开全部')
    const expandBtn = src.slice(src.lastIndexOf('<button', expandIdx), expandIdx)
    expect(expandBtn).not.toContain('transition-all')
    expect(expandBtn).toContain('transition-[border-color,background-color,box-shadow]')
  })

  it('链路2：trust-badge 严禁无 lastCheckedAt / unchecked / stale 误发任何正向存活徽标', () => {
    expect(resolveTrustBadges({ health: { ok: true, trend: 'stable', freshness: 'fresh', lastCheckedAt: null } })).toEqual([])
    expect(resolveTrustBadges({ health: { ok: true, trend: 'stable', freshness: 'fresh', lastCheckedAt: 0 } })).toEqual([])
    expect(resolveTrustBadges({ health: { ok: true, trend: 'stable', freshness: 'unchecked', lastCheckedAt: Date.now() } })).toEqual([])
    expect(resolveTrustBadges({ health: { ok: true, trend: 'stable', freshness: 'stale', lastCheckedAt: Date.now() } })).toEqual([])
    expect(resolveTrustBadges({ health: { ok: true, trend: 'flaky', freshness: 'fresh', lastCheckedAt: Date.now() } })).toEqual([])
    const good = resolveTrustBadges({ health: { ok: true, trend: 'stable', freshness: 'fresh', lastCheckedAt: Date.now() } })
    expect(good).toHaveLength(1)
    expect(good[0]!.kind).toBe('alive')
    expect(good[0]!.label).toBe('稳定可达')
  })

  it('链路2/3：site-decision-kit 缺 lastCheckedAt 不回落「可正常打开」，且 broken 站屏蔽正向存活标', () => {
    const kit = overlayFile('src/components/site-decision-kit.tsx')
    expect(kit).toMatch(/!decision\.health\.lastCheckedAt/)
    expect(kit).not.toContain("decision.health.ok ? '可正常打开'")
    expect(kit).toMatch(/site\.status\s*===\s*'broken'\s*\?\s*null/)
  })

  it('链路3：site-detail-view 在 broken 站上禁止与【已失效】横幅并排渲染绿色 ok 徽标', () => {
    const view = overlayFile('src/components/site-detail-view.tsx')
    expect(view).toMatch(/healthState\s*&&\s*!\(site\.status\s*===\s*'broken'\s*&&\s*healthState\.tone\s*===\s*'ok'\)/)
  })

  it('链路4：page.tsx categoryNameOf 过滤隐藏类目（与 loadSiteContext / WebPage JSON-LD / 面包屑同口径）', () => {
    const page = overlayFile('src/app/site/[id]/page.tsx')
    const fn = page.slice(page.indexOf('function categoryNameOf('), page.indexOf('async function loadSiteMetadataData('))
    expect(fn).toContain('!isHiddenCategory(c)')
  })

  it('链路5：SiteDetailView 挂载 data-page-scope="site-detail" 激活双风格 CSS，且 .sl-popover/.sl-sheet 对齐 editorial/atelier', () => {
    const view = overlayFile('src/components/site-detail-view.tsx')
    expect(view).toContain('data-page-scope="site-detail"')
    const css = overlayFile('src/styles/visual-styles.css')
    expect(css).toMatch(/html\[data-visual-style="editorial"\][^\{]*:is\(\.sl-popover,\s*\.sl-sheet\)/)
    expect(css).toMatch(/html\[data-visual-style="atelier"\][^\{]*:is\(\.sl-popover,\s*\.sl-sheet\)/)
  })
})
