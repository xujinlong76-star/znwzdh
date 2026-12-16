/**
 * 短剧影院图标去字母兜底（William 红线：不要字母替代图标）· 2026-12-17 续派。
 *
 * home-drama-cinema.tsx 两处此前用标题首字当图标：
 *   - 继续追平台块：e.platformTitle.slice(0, 1)（h-8 w-8 玫瑰色块）
 *   - 平台站卡：s.title.slice(0, 1)（h-10 w-10 玫瑰色块）
 * 用户裁定改为中性 lucide 图标（复用本文件已 import 的 Clapperboard=短剧语义），
 * 保留外层容器的尺寸/配色/aria-hidden 口径。
 *
 * 该组件依赖 next/dynamic、watchlist 等运行时，vitest node 环境不便 renderToString，
 * 走语义源码守卫（占结构关系、不钉死样式字面量）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..', '..', 'web-overlay')
const src = readFileSync(join(ROOT, 'src/components/home-drama-cinema.tsx'), 'utf8')

describe('短剧影院：平台/站点图标不用首字替代', () => {
  it('锚点在位（两处玫瑰色图标块 + aria-hidden）', () => {
    expect(src).toContain('bg-rose-500/20')
    expect(src).toContain('aria-hidden')
  })

  it('不再用平台名/站点名首字当图标', () => {
    expect(src).not.toContain('e.platformTitle.slice(0, 1)')
    expect(src).not.toContain('s.title.slice(0, 1)')
  })

  it('两处图标位都渲染中性 Clapperboard 图标', () => {
    const clap = src.match(/<Clapperboard\b/g) || []
    expect(clap.length).toBeGreaterThanOrEqual(2)
    expect(src).toMatch(/<Clapperboard[^>]*aria-hidden/)
  })

  it('保留外层容器尺寸口径（h-8 / h-10 玫瑰块未改）', () => {
    expect(src).toContain('h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/20')
    expect(src).toContain('h-10 w-10 items-center justify-center rounded-xl bg-rose-500/20')
  })
})
