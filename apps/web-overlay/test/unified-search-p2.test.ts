/**
 * 阶段 2 守卫：SearchPalette + SpotlightModal + TaskIntel + AiFinderDialog 彻底合一。
 *
 * 验证（SPEC-首页单一搜索窗与重复功能合并-2026-12-28 §2 & §4 阶段 2）：
 *   1. `navhub.similar.history.v1` 键名与读写函数全仓仅在 `lib/search/similar-history.ts` 定义；
 *   2. 统一事件总线 `lib/search/unified-search-events.ts` 兼容转发 `open-spotlight`（保 K5 猫暂隐）；
 *   3. 首页 `navigation-content.tsx` 卸载 `AiFinderDialog`（挂载数 === 0），改走 `openUnifiedSearch`；
 *   4. `SearchPalette` 集成 `任务` 模式（`search-palette-task-tab.tsx` 复用 `resolveTaskQuery`/`applyTaskRefinement`），
 *      挂载态 `<Input>` 带 `name="q"`，且输入栏右侧不并排叠放 `Ctrl+K` 与 `Ctrl+Shift+K` 两组提示；
 *   5. `SpotlightModal` + `GlobalSpotlightGateway` 支持 `'all' | 'task' | 'ai' | 'similar' | 'command'` 统一模式，
 *      并直接复用 `SearchPaletteTaskTab` / `SearchPaletteAiTab` / `SearchPaletteSimilarTab`；
 *   6. AI 命名清晰：明确区分「AI 找站」与「AI Copilot (Ctrl+J)」。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => {
    const s = p.replace(/\\/g, '/')
    return (s.includes('/web-overlay/') || s.endsWith('/web-overlay')) && existsSync(p)
  })
  if (!hit) throw new Error('无法定位 overlay 根目录')
  return hit
}

const ROOT = overlayRoot()
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

function walkSrc(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walkSrc(full, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(full)
  }
  return out
}

describe('阶段 2：单一内核、单点收口与零重复', () => {
  it('navhub.similar.history.v1 仅在 lib/search/similar-history.ts 定义，现存 2 个消费方统一复用（遗留 AiFinderDialog 已删）', () => {
    const helperPath = join(ROOT, 'src/lib/search/similar-history.ts')
    expect(existsSync(helperPath)).toBe(true)

    const hits: string[] = []
    for (const abs of walkSrc(join(ROOT, 'src'))) {
      const text = readFileSync(abs, 'utf8')
      if (text.includes("'navhub.similar.history.v1'") || text.includes('"navhub.similar.history.v1"')) {
        hits.push(abs.slice(ROOT.length + 1).replace(/\\/g, '/'))
      }
    }
    expect(hits).toEqual(['src/lib/search/similar-history.ts'])

    for (const rel of [
      'src/components/search/search-palette-similar-tab.tsx',
      'src/components/similar-hub-client.tsx',
    ]) {
      expect(read(rel), `${rel} 应复用 similar-history`).toContain('@/lib/search/similar-history')
    }
    expect(existsSync(join(ROOT, 'src/components/home-windows/ai-finder-dialog.tsx'))).toBe(false)
  })

  it('统一事件总线存在并同时支持 open-unified-search 与兼容 open-spotlight', () => {
    const path = join(ROOT, 'src/lib/search/unified-search-events.ts')
    expect(existsSync(path)).toBe(true)
    const src = read('src/lib/search/unified-search-events.ts')
    expect(src).toContain("'open-unified-search'")
    expect(src).toContain("'open-spotlight'")
    expect(src).toContain('export function openUnifiedSearch')
  })

  it('navigation-content.tsx 彻底卸载 AiFinderDialog（0 挂载），改由 openUnifiedSearch 唤起统一弹窗', () => {
    const nav = read('src/components/navigation-content.tsx')
    expect(nav).not.toContain('<AiFinderDialog')
    expect(nav).toContain('openUnifiedSearch')
  })

  it('SearchPalette 集成任务模式、挂载态保留 name="q" 且消除输入栏双快捷键撞车', () => {
    expect(existsSync(join(ROOT, 'src/components/search/search-palette-task-tab.tsx'))).toBe(true)
    const taskTab = read('src/components/search/search-palette-task-tab.tsx')
    expect(taskTab).toContain('resolveTaskQuery')
    expect(taskTab).toContain('applyTaskRefinement')
    expect(taskTab).toContain('ZeroResultActions')
    expect(taskTab).toContain('WantedActions')

    const pres = read('src/components/search/search-palette-presentation.tsx')
    expect(pres).toContain('SearchPaletteTaskTab')
    expect(pres).toContain("selectDiscoveryTab('task')")

    const inputStart = pres.indexOf('export function SearchPaletteInputBar')
    const inputEnd = pres.indexOf('export function SearchPaletteDiscoveryPanel')
    const inputBlock = pres.slice(inputStart, inputEnd)
    expect(inputBlock).toContain('name="q"')
    expect(inputBlock).not.toContain('topSearchHotkeyHint(modKey)')
    expect(inputBlock).toContain('spotlightHotkeyHint(')
  })

  it('GlobalSpotlightGateway + SpotlightModal 统一承载 all/task/ai/similar/command 五模式并复用三页签', () => {
    const gw = read('src/components/search/global-spotlight-gateway.tsx')
    expect(gw).toContain('OPEN_UNIFIED_SEARCH_EVENT')
    expect(gw).toContain('OPEN_SPOTLIGHT_EVENT')
    expect(gw).toContain('initialMode')

    const ctrl = read('src/hooks/use-spotlight-controller.ts')
    expect(ctrl).toContain('unifiedMode')
    expect(ctrl).toContain('setUnifiedMode')

    const modal = read('src/components/search/spotlight-modal.tsx')
    expect(modal).toContain('SearchPaletteTaskTab')
    expect(modal).toContain('SearchPaletteAiTab')
    expect(modal).toContain('SearchPaletteSimilarTab')
  })

  it('SpotlightHeader 清晰区分「AI 找站」与「AI Copilot (Ctrl+J)」', () => {
    const pres = read('src/components/search/spotlight-presentation.tsx')
    expect(pres).toContain('AI 找站')
    expect(pres).toContain('AI Copilot (Ctrl+J)')
  })
})
