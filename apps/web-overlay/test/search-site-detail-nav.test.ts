/**
 * 搜索面板站点条目目的地守卫（2026-12-12 手机端复测）。
 *
 * 实测：搜索下拉点站点条目（AI Dungeon）直接跳外站，不进站内详情；
 * 分类列表则是标题进 /site/<id> 详情、整卡直达外站。修复口径：
 * 面板点站点行进站内详情（openSiteDetail），直达外站保留为行内
 * 显式「直达」按钮（openSite + stopPropagation），键盘回车点真实行
 * 元素与鼠标同路（#623 的回车目标判定不改）。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'

afterAll(() => {
  vi.resetModules()
})

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock('next/link', async () => {
  const React = await import('react')
  return {
    default: ({ href, children }: { href?: string; children?: React.ReactNode }) =>
      React.createElement('a', { href: typeof href === 'string' ? href : '#' }, children),
  }
})

vi.mock('next/dynamic', () => ({
  default: () => function Stub() { return null },
}))

import { siteDetailPath } from '@/lib/seo/site-url'

describe('siteDetailPath', () => {
  it('slug 优先进 /site/<slug>，无 slug 退 id，特殊字符编码', () => {
    expect(siteDetailPath({ id: 'abc-123', slug: 'ai-dungeon' })).toBe('/site/ai-dungeon')
    expect(siteDetailPath({ id: 'abc-123' })).toBe('/site/abc-123')
    expect(siteDetailPath({ id: 'a/b c' })).toBe('/site/a%2Fb%20c')
  })
})

const HERE = dirname(fileURLToPath(import.meta.url))

describe('搜索面板站点行接线', () => {
  const presentation = readFileSync(
    join(HERE, '..', 'src/components/search/search-palette-presentation.tsx'),
    'utf8',
  )
  const controller = readFileSync(
    join(HERE, '..', 'src/hooks/use-search-palette-controller.ts'),
    'utf8',
  )

  it('站点行 onClick 进详情，不再整行直跳外站', () => {
    expect(presentation).toContain('onClick={() => openSiteDetail(hit, displayIndex + 1)}')
    expect(presentation).not.toContain('onClick={() => openSite(hit, displayIndex + 1)}')
  })

  it('行内保留显式直达按钮：stopPropagation 后 openSite', () => {
    expect(presentation).toContain('直达「${site.title}」官网')
    expect(presentation).toContain('openSite(hit, displayIndex + 1)')
  })

  it('openSiteDetail 路由到 siteDetailPath 并收起面板', () => {
    expect(controller).toContain('router.push(siteDetailPath(site))')
    expect(controller).toContain('openSiteDetail,')
  })
})
