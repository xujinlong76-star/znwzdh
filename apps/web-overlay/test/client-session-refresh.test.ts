import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLIENT_SESSION_CHANGED,
  notifyClientSessionChanged,
  probeClientSession,
} from '../src/lib/client-session'

describe('登录后的客户端会话刷新', () => {
  afterEach(() => {
    notifyClientSessionChanged()
    vi.unstubAllGlobals()
  })

  it('不复用登录前的探测，也不让旧探测完成时清掉新会话请求', async () => {
    let finishAnonymous!: (response: Response) => void
    let finishAuthenticated!: (response: Response) => void
    const fetcher = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finishAnonymous = resolve }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finishAuthenticated = resolve }))
    vi.stubGlobal('fetch', fetcher)
    const windowEvents = new EventTarget()
    const listener = vi.fn()
    windowEvents.addEventListener(CLIENT_SESSION_CHANGED, listener)
    vi.stubGlobal('window', windowEvents)

    const before = probeClientSession()
    expect(probeClientSession()).toBe(before)
    notifyClientSessionChanged()
    expect(listener).toHaveBeenCalledTimes(1)
    const after = probeClientSession()
    expect(after).not.toBe(before)

    finishAnonymous(Response.json(null))
    expect(await before).toEqual({ kind: 'ok', session: {} })
    expect(probeClientSession()).toBe(after)
    finishAuthenticated(Response.json({ user: { id: 'local-test-user' } }))
    expect(await after).toEqual({ kind: 'ok', session: { user: { id: 'local-test-user' } } })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
})
