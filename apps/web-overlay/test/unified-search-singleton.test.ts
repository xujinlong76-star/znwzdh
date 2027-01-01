/**
 * 阶段 1 守卫：首页单一搜索窗与重复功能去重（SPEC-首页单一搜索窗与重复功能合并-2026-12-28）。
 *
 * 锁定方案 B 核心不变量：
 *   1. 首页正文不挂载第二个搜索框（TaskIntelBar 不再挂入首页；HomeTaskCapsuleHub 不含 form/input/重复外搜条/重复命令面板钮）；
 *   2. 顶栏唯一搜索窗保持 SSR 原生 GET /search 表单 + data-search-input，移动端直接可见紧凑单行条（不再折叠为图标钮）；
 *   3. HomeCapsuleRow 不再重复挂载第二份 AiFinderDialog（统一走 navigation-content.tsx 单一实例，直到阶段 2 并入统一面板）；
 *   4. SearchPalette 空态不再叠放双份语法块，且同一面板内「React vs Vue」仅出现 1 次。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { HomeTaskCapsuleHub } from '@/components/home-task-capsule-hub'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件: ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('首页单一搜索窗（阶段 1 · 方案 B）', () => {
  it('首页正文不再挂载 TaskIntelBar，且把 ?taskq= 深链转发给顶栏唯一搜索窗', () => {
    const navSrc = overlayFile('src/components/navigation-content.tsx')
    expect(navSrc).not.toContain('<TaskIntelBar')
    expect(navSrc).toContain("get('taskq')")
    expect(navSrc).toContain('navhub:focus-search')
  })

  it('HomeTaskCapsuleHub 移除重复搜索框、外搜按钮条与命令面板钮，保留胶囊与精选入口', () => {
    const src = overlayFile('src/components/home-task-capsule-hub.tsx')
    expect(src).not.toContain('<form')
    expect(src).not.toContain('<input')
    expect(src).not.toContain('home-task-search-form')
    expect(src).not.toContain('hero-spotlight-trigger')
    expect(src).not.toContain('home-task-zero-engines')

    const html = renderToString(createElement(HomeTaskCapsuleHub, { totalCategories: 19 }))
    expect(html).toContain('data-testid="home-task-capsule-hub"')
    expect(html).toContain('role="tablist"')
    expect(html).toContain('查快递')
    expect(html).toContain('看剧')
    expect(html).toContain('找免费AI')
    expect(html).not.toContain('<form')
    expect(html).not.toContain('<input')
  })

  it('顶栏唯一搜索窗保留原生 GET /search + data-search-input，移动端直接可见且去掉重复 AI/相似 徽标', () => {
    const toolbarSrc = overlayFile('src/components/navigation-toolbar.tsx')
    expect(toolbarSrc).toContain('action="/search"')
    expect(toolbarSrc).toContain('method="get"')
    expect(toolbarSrc).toContain('name="q"')
    expect(toolbarSrc).toContain('data-search-input')
    expect(toolbarSrc).not.toContain('aria-label="打开搜索"')
    // 确认顶栏搜索包装块本身不再使用 hidden sm:block 隐藏
    const wrapperIdx = toolbarSrc.indexOf('<LazySearchPalette')
    expect(wrapperIdx).toBeGreaterThan(-1)
    expect(toolbarSrc.slice(Math.max(0, wrapperIdx - 220), wrapperIdx)).not.toContain('hidden sm:block')
    // 占位表单不再挂重复 AI / 相似 双徽标
    const lazyStart = toolbarSrc.indexOf('function LazySearchPalette')
    const lazyEnd = toolbarSrc.indexOf('const loadSiteDisplayModeSwitcher')
    expect(lazyStart).toBeGreaterThan(-1)
    expect(lazyEnd).toBeGreaterThan(lazyStart)
    const lazyBlock = toolbarSrc.slice(lazyStart, lazyEnd)
    expect(lazyBlock).not.toContain('<span>AI</span>')
    expect(lazyBlock).not.toContain('<span>相似</span>')
    // 移动端品牌短名不得被收窄至 max-w-[76px]（否则「58q8导航」会被截成「58q8…」，见 mobile-fix-1212）
    expect(toolbarSrc).not.toContain('max-w-[76px]')
  })

  it('BriefIsland 不含独立搜索框或重复搜索唤起入口', () => {
    const briefSrc = overlayFile('src/components/brief-island.tsx')
    expect(briefSrc).not.toContain('<input')
    expect(briefSrc).not.toContain('<form')
    expect(briefSrc).not.toContain('type="search"')
    expect(briefSrc).not.toContain('role="search"')
    expect(briefSrc).not.toContain('openUnifiedSearch')
    expect(briefSrc).not.toContain('open-spotlight')
  })

  it('HomeCapsuleRow 与首页正文均不再挂载 AiFinderDialog（统一收口至 openUnifiedSearch）', () => {
    const capsuleRowSrc = overlayFile('src/components/home-capsule-row.tsx')
    expect(capsuleRowSrc).not.toContain('AiFinderDialog')
    const navSrc = overlayFile('src/components/navigation-content.tsx')
    expect(navSrc.match(/<AiFinderDialog\b/g) ?? []).toHaveLength(0)
    expect(navSrc).toContain('openUnifiedSearch')
  })

  it('SearchPalette 空态只保留 1 份语法提示块（保留结果面板常驻行）且 React vs Vue 仅出现 1 次', () => {
    const pres = overlayFile('src/components/search/search-palette-presentation.tsx')
    const emptyStart = pres.indexOf('export function SearchPaletteEmptyPanel')
    const resultsStart = pres.indexOf('export function SearchPaletteResultsPanel')
    expect(emptyStart).toBeGreaterThan(-1)
    expect(resultsStart).toBeGreaterThan(emptyStart)
    const emptyBlock = pres.slice(emptyStart, resultsStart)

    expect(emptyBlock).toContain('<PaletteSyntaxHint')
    expect(emptyBlock.match(/<PaletteSyntaxHint\b/g) ?? []).toHaveLength(1)
    expect(emptyBlock).toContain('onInsertPrefix={insertSyntaxPrefix}')
    expect(emptyBlock).not.toContain('insertSyntaxPrefix(\'#\'')
    expect(emptyBlock).not.toContain('insertSyntaxPrefix(\'@\'')
    expect(emptyBlock.match(/label:\s*'React vs Vue'/g) ?? []).toHaveLength(1)
  })
})
