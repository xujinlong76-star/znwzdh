import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

/**
 * A-05 守卫（2026-12-11 全站深扫）：首页搜索入口在 JS 水合前/无 JS 时
 * 必须是真实 GET 表单（action=/search、input name=q），核心旅程不依赖
 * 命令面板浮层；水合后聚焦仍升级为 SearchPalette。
 */
describe('A-05 首页 SSR 搜索表单', () => {
  it('LazySearchPalette 未挂载态渲染 GET 表单而非纯按钮', () => {
    const src = read('src/components/navigation-toolbar.tsx')
    const start = src.indexOf('function LazySearchPalette')
    const block = src.slice(start, start + 3500)
    expect(block).toContain('action="/search"')
    expect(block).toContain('name="q"')
    expect(block).toContain('method="get"')
  })
})
