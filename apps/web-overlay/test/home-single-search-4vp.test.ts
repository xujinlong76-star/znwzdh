/**
 * 首页四视口单一搜索窗与劣者死代码清理守卫（PR #1828 对账 fix/home-dual-search-closeout-1231@0d140d7ee）。
 *
 * 锁定以下结构不变量（须先在 github/main@4c5dff766 旧双搜索代码与 8b4055c5b 清理前证伪 RED，清理后双镜像 GREEN）：
 *   1. 首页正文不挂载 TaskIntelBar，且劣者死代码 src/components/task-intel-bar.tsx 与
 *      navigation-content-lazy.tsx 死导出已彻底删除（能力已全部迁入顶栏统一面板 search-palette-task-tab.tsx）；
 *   2. HomeTaskCapsuleHub 经 SSR 真实渲染含 0 个 <form>、0 个 <input>、0 个重复「命令面板」按钮，
 *      同时保留高频任务胶囊 tablist 与精选入口网格；
 *   3. 顶栏唯一搜索窗（navigation-toolbar.tsx）保留原生 SSR GET /search 表单 + data-search-input，
 *      且挂载容器在 1920/1440/768/390 四视口均不被断点隐藏（无 hidden sm/md/lg:block 或 sm/md/lg:hidden 藏框）；
 *   4. 首页不存在双挂载 AiFinderDialog；task-intel 核心能力（ZeroResultActions / WantedActions / 追问收窄）在统一任务页签完整保留。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { HomeTaskCapsuleHub } from '../src/components/home-task-capsule-hub'

const HERE = dirname(fileURLToPath(import.meta.url))
const SELF_APP_ROOT = resolve(HERE, '..')

function overlayRoot(): string {
  const candidates = [SELF_APP_ROOT, resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => {
    const norm = p.replace(/\\/g, '/')
    return (norm.includes('/web-overlay/') || norm.endsWith('/web-overlay')) && existsSync(p)
  })
  if (!hit) throw new Error('无法定位 web-overlay 根目录')
  return hit
}

const root = overlayRoot()
const read = (rel: string) => readFileSync(join(root, rel), 'utf8')

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

describe('首页四视口单一搜索窗与劣者清理守卫', () => {
  it('首页正文已卸载 TaskIntelBar 且死代码文件/懒加载导出已彻底删除', () => {
    const navSrc = stripComments(read('src/components/navigation-content.tsx'))
    expect(navSrc, 'navigation-content.tsx 不得再挂载 <TaskIntelBar').not.toContain('<TaskIntelBar')
    expect(navSrc, '?taskq= 深链须转发给顶栏唯一搜索窗').toContain("get('taskq')")
    expect(navSrc).toContain('navhub:focus-search')

    const lazySrc = stripComments(read('src/components/navigation-content-lazy.tsx'))
    expect(lazySrc, 'navigation-content-lazy.tsx 不得保留死导出 TaskIntelBar').not.toContain('TaskIntelBar')
    expect(lazySrc).not.toContain('task-intel-bar')

    expect(
      existsSync(join(root, 'src/components/task-intel-bar.tsx')),
      'overlay 劣者组件 task-intel-bar.tsx 应已删除，不再作为死代码滞留仓内',
    ).toBe(false)
    expect(
      existsSync(join(SELF_APP_ROOT, 'src/components/task-intel-bar.tsx')),
      '当前测试树（overlay/web 镜像）不得残留 task-intel-bar.tsx',
    ).toBe(false)
  })

  it('HomeTaskCapsuleHub 真实 SSR 含 0 搜索框、0 表单、0 重复命令面板按钮', () => {
    const html = renderToStaticMarkup(createElement(HomeTaskCapsuleHub, { totalCategories: 19 }))
    expect(html).toContain('data-testid="home-task-capsule-hub"')
    expect(html).toContain('role="tablist"')
    expect(html).not.toContain('<form')
    expect(html).not.toContain('<input')
    expect(html).not.toContain('data-testid="home-task-search-form"')
    expect(html).not.toContain('data-testid="hero-spotlight-trigger"')
    expect(html).not.toContain('data-testid="home-task-zero-engines"')
  })

  it('顶栏唯一搜索窗在 1920/1440/768/390 四视口均保持常驻可见且保留原生 GET /search 表单', () => {
    const toolbarSrc = stripComments(read('src/components/navigation-toolbar.tsx'))
    expect(toolbarSrc).toContain('action="/search"')
    expect(toolbarSrc).toContain('role="search"')
    expect(toolbarSrc).toContain('data-search-input')
    expect(toolbarSrc, '移动端不得再把唯一搜索框折叠为放大镜图标按钮').not.toContain('aria-label="打开搜索"')

    const paletteIdx = toolbarSrc.indexOf('<LazySearchPalette')
    expect(paletteIdx, '须挂载唯一 <LazySearchPalette').toBeGreaterThan(-1)
    const wrapperSlice = toolbarSrc.slice(Math.max(0, paletteIdx - 320), paletteIdx)
    expect(wrapperSlice).not.toMatch(/hidden\s+sm:block|hidden\s+md:block|hidden\s+lg:block|sm:hidden|md:hidden|lg:hidden/)
  })

  it('首页无双挂载 AiFinderDialog，且统一任务页签完整承接 TaskIntel 核心能力', () => {
    const capsuleRow = stripComments(read('src/components/home-capsule-row.tsx'))
    expect(capsuleRow).not.toContain('AiFinderDialog')
    const navSrc = stripComments(read('src/components/navigation-content.tsx'))
    expect(navSrc.match(/<AiFinderDialog\b/g) ?? []).toHaveLength(0)

    const taskTab = stripComments(read('src/components/search/search-palette-task-tab.tsx'))
    expect(taskTab).toContain('resolveTaskQuery')
    expect(taskTab).toContain('applyTaskRefinement')
    expect(taskTab).toContain('ZeroResultActions')
    expect(taskTab).toContain('WantedActions')
    expect(taskTab).toContain('rounded-none')
  })
})
