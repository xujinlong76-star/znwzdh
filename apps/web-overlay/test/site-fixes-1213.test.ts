import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getFacetOptionLabel } from '@navhub/core'

const HERE = dirname(fileURLToPath(import.meta.url))

function readAppFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => existsSync(p))
  if (!hit) throw new Error(`找不到源文件: ${rel}`)
  return readFileSync(hit, 'utf8')
}

describe('线上全站巡检缺陷修复与性能回归（2026-12-13）', () => {
  it('分面 scene 词表包含 watch-drama 中文汉化标签「追短剧」', () => {
    expect(getFacetOptionLabel('scene', 'watch-drama')).toBe('追短剧')
  })

  it('/preferences 不再嵌套 <main>，外层 UserCenterShell 提供唯一 #main-content 地标', () => {
    const shell = readAppFile('src/components/user-center/user-center-shell.tsx')
    expect(shell).toContain('<main id="main-content"')
    const pref = readAppFile('src/app/preferences/page.tsx')
    expect(pref).not.toContain('as="main"')
  })

  it('/weather 加载中状态展示「正在获取实时天气…」而非「尚未取到数据」', () => {
    const src = readAppFile('src/app/weather/weather-page.tsx')
    expect(src).toContain("state.kind === 'loading'")
    expect(src).toContain('正在获取实时天气…')
  })

  it('SearchPaletteLazy 加载占位呈现搜索图标与可读提示，不再出现空白圆角盒', () => {
    const src = readAppFile('src/components/search-palette-lazy.tsx')
    expect(src).toContain('正在准备搜索框…')
    expect(src).toContain('<Search')
  })

  it('SiteCard 全站卡片链接默认关闭 prefetch，且 grid 悬浮操作区带毛玻璃底托防叠字', () => {
    const src = readAppFile('src/components/site-card.tsx')
    expect(src).toContain('bg-card/90 backdrop-blur-xs')
    const linkMatches = src.match(/href=\{safeHref\(href\)\}[^>]*prefetch=\{false\}/g) ?? []
    expect(linkMatches.length).toBeGreaterThanOrEqual(3)
  })

  it('/marketplace SSR 已有 initialRankings 时首载不重打三榜接口，/marketplace/categories 走 use cache', () => {
    const board = readAppFile('src/components/plugin-market-board.tsx')
    expect(board).toContain('const needRankings = reloadToken > 0 || initialRankings === null')
    const cats = readAppFile('src/app/marketplace/categories/page.tsx')
    expect(cats).toContain("'use cache'")
    expect(cats).toContain('prefetch={false}')
  })
})
