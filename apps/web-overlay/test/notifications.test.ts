import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { describe, expect, it, vi } from 'vitest'

function markReadHarness(response: Response) {
  const source = readFileSync(new URL('../src/app/me/notifications/page.tsx', import.meta.url), 'utf8')
  const callback = source.slice(source.indexOf('  const markRead = useCallback('), source.indexOf('  const markAll = useCallback('))
  // TS7 无 JS API（transpileModule 已移除）：用 Node 内置类型剥离转译回调片段
  const compiled = stripTypeScriptTypes(callback)
  let items = [{ id: 'n1', readAt: null as number | null }]
  let unread = 1
  const toast = vi.fn()
  const fetcher = vi.fn(async () => response)
  const markRead = new Function('useCallback', 'fetch', 'setItems', 'setUnread', 'toast', compiled + '\nreturn markRead')(
    (fn: unknown) => fn,
    fetcher,
    (update: (prev: typeof items) => typeof items) => { items = update(items) },
    (update: (prev: number) => number) => { unread = update(unread) },
    toast,
  ) as (id: string) => Promise<void>
  return { markRead, fetcher, toast, snapshot: () => ({ items, unread }) }
}

function loadHarness(fetcher: () => Promise<Response>) {
  const source = readFileSync(new URL('../src/app/me/notifications/page.tsx', import.meta.url), 'utf8')
  const callback = source.slice(source.indexOf('  const load = useCallback('), source.indexOf('  useEffect(() => {'))
  const compiled = stripTypeScriptTypes(callback)
  let items = [{ id: 'n1' }]
  let state = 'ready'
  let hasMore = true
  const toast = vi.fn()
  const load = new Function(
    'useCallback', 'fetch', 'PAGE_SIZE', 'setState', 'setItems', 'setUnread', 'setHasMore', 'setNextOffset', 'toast',
    compiled + '\nreturn load',
  )(
    (fn: unknown) => fn,
    fetcher,
    20,
    (v: string) => { state = v },
    (u: typeof items | ((p: typeof items) => typeof items)) => { items = typeof u === 'function' ? u(items) : u },
    () => {},
    (v: boolean) => { hasMore = v },
    () => {},
    toast,
  ) as (offset: number) => Promise<void>
  return { load, toast, snapshot: () => ({ items, state, hasMore }) }
}

describe('通知页 load 续拉失败反馈', () => {
  it('续拉 503 不静默：toast 且保留已加载列表与 hasMore', async () => {
    const page = loadHarness(async () => Response.json({ ok: false }, { status: 503 }))
    await page.load(20)
    expect(page.toast).toHaveBeenCalled()
    expect(page.snapshot().items).toEqual([{ id: 'n1' }])
    expect(page.snapshot().hasMore).toBe(true)
  })

  it('续拉断网不静默：toast 且保留已加载列表', async () => {
    const page = loadHarness(async () => { throw new Error('offline') })
    await page.load(20)
    expect(page.toast).toHaveBeenCalled()
    expect(page.snapshot().items).toEqual([{ id: 'n1' }])
  })

  it('续拉 401 不清空已加载列表并提示登录状态变化', async () => {
    const page = loadHarness(async () => Response.json({ ok: false }, { status: 401 }))
    await page.load(20)
    expect(page.toast).toHaveBeenCalled()
    expect(page.snapshot().items).toEqual([{ id: 'n1' }])
    expect(page.snapshot().state).toBe('ready')
  })

  it('首屏 401 仍落空态不 toast（匿名口径不变）', async () => {
    const page = loadHarness(async () => Response.json({ ok: false }, { status: 401 }))
    await page.load(0)
    expect(page.toast).not.toHaveBeenCalled()
    expect(page.snapshot().items).toEqual([])
    expect(page.snapshot().state).toBe('ready')
  })
})

describe('通知页实际 markRead 回调', () => {
  it.each([
    [503, { ok: false }],
    [401, { ok: false }],
    [200, { ok: false, marked: false }],
  ])('HTTP %s 未确认标读时保留未读并反馈失败', async (status, body) => {
    const page = markReadHarness(Response.json(body, { status }))
    await page.markRead('n1')
    expect(page.snapshot().unread).toBe(1)
    expect(page.snapshot().items[0].readAt).toBeNull()
    expect(page.toast).toHaveBeenCalled()
  })

  it('服务端确认标记后才落到本地并清零', async () => {
    const page = markReadHarness(Response.json({ ok: true, marked: true }))
    await page.markRead('n1')
    expect(page.snapshot().unread).toBe(0)
    expect(page.snapshot().items[0].readAt).toEqual(expect.any(Number))
    expect(page.toast).not.toHaveBeenCalled()
  })

  it('幂等已读（200 marked:false）不误报失败、染灰且不重复扣未读', async () => {
    const page = markReadHarness(Response.json({ ok: true, marked: false }))
    await page.markRead('n1')
    expect(page.snapshot().unread).toBe(1)
    expect(page.snapshot().items[0].readAt).toEqual(expect.any(Number))
    expect(page.toast).not.toHaveBeenCalled()
  })
})
