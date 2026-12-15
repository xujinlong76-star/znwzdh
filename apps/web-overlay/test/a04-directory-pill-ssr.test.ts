import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

/**
 * A-04 守卫（2026-12-11 全站深扫）：首页目录带分类胶囊必须 SSR 直出——
 * ssr:false 让无 JS 爬虫/首帧看不到分类内链（SSR 仅 2 条），且占位
 * 与多行胶囊不等高致 CLS。工具栏组件本身 SSR 安全（链接直出），
 * 动态加载保留但不得 ssr:false。
 */
describe('A-04 目录胶囊 SSR 直出', () => {
  it('DirectoryPillToolbar 不再 ssr:false', () => {
    const src = read('src/components/navigation-content-lazy.tsx')
    const start = src.indexOf('export const DirectoryPillToolbar')
    const block = src.slice(start, src.indexOf(')', src.indexOf('loading:', start)) + 1)
    expect(block).not.toContain('ssr: false')
  })

  it('胶囊渲染真实分类链接（data-dir-pill + /category/ href）', () => {
    const src = read('src/components/directory-pill-toolbar.tsx')
    expect(src).toContain('data-dir-pill')
    expect(src).toContain('/category/')
  })
})
