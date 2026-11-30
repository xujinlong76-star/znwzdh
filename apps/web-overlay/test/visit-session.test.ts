import { afterEach, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

function browser(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  vi.stubGlobal('window', { sessionStorage: {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  } })
  vi.stubGlobal('crypto', webcrypto)
  return values
}

it('SSR 不创建会话；浏览器复用 CRDT 会话，基线与成功使用独立有界幂等键', async () => {
  const { firstVisitEvent } = await import('@/lib/visit-session')
  expect(await firstVisitEvent('empty')).toBeNull()
  browser({ navhub_crdt_client_id: 'x'.repeat(64) })
  const baseline = await firstVisitEvent('empty')
  const success = await firstVisitEvent('success', 'search_results')
  expect(baseline?.sessionId).toBe('x'.repeat(64))
  expect(baseline?.eventId).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
  expect(baseline?.eventId).not.toBe(success?.eventId)
  expect(baseline?.clientCreatedAt).toBe(success?.clientCreatedAt)
  expect(await firstVisitEvent('success', 'site_open')).toMatchObject({ eventId: success?.eventId })
  vi.resetModules()
  const reloaded = await import('@/lib/visit-session')
  expect(await reloaded.firstVisitEvent('empty')).toEqual(baseline)
})

it('存储被拒仍可在本页保持同一会话，不能让导航抛错', async () => {
  vi.stubGlobal('window', { get sessionStorage() { throw new Error('blocked') } })
  const { firstVisitEvent } = await import('@/lib/visit-session')
  const baseline = await firstVisitEvent('empty')
  expect(baseline?.sessionId).toMatch(/^[A-Za-z0-9_-]{1,64}$/)
  expect(await firstVisitEvent('empty')).toEqual(baseline)
})
