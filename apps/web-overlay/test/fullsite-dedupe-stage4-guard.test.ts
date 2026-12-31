/**
 * 阶段 4 全站剩余死代码与同屏重复入口守卫（2026-12-31，叠分支于 Stage 3 fix/fullsite-dedupe-stage3-1231@0bf23e7d0）。
 *
 * 与核心列车 PR #1828/#1834/#1829/#1710 及并行 PR #1864 业务源码零重叠：
 *   1. S4-1：删除 0 引用遗留组件 src/components/ai/ai-finder-panel.tsx（417 行，阶段 2 删 ai-finder-dialog.tsx 后彻底孤立），
 *      其数组归一化守卫收敛至活体替代组件 src/components/search/search-palette-ai-tab.tsx；
 *   2. S4-2：/hot 插件排行 tab（hot-view.tsx）口碑榜冷启动空态不再同屏并列「去逛插件市场 →」与下方「查看全部插件」双 /marketplace。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay') && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录')
  return hit
}
const root = overlayRoot()
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('阶段 4 · 死代码与 /hot 插件排行同屏重复收敛（零碰撞 #1828/#1834/#1829/#1710/#1864）', () => {
  it('S4-1：遗留 0 引用组件 ai-finder-panel.tsx 已删除，活体替代 search-palette-ai-tab.tsx 仍在位', () => {
    expect(existsSync(join(root, 'src/components/ai/ai-finder-panel.tsx')), '旧死组件 ai-finder-panel.tsx 须删除').toBe(false)
    const aiTab = read('src/components/search/search-palette-ai-tab.tsx')
    expect(aiTab).toContain('steps: Array.isArray(body.steps) ? body.steps : []')
    expect(aiTab).toContain('recommendations: Array.isArray(body.recommendations) ? body.recommendations : []')
    expect(aiTab).toContain('categorySuggestions: Array.isArray(body.categorySuggestions) ? body.categorySuggestions : []')
    expect(aiTab, '漏斗埋点须从旧 ai-finder-panel 迁回活体 search-palette-ai-tab').toContain('trackAiFindQuery(')
    expect(aiTab).toContain("trackAiFindQuery('failed'")
  })

  it('S4-2：/hot 插件排行口碑榜冷启动卡不重复渲染 /marketplace 链接，仅保留下方「查看全部插件」', () => {
    const src = stripComments(read('src/app/hot/hot-view.tsx'))
    const ratingStart = src.indexOf("group.key === 'rating'")
    expect(ratingStart, '须保留口碑榜冷启动说明分支').toBeGreaterThan(-1)
    const ratingBlock = src.slice(ratingStart, ratingStart + 600)
    expect(ratingBlock, '口碑榜冷启动卡保留引导文案').toContain('口碑榜待你开启')
    expect(ratingBlock, '口碑榜冷启动卡不得重复渲染 /marketplace 链接').not.toContain('href="/marketplace"')
    expect(src, '榜单网格下方须保留唯一「查看全部插件」入口').toContain('查看全部插件')
    expect(src, '全局空态仍须保留「去插件市场」入口').toContain('去插件市场')
  })
})
