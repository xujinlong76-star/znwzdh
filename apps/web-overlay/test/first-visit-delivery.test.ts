import { afterEach, expect, it, vi } from 'vitest'
import { webcrypto } from 'node:crypto'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

function browser(telemetryEnabled = true) {
  const data = new Map([['navhub_user_settings', JSON.stringify({ telemetryEnabled })]])
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
  }
  vi.stubGlobal('window', { localStorage: storage, sessionStorage: storage })
  vi.stubGlobal('crypto', webcrypto)
  return data
}

it('关闭遥测后既不投递也不创建首访会话', async () => {
  const data = browser(false)
  const sent: unknown[] = []
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    sent.push(init.body)
    return new Response('{}')
  })
  const { reportFirstVisitNavigation } = await import('@/lib/navhub-api')
  reportFirstVisitNavigation('success', 'search_results')
  await new Promise(resolve => setTimeout(resolve, 30))
  expect(sent).toEqual([])
  expect(data.has('navhub_crdt_client_id')).toBe(false)
})

it('成功必须等待基线送达，发送同一会话与不同阶段键的合法 JSON', async () => {
  browser()
  const requests: { url: unknown; init: RequestInit; body: Record<string, unknown> }[] = []
  let acknowledge: (response: Response) => void = () => {}
  vi.stubGlobal('fetch', async (url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    requests.push({ url, init, body })
    if (body.outcome === 'empty') return new Promise<Response>(resolve => { acknowledge = resolve })
    return new Response('{}')
  })
  const { reportFirstVisitNavigation } = await import('@/lib/navhub-api')
  reportFirstVisitNavigation('success', 'search_results')
  await vi.waitFor(() => expect(requests).toHaveLength(1))
  expect(requests[0].url).toBe('/api/hub/events')
  expect(requests[0].body).toMatchObject({ kind: 'first_visit_navigation', outcome: 'empty' })
  expect(requests[0].init).toMatchObject({ method: 'POST', keepalive: true })
  acknowledge(new Response('{}'))
  await vi.waitFor(() => expect(requests).toHaveLength(2))
  expect(requests[1].body).toMatchObject({ outcome: 'success', code: 'search_results', sessionId: requests[0].body.sessionId })
  expect(requests[1].body.eventId).not.toBe(requests[0].body.eventId)
})

it.each(['http', 'offline'])('基线 %s 失败不得产生成功孤儿，调用不向导航抛错', async (failure) => {
  browser()
  const bodies: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', async (_url: unknown, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)))
    if (failure === 'offline') throw new Error('offline')
    return new Response('{}', { status: 503 })
  })
  const { reportFirstVisitNavigation } = await import('@/lib/navhub-api')
  expect(() => reportFirstVisitNavigation('success', 'site_open')).not.toThrow()
  await vi.waitFor(() => expect(bodies).toHaveLength(1))
  await new Promise(resolve => setTimeout(resolve, 30))
  expect(bodies.map(body => body.outcome)).toEqual(['empty'])
})
