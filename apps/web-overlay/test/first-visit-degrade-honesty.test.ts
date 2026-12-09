/**
 * SPEC-首访信任-2026-11-27（v2）· AC-3.1a 降级条渲染与「空态不得当唯一解释」守卫。
 *
 * 为什么不是一个普通组件单测：本仓 vitest `environment: "node"`、无 jsdom
 * （SPEC §6.5①）。但 `HubDegradedNotice` 是无 hooks 的纯展示组件，可以直接用
 * `react-dom/server` 渲染成静态 HTML，在 node 环境里断言 role/aria/文案——
 * 这是真渲染，不是字符串猜。
 *
 * 空态互斥（降级 + 空分类 → 只保留降级条）只能在 NavigationContent 内部成立，
 * 而它是一整个客户端页（hooks / 上下文 / 上千行），node 环境渲染不了。按本仓
 * 既有「源码守卫」口径（见 empty-vs-failure-honesty.test.ts）钉住那条分叉：
 * 空态块的进入条件必须同时含 `!degradedCatalog`，且降级块必须排在空态之前。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { HubDegradedNotice } from '../src/components/hub-degraded-notice'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, '/')
    return s.includes('/web-overlay/') || s.endsWith('/web-overlay')
  }
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录（候选：' + candidates.join(' | ') + '）')
  return hit
}

const ROOT = overlayRoot()
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8')

/** 剥注释但保留换行：注释里写「空态文案」是说明，不算实现 */
function stripComments(source: string): string {
  const noBlock = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  return noBlock
    .split(/\r?\n/)
    .map((line) => (line.trim().startsWith('//') ? ' '.repeat(line.length) : line))
    .join('\n')
}

const DEGRADE_MESSAGE = '导航数据暂时取不到，下面是兜底内容。'

describe('AC-3.1a · HubDegradedNotice 真渲染：role=status + 可重试 + 不谎报「没有数据」', () => {
  const html = renderToStaticMarkup(
    createElement(HubDegradedNotice, {
      notice: { message: DEGRADE_MESSAGE, retryable: true },
      onRetry: () => {},
      subject: '首页导航',
    }),
  )

  it('渲染 role="status" 且 aria-live="polite"（§4 状态规范）', () => {
    expect(html).toContain('role="status"')
    expect(html).toContain('aria-live="polite"')
  })

  it('文案说「暂时取不到 + 下面是兜底内容」，不出现「不存在 / 暂无 / 空」这类结论', () => {
    expect(html).toContain(DEGRADE_MESSAGE)
    expect(html).toContain('首页导航：')
    for (const lie of ['暂无', '不存在', '已被清理', '没有数据']) {
      expect(html, `降级条不得出现「${lie}」结论`).not.toContain(lie)
    }
  })

  it('给出「重试」按钮（retryable=true 时必须可操作）', () => {
    expect(html).toContain('重试')
    expect(html).toContain('<button')
  })

  it('contrast：retryable=false 时不渲染重试按钮（不给无效出口）', () => {
    const noRetry = renderToStaticMarkup(
      createElement(HubDegradedNotice, {
        notice: { message: DEGRADE_MESSAGE, retryable: false },
        onRetry: () => {},
        subject: '首页导航',
      }),
    )
    expect(noRetry).not.toContain('重试')
  })
})

describe('AC-3.1a · NavigationContent：降级 + 空分类时只保留降级条', () => {
  const FILE = 'src/components/navigation-content.tsx'
  const src = stripComments(read(FILE))

  it('degradedCatalog 是可选 prop，缺省 false（缺省 = 不渲染）', () => {
    // #487（a508c5dd）：NavigationContentProps 类型抽到 navigation-content-support.tsx，
    // 类型声明改读 support 文件；缺省值与降级块仍在 navigation-content.tsx 里钉。
    const propsSrc = stripComments(read('src/components/navigation-content-support.tsx'))
    expect(propsSrc).toContain('degradedCatalog?: boolean')
    expect(src).toMatch(/degradedCatalog\s*=\s*false/)
  })

  it('降级块复用 HubDegradedNotice，retryable=true，缺省重试 = 整页 reload', () => {
    const at = src.indexOf('{degradedCatalog && (')
    expect(at, '找不到降级块 `{degradedCatalog && (`').toBeGreaterThan(-1)
    const block = src.slice(at, at + 700)
    expect(block).toContain('<HubDegradedNotice')
    expect(block).toContain('retryable: true')
    expect(block).toContain('onRetry={onRetryCatalog ?? (() => window.location.reload())}')
    expect(block).toContain('subject="首页导航"')
  })

  it('空态块的进入条件含 `!degradedCatalog`（降级 + 空分类时不得出现空态文案）', () => {
    expect(src).toContain('{!degradedCatalog && sortedCategories.length === 0 && (')
    // 反向守卫：不许存在一个「只看 sortedCategories.length === 0」的裸空态块
    const bareEmpty = src.replace(/!degradedCatalog\s*&&\s*sortedCategories\.length === 0/g, '')
    expect(bareEmpty).not.toMatch(/sortedCategories\.length === 0\s*&&\s*\(/)
  })

  it('降级块排在空态块之前（先解释降级，再谈有没有分类）', () => {
    const degradeAt = src.indexOf('{degradedCatalog && (')
    const emptyAt = src.indexOf('{!degradedCatalog && sortedCategories.length === 0 && (')
    expect(degradeAt).toBeGreaterThan(-1)
    expect(emptyAt).toBeGreaterThan(-1)
    expect(degradeAt).toBeLessThan(emptyAt)
  })

  it('降级块位于 Bento 网格之外（不是 data-bento 作用域内）', () => {
    const degradeAt = src.indexOf('{degradedCatalog && (')
    // 降级块之后才进入 data-bento-canvas 所在的网格树
    const bentoAt = src.indexOf('data-bento-canvas', degradeAt)
    if (bentoAt > -1) expect(degradeAt).toBeLessThan(bentoAt)
  })
})

describe('AC-3.1a · 数据来源：服务端 degraded 必须一路传到 degradedCatalog', () => {
  const page = stripComments(read('src/app/page.tsx'))

  // R7 改写（2026-11-30 短剧分支）：getData() 在 load 与返回之间插入了
  // repairCatalogWithDoc（分片缺根时整包补回，见 navigation-catalog-read.ts）。
  // repair 只换 data、原样透传 degraded（degraded 时直接 return load，补回时
  // {...load} 展开），所以返回的是 repaired.degraded 而非 navigationLoad.degraded；
  // 旧断言钉的是变量名而非数据流，分支改动后失效。意图不变：degraded 仍一路传到
  // degradedCatalog；透传本身由 navigation-catalog-read.test.ts 的
  // repairCatalogWithDoc 专测覆盖。
  it('getData() 经 repairCatalogWithDoc 后返回对象携带 degraded（透传自 loadNavigationCatalog().degraded）', () => {
    expect(page).toContain('repairCatalogWithDoc(navigationLoad)')
    expect(page).toContain('degraded: repaired.degraded')
  })

  it('首页解构出 degraded 并传给 NavigationContent', () => {
    expect(page).toMatch(/\{\s*navigationData,\s*siteData,\s*degraded\s*\}/)
    expect(page).toContain('degradedCatalog={degraded}')
  })
})
