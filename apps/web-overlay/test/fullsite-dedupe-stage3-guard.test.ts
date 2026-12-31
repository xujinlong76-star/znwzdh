/**
 * 阶段 3 全站剩余页面重复入口守卫（2026-12-31，叠分支于 Stage 2 fix/fullsite-dedupe-stage2-1231@489e1f6ae）。
 *
 * 与核心列车 PR #1828/#1834/#1829/#1710 及并行 PR #1864 业务源码零重叠：
 *   1. S3-1（/me/vault）：消除同屏 3 个 /favorites 入口与无金库空态 2 个 /custom 入口；
 *   2. S3-2（/marketplace/mine）：空态不再并列顶部「发布新插件」与空态卡「发布第一个插件」双 /marketplace/publish；
 *   3. S3-3（/marketplace/installed）：移除与左上角「返回市场」重复的常驻 Hero「浏览插件市场」按钮（保留「全部更新」与空态 CTA）。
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

describe('阶段 3 · 剩余页面同屏重复入口收敛（零碰撞 #1828/#1834/#1829/#1710/#1864）', () => {
  it('S3-1：/me/vault 全页仅保留 1 个 /favorites 入口，且无金库空态不双挂 /custom', () => {
    const src = stripComments(read('src/app/me/vault/page.tsx'))
    const favLinks = src.match(/href="\/favorites"/g) ?? []
    expect(favLinks, '/me/vault 不得同屏渲染 3 个完全相同的 /favorites 链接').toHaveLength(1)
    expect(src, '迁移与备份区应保留合并后的单一金库导出/导入入口').toContain('金库导出 / 导入')

    const customMatches = src.match(/href="\/custom"/g) ?? []
    expect(customMatches.length, '无金库空态之外的 /custom 链接须受 hasVault 门控').toBe(2)
    expect(src, '迁移与备份区 /custom 按钮须仅在 hasVault 时渲染').toMatch(/hasVault\s*\?\s*\([\s\S]{0,160}?href="\/custom"/)
  })

  it('S3-2：/marketplace/mine 顶部「发布新插件」仅在有插件时渲染，避免空态双 /marketplace/publish', () => {
    const src = stripComments(read('src/app/marketplace/mine/page.tsx'))
    const publishBtnIdx = src.indexOf('发布新插件')
    expect(publishBtnIdx, '须保留有插件时的「发布新插件」按钮').toBeGreaterThan(-1)
    const before = src.slice(Math.max(0, publishBtnIdx - 260), publishBtnIdx)
    expect(before, '顶部「发布新插件」须受 list.items.length > 0 门控').toMatch(/list\.items\.length\s*>\s*0/)
    expect(src, '空态仍须保留「发布第一个插件」').toContain('发布第一个插件')
  })

  it('S3-3：/marketplace/installed 移除重复的 Hero「浏览插件市场」按钮（保留「返回市场」与空态「探索插件市场」）', () => {
    const src = stripComments(read('src/app/marketplace/installed/page.tsx'))
    expect(src, '保留左上角「返回市场」').toContain('返回市场')
    expect(src, '保留空态「探索插件市场」').toContain('探索插件市场')
    expect(src, '保留「全部更新 (」核心功能').toContain('全部更新 (')
    expect(src, '移除与左上角重复的 Hero「浏览插件市场」按钮').not.toContain('浏览插件市场')
  })
})
