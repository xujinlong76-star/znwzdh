import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext, type AppContext } from '../src/context.ts'
import { loadConfig } from '../src/config.ts'
import { buildServer } from '../src/server.ts'

let dir: string
let ctx: AppContext
let app: Awaited<ReturnType<typeof buildServer>>
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'navhub-first-visit-'))
  ctx = await createContext(loadConfig({ mode: 'lite', sqlitePath: join(dir, 'test.db'), embedding: { enabled: false } }))
  app = await buildServer(ctx)
  await app.ready()
})
afterAll(async () => {
  await app?.close()
  await ctx?.close()
  if (dir) rmSync(dir, { recursive: true, force: true })
})

const post = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/events', payload })

it('同会话基线和成功可聚合；无 siteId 的重放不重复落库', async () => {
  const baseline = { kind: 'first_visit_navigation', outcome: 'empty', sessionId: 'session-test', eventId: 'fv-session-b' }
  const success = { ...baseline, outcome: 'success', eventId: 'fv-session-s', code: 'search_results' }
  for (const event of [baseline, baseline, success, success]) expect((await post(event)).statusCode).toBe(200)
  const rows = await ctx.repo.raw("SELECT meta, event_day FROM events WHERE kind = 'first_visit_navigation' ORDER BY id")
  expect(rows).toHaveLength(2)
  expect(rows.map(row => JSON.parse(String(row.meta)))).toEqual([
    expect.objectContaining({ sessionId: 'session-test', outcome: 'empty' }),
    expect.objectContaining({ sessionId: 'session-test', outcome: 'success', code: 'search_results' }),
  ])
  expect(rows.every(row => Number.isInteger(Number(row.event_day)))).toBe(true)
})

it('预筛失效时仍由唯一索引阻止无站点/跨站点重复，跨日复用可写', async () => {
  const event = { eventId: 'fv-concurrency', meta: { sessionId: 'race', outcome: 'success' } }
  const rawSpy = vi.spyOn(ctx.repo, 'raw').mockRejectedValue(new Error('prefilter unavailable'))
  const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    expect(await ctx.repo.recordEvent('first_visit_navigation', event)).toBe(true)
    expect(await ctx.repo.recordEvent('first_visit_navigation', { ...event, siteId: 'any-site' })).toBe(false)
    expect(await ctx.repo.recordEvent('first_visit_navigation', { ...event, clientCreatedAt: Date.now() - 86_400_000 })).toBe(true)
  } finally {
    rawSpy.mockRestore()
    errorSpy.mockRestore()
  }
})

it('未知 kind 与非法 sessionId 拒绝，首访事件必须携带会话/阶段/幂等键', async () => {
  for (const payload of [
    { kind: 'unknown' },
    { kind: 'first_visit_navigation', sessionId: 'bad session' },
    { kind: 'first_visit_navigation' },
    { kind: 'first_visit_navigation', sessionId: 'valid', outcome: 'failed', eventId: 'invalid-phase' },
  ]) expect((await post(payload)).statusCode).toBe(400)
})
