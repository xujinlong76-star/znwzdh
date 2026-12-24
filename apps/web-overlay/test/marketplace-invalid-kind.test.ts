/**
 * /marketplace 无效 kind 守卫（12-23 深测）：
 * 旧行为 parseMarketplaceFilters 把未知 kind 静默清成空串，页面回退全量列表，
 * 用户带着 ?kind=not-a-kind 却看到整个市场，且默认视图可索引。
 * 修法：显式「无效类型」空态 + noindex，不取全量、不渲染市场板面。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { isMarketplaceKind, MARKETPLACE_KINDS, parseMarketplaceFilters } from '../src/lib/plugins/marketplace-filters'
import { generateMetadata, MarketplaceBody } from '../src/app/marketplace/page'

const { hubGet, hubGetWithRetry } = vi.hoisted(() => ({ hubGet: vi.fn(), hubGetWithRetry: vi.fn() }))
vi.mock('@/lib/server/hub', () => ({ hubGet, hubGetWithRetry }))
vi.mock('@/lib/seo/metadata', () => ({ pageShareMetadata: async () => ({}) }))

const PAGE = readFileSync(
  fileURLToPath(new URL('../src/app/marketplace/page.tsx', import.meta.url)),
  'utf8',
)

const sp = (value: Record<string, string | string[] | undefined>) => Promise.resolve(value)

beforeEach(() => {
  hubGet.mockReset()
  hubGetWithRetry.mockReset()
})
afterAll(() => vi.resetModules())

describe('isMarketplaceKind：kind 白名单与静默回退解耦', () => {
  it('全部合法 kind 通过，未知/空值拒绝', () => {
    for (const kind of MARKETPLACE_KINDS) expect(isMarketplaceKind(kind)).toBe(true)
    expect(isMarketplaceKind('not-a-kind')).toBe(false)
    expect(isMarketplaceKind('')).toBe(false)
    expect(isMarketplaceKind('THEME')).toBe(false)
  })

  it('parseMarketplaceFilters 仍保持既有纯函数契约（只认白名单）', () => {
    expect(parseMarketplaceFilters('?kind=theme').kind).toBe('theme')
    expect(parseMarketplaceFilters('?kind=not-a-kind').kind).toBe('')
  })
})

describe('/marketplace 无效 kind 不得回退全量', () => {
  it('generateMetadata 对无效 kind 下发 noindex 且绝不取全量目录', async () => {
    const meta = await generateMetadata({ searchParams: sp({ kind: 'not-a-kind' }) })
    expect(meta.robots).toEqual({ index: false, follow: true })
    expect(meta.title).toContain('无效')
    expect(hubGet).not.toHaveBeenCalled()
    expect(hubGetWithRetry).not.toHaveBeenCalled()
  })

  it('合法 kind 仍走既有筛选口径（不误杀）', async () => {
    hubGet.mockResolvedValue({ items: [{ slug: 'p' }], total: 1 })
    const meta = await generateMetadata({ searchParams: sp({ kind: 'theme' }) })
    expect(meta.robots).toEqual({ index: false, follow: true })
    expect(meta.alternates).toEqual({ canonical: '/marketplace?kind=theme' })
    expect(hubGet).not.toHaveBeenCalled()
  })

  it('正文渲染明确空态，不取全量、不挂载市场板面', async () => {
    const html = renderToStaticMarkup(await MarketplaceBody({ searchParams: sp({ kind: 'not-a-kind' }) }))
    expect(html).toContain('data-testid="marketplace-invalid-kind"')
    expect(html).toContain('role="alert"')
    expect(html).toContain('not-a-kind')
    expect(html).toContain('href="/marketplace"')
    expect(html).not.toContain('data-testid="plugin-market-board"')
    expect(hubGet).not.toHaveBeenCalled()
    expect(hubGetWithRetry).not.toHaveBeenCalled()
  })

  it('页面在取数之前显式判无效 kind，给明确空态与返回入口，不渲染市场板面', () => {
    const body = PAGE.slice(PAGE.indexOf('async function MarketplaceBody'))
    const guardAt = body.indexOf('invalidMarketplaceKind')
    const fetchAt = body.indexOf('loadMarketPluginList')
    const boardAt = body.indexOf('<PluginMarketBoard')
    expect(guardAt).toBeGreaterThan(-1)
    expect(fetchAt).toBeGreaterThan(-1)
    expect(boardAt).toBeGreaterThan(-1)
    expect(guardAt).toBeLessThan(fetchAt)
    expect(guardAt).toBeLessThan(boardAt)
    expect(body).toContain('data-testid="marketplace-invalid-kind"')
    expect(body).toContain('role="alert"')
    expect(body).toContain('href="/marketplace"')
  })
})
