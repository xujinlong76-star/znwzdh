// 2026-12-07 壳拆分后：守卫读壳+控制器+呈现层合并文本（断言不变，只跟到新家）。
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

/**
 * /sites 首屏预算守卫：页内筛选的查询记录必须走轻量模块，不能再把
 * 134KB 的 navhub-api.ts 值 import 进 /sites 首屏 chunk。
 *
 * 背景：CI /sites 与 /sites/p/[n] 各超预算 57KB（预算 747KB），根因是
 * lib/local-search-record.ts 从 navhub-api 值 import recordLocalSearchHistory，
 * 首屏因此拖入整个中枢客户端。拆法：函数原样平移到
 * lib/search-history-record.ts（仅依赖 fetch + 轻量开关读取），hook 改
 * import 源；navhub-api.ts 只留薄 re-export 兼容旧调用方。
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const OVERLAY = resolve(HERE, '..', '..', 'web-overlay')

function overlayFile(rel: string): string {
  const p = resolve(OVERLAY, rel)
  if (!existsSync(p)) throw new Error('overlay 缺少文件 ' + rel)
  return readFileSync(p, 'utf8')
}

describe('/sites 包体积：搜索记录走轻量模块', () => {
  it('记录 hook 不再 import navhub-api', () => {
    const s = overlayFile('src/lib/local-search-record.ts')
    expect(s).not.toContain("from '@/lib/navhub-api'")
    expect(s).not.toContain('from "./navhub-api"')
    expect(s).not.toContain("from './navhub-api'")
    expect(s).toContain("from '@/lib/search-history-record'")
  })

  it('轻量模块只依赖 fetch 与轻量开关读取，不回指 navhub-api', () => {
    const s = overlayFile('src/lib/search-history-record.ts')
    // 只锁 import 形式：头注释合理提及 navhub-api.ts 这一拆出源，不算依赖。
    expect(s).not.toContain("from './navhub-api'")
    expect(s).not.toContain("from '@/lib/navhub-api'")
    expect(s).toContain("from './user-settings'")
    expect(s).toContain("from './degrade'")
    const imports = [...s.matchAll(/from '([^']+)'/g)].map((m) => m[1])
    for (const mod of imports) {
      // §4.2：令牌读取走统一持久化层 browser-storage（零依赖轻量模块），
      // 白名单按新行为扩入、意图不变（仍不回指 navhub-api 重型链）
      expect(['./degrade', './user-settings', './browser-storage'], mod).toContain(mod)
    }
  })

  it('记录入口语义一致：POST /api/search-history，带真实命中数与本机开关，失败静默', () => {
    const s = overlayFile('src/lib/search-history-record.ts')
    expect(s).toContain('export async function recordLocalSearchHistory(')
    expect(s).toContain("'/api/search-history'")
    expect(s).toContain('resultCount: Math.max(0, Math.trunc(resultCount))')
    expect(s).toContain('searchHistoryEnabled: readLocalUserSettings().searchHistoryEnabled')
    expect(s).toContain('anonHeaders(identity)')
    expect(s).toContain('if (!q || !identity) return false')
    expect(s).toContain('res?.ok === true && res?.recorded === true')
  })

  it('navhub-api 不再定义该函数，只留薄 re-export', () => {
    const s = overlayFile('src/lib/navhub-api.ts')
    expect(s).not.toContain('export async function recordLocalSearchHistory(')
    expect(s).toContain("export { recordLocalSearchHistory } from './search-history-record'")
  })

  it('目录页筛选框接轻量记录器：索引就绪后才记查询与未截断的匹配数', () => {
    const s = overlayFile('src/components/sites-directory-filterable-grid.tsx')
    const file = ts.createSourceFile('grid.tsx', s, ts.ScriptTarget.Latest, true)
    const imports = file.statements.filter(ts.isImportDeclaration).map((i) => i.getText())
    expect(imports).toContainEqual(expect.stringMatching(
      /^import\s*\{\s*useLocalSearchRecorder\s*,?\s*\}\s*from\s*['"]@\/lib\/local-search-record['"]/,
    ))
    const grid = file.statements.filter(ts.isFunctionDeclaration)
      .find((fn) => fn.name?.text === 'SitesDirectoryFilterableGrid')?.body
    if (!grid) throw new Error('缺少 SitesDirectoryFilterableGrid 渲染体')

    // 只认组件里的真实调用和同一个 FilterBar；注释、重置按钮或截断后的 visibleSites 都不能代打。
    const calls: ts.CallExpression[] = []
    const bars: ts.JsxAttributes[] = []
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node) && node.expression.getText() === 'useLocalSearchRecorder') calls.push(node)
      if (ts.isJsxSelfClosingElement(node) && node.tagName.getText() === 'FilterBar') bars.push(node.attributes)
      node.forEachChild(visit)
    }
    visit(grid)
    expect(bars).toHaveLength(1)
    const props = bars[0].properties.filter(ts.isJsxAttribute).map((p) => p.getText())
    expect(props).toEqual(expect.arrayContaining([
      expect.stringMatching(/^value\s*=\s*\{\s*filterQuery\s*\}$/),
      expect.stringMatching(/^onChange\s*=\s*\{\s*handleFilterChange\s*\}$/),
      expect.stringMatching(/^placeholder\s*=\s*['"]在全部站点中筛选…['"]$/),
      expect.stringMatching(/^aria-label\s*=\s*['"]在全部站点中筛选['"]$/),
    ]))
    expect(grid.getText()).toMatch(/\bindexReady\s*=\s*indexState\.status\s*===\s*['"]ready['"]/)
    expect(calls).toHaveLength(1)
    expect(calls[0].arguments.map((arg) => arg.getText())).toEqual([
      expect.stringMatching(/^indexReady\s*\?\s*filterQuery\s*:\s*(?:''|"")$/),
      expect.stringMatching(/^(?:\(\s*matches\s*\?\?\s*\[\s*\]\s*\)\.length|matches\?\.length\s*\?\?\s*0)$/),
    ])
  })
})

describe('主搜索落历史接线（DS1204-A6）', () => {
  it('/search 结果页挂记录岛（中枢失败时不记）', () => {
    const s = overlayFile('src/app/search/search-results.tsx')
    expect(s).toContain("import { SearchHistoryRecorder } from '@/components/search/search-history-recorder'")
    expect(s).toContain('<SearchHistoryRecorder')
    expect(s).toContain('enabled={result !== null && !failed}')
  })

  it('记录岛走 useLocalSearchRecorder 轻量链，不引 navhub-api', () => {
    const s = overlayFile('src/components/search/search-history-recorder.tsx')
    expect(s).toContain("import { useLocalSearchRecorder } from '@/lib/local-search-record'")
    expect(s).not.toContain("from '@/lib/navhub-api'")
  })

  it('搜索面板选站时记录查询（与 reportClick 同点、安全闸之后）', () => {
    const s = (overlayFile('src/components/search-palette.tsx') + overlayFile('src/hooks/use-search-palette-controller.ts') + overlayFile('src/components/search/search-palette-presentation.tsx'))
    expect(s).toContain("import { recordLocalSearchHistory } from '@/lib/search-history-record'")
    expect(s).toContain('void recordLocalSearchHistory(identity, query, hits.length)')
  })
})
