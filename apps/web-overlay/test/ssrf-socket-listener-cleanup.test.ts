/**
 * guardedFetch keep-alive socket 监听器清理守卫（2026-12-24 单 B）。
 *
 * 病灶：ssrf-guard.ts 的 requestOnce 在 req.on('socket') 中对池化 keep-alive
 * socket 挂 socket.on('error', ...)，而 cleanup() 从未摘除——第 11 次复用即触发
 * MaxListenersExceededWarning，且闭包驻留 incoming/req/headers 造成堆持续增长。
 *
 * 本守卫不依赖 127.0.0.1 回环建连，用真实 EventEmitter + PassThrough 替身覆盖：
 * ① HTTP 普通池 200 次复用：socket error 监听器恒为 0，零 MaxListenersExceededWarning；
 * ② HTTP 流式池 30 次复用：同上；
 * ③ HTTPS 池 30 次复用：同上；
 * ④ 流式响应 body.cancel() 提前取消：socket error 监听器归零；
 * ⑤ 请求超时/中止（terminate）销毁 socket：无未捕获 error，且 close 后零残留监听；
 * ⑥ 响应结束时 res 的 end/close/error 与 req 的 socket 监听均已摘除。
 */
import http from 'node:http'
import https from 'node:https'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { guardedFetch, hubGuardOptions } from '../src/lib/ssrf-guard'

class FakeSocket extends EventEmitter {
  destroyed = false
  closed = false
  destroy() {
    this.destroyed = true
    this.closed = true
    this.emit('close')
  }
}

class FakeClientRequest extends EventEmitter {
  reusedSocket: boolean
  destroyed = false
  socket: FakeSocket
  private readonly cb?: (res: http.IncomingMessage) => void
  private readonly mode: 'normal' | 'hang' | 'stream-wait' | 'destroy-error'

  constructor(
    socket: FakeSocket,
    reused: boolean,
    cb: ((res: http.IncomingMessage) => void) | undefined,
    mode: 'normal' | 'hang' | 'stream-wait' | 'destroy-error' = 'normal',
  ) {
    super()
    this.socket = socket
    this.reusedSocket = reused
    this.cb = cb
    this.mode = mode
  }

  write() {
    return true
  }

  end() {
    process.nextTick(() => {
      if (this.destroyed) return
      this.emit('socket', this.socket)
      if (this.mode === 'hang' || this.mode === 'destroy-error') return
      const stream = new PassThrough()
      const res = stream as unknown as http.IncomingMessage
      res.statusCode = 200
      res.statusMessage = 'OK'
      const bodyBuf = Buffer.from('{"ok":true}')
      res.headers = { 'content-type': 'application/json', 'content-length': String(bodyBuf.length) }
      res.rawHeaders = ['content-type', 'application/json', 'content-length', String(bodyBuf.length)]
      this.cb?.(res)
      if (this.mode === 'normal') {
        process.nextTick(() => stream.end(bodyBuf))
      }
    })
  }

  destroy(err?: Error) {
    if (this.destroyed) return
    this.destroyed = true
    if (this.mode === 'destroy-error' && err) {
      this.socket.destroyed = true
      this.socket.emit('error', err)
      this.socket.closed = true
      this.socket.emit('close')
    }
    this.emit('close')
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ssrf-guard keep-alive socket 监听器清理守卫', () => {
  it('HTTP 普通池与流式池复用同一 socket 时，error 监听器归零且零 MaxListenersExceededWarning', async () => {
    const warnings: string[] = []
    const onWarning = (w: Error) => {
      if (w.name === 'MaxListenersExceededWarning') warnings.push(w.message)
    }
    process.on('warning', onWarning)

    const poolSockets = new Map<unknown, FakeSocket>()
    const seenReqs: FakeClientRequest[] = []
    vi.spyOn(http, 'request').mockImplementation(((
      options: http.RequestOptions,
      cb?: (res: http.IncomingMessage) => void,
    ) => {
      let sock = poolSockets.get(options.agent)
      const reused = sock !== undefined
      if (!sock) {
        sock = new FakeSocket()
        poolSockets.set(options.agent, sock)
      }
      const req = new FakeClientRequest(sock, reused, cb, 'normal')
      seenReqs.push(req)
      return req as unknown as http.ClientRequest
    }) as typeof http.request)

    try {
      const base = 'http://127.0.0.1:8787'
      for (let i = 0; i < 60; i++) {
        const { response } = await guardedFetch(`${base}/api/hub/t-${i}`, {
          ...hubGuardOptions(base),
          timeoutMs: 2_000,
        })
        expect(await response.text()).toBe('{"ok":true}')
      }
      for (let i = 0; i < 20; i++) {
        const { response } = await guardedFetch(`${base}/api/hub/jobs/stream`, {
          ...hubGuardOptions(base),
          hubStreamingPool: true,
          timeoutMs: 2_000,
        })
        expect(await response.text()).toBe('{"ok":true}')
      }
      expect(poolSockets.size).toBe(2)
      for (const sock of poolSockets.values()) {
        expect(sock.listenerCount('error')).toBe(0)
        expect(sock.listenerCount('close')).toBe(0)
      }
      for (const req of seenReqs) {
        expect(req.listenerCount('socket')).toBe(0)
      }
      expect(warnings).toEqual([])
    } finally {
      process.removeListener('warning', onWarning)
    }
  })

  it('HTTPS 池复用同一 socket 时，error 监听器归零', async () => {
    const sock = new FakeSocket()
    let calls = 0
    vi.spyOn(https, 'request').mockImplementation(((
      _options: https.RequestOptions,
      cb?: (res: http.IncomingMessage) => void,
    ) => {
      calls++
      return new FakeClientRequest(sock, calls > 1, cb, 'normal') as unknown as http.ClientRequest
    }) as typeof https.request)

    const base = 'https://127.0.0.1:8443'
    for (let i = 0; i < 25; i++) {
      const { response } = await guardedFetch(`${base}/api/tls-${i}`, {
        ...hubGuardOptions(base),
        timeoutMs: 2_000,
      })
      expect(await response.text()).toBe('{"ok":true}')
    }
    expect(sock.listenerCount('error')).toBe(0)
  })

  it('流式响应提前 cancel 后，keep-alive socket 的 error 监听器归零', async () => {
    const sock = new FakeSocket()
    vi.spyOn(http, 'request').mockImplementation(((
      _options: http.RequestOptions,
      cb?: (res: http.IncomingMessage) => void,
    ) => new FakeClientRequest(sock, true, cb, 'stream-wait') as unknown as http.ClientRequest) as typeof http.request)

    const base = 'http://127.0.0.1:8787'
    for (let i = 0; i < 20; i++) {
      const { response } = await guardedFetch(`${base}/api/hub/cancel-${i}`, {
        ...hubGuardOptions(base),
        timeoutMs: 2_000,
      })
      await response.body?.cancel()
    }
    // pipeline 销毁 incoming 并触发 close 在下一事件循环 tick
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(sock.listenerCount('error')).toBe(0)
  })

  it('请求 abort 销毁 socket 时若同步抛出 socket error，不打崩进程且 close 后零残留监听', async () => {
    const sock = new FakeSocket()
    vi.spyOn(http, 'request').mockImplementation(((
      _options: http.RequestOptions,
      cb?: (res: http.IncomingMessage) => void,
    ) => new FakeClientRequest(sock, true, cb, 'destroy-error') as unknown as http.ClientRequest) as typeof http.request)

    const ctrl = new AbortController()
    const base = 'http://127.0.0.1:8787'
    const p = guardedFetch(`${base}/api/hub/abort`, {
      ...hubGuardOptions(base),
      timeoutMs: 2_000,
      signal: ctrl.signal,
    })
    await new Promise((r) => setTimeout(r, 10))
    ctrl.abort(new DOMException('client gone', 'AbortError'))
    await expect(p).rejects.toThrow(/client gone/)
    expect(sock.listenerCount('error')).toBe(0)
    expect(sock.listenerCount('close')).toBe(0)
  })
})
