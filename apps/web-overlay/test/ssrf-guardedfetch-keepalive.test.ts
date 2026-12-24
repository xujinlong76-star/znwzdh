/**
 * guardedFetch 中枢路 keep-alive 连接池守卫（治慢小步 4，2026-12-24）。
 *
 * 背景：guardedFetch 此前 agent:false，每请求新建 TCP、无池；BFF 代理
 * （/api/hub、/api/me、/api/search 等）全走它，连接 churn 压在 2 核上。
 * 修复口径：仅 hubGuardOptions 钉死的中枢 host 走模块单例 keep-alive 池
 * （http/https 各一份，maxSockets 32）；外部 SSRF 路径保持 agent:false，
 * safeFetch 恒不入池。
 *
 * 安全边界（本文件逐条钉住）：
 * ① 中枢路连续两次请求只建一条连接（复用）；外部路两次两条（不复用）。
 * ② 入池须 hubGuardOptions 显式标记 + allowedHosts 精确命中本跳 host；
 *    通配 allowedHosts（外部路写法）即使带标记也不入池。
 * ③ safeFetch 即使 spread hubGuardOptions 也不入池（恒 agent:false）。
 * ④ 池中 stale socket 被上游掐断时：幂等方法自动换新连接重试；
 *    非幂等方法（POST）绝不重发——请求可能已被上游处理，重发即重复副作用。
 * ⑤ https 中枢走 https.Agent 单例池（SNI/证书校验口径不变）。
 * ⑥ 多条 stale（api 重启后）：幂等方法循环重试逐条销毁，上限 32（返修 ISSUE-1）。
 * ⑦ SSE 流式路独立池：32 条长流占满流式池不饿死普通中枢请求（返修 ISSUE-2）。
 */
import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSelfSignedCert } from './self-signed-cert.ts'
import { guardedFetch, hubGuardOptions, safeFetch } from '../src/lib/ssrf-guard'

async function listen(server: http.Server | https.Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return (server.address() as AddressInfo).port
}

async function closeServer(server: http.Server | https.Server): Promise<void> {
  if (!server.listening) return
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('guardedFetch 中枢路 keep-alive 连接池', () => {
  it('中枢路连续两次请求复用同一连接（连接数=1），外部路两次两条连接', async () => {
    let connections = 0
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-length': '2' })
      res.end('ok')
    })
    server.on('connection', () => { connections++ })
    const port = await listen(server)
    try {
      const base = `http://127.0.0.1:${port}`
      for (let i = 0; i < 2; i++) {
        const { response } = await guardedFetch(`${base}/hub/${i}`, {
          ...hubGuardOptions(base),
          timeoutMs: 2_000,
        })
        expect(response.status).toBe(200)
        expect(await response.text()).toBe('ok')
      }
      expect(connections).toBe(1)

      // 外部路（无 hub 标记）：agent:false 不变，每请求新连接
      for (let i = 0; i < 2; i++) {
        const { response } = await guardedFetch(`${base}/ext/${i}`, {
          allowPrivateNetworks: true,
          timeoutMs: 2_000,
        })
        expect(await response.text()).toBe('ok')
      }
      expect(connections).toBe(3)
    } finally {
      await closeServer(server)
    }
  })

  it('通配 allowedHosts 即使带中枢标记也不入池', async () => {
    let connections = 0
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-length': '2' })
      res.end('ok')
    })
    server.on('connection', () => { connections++ })
    const port = await listen(server)
    try {
      const base = `http://127.0.0.1:${port}`
      for (let i = 0; i < 2; i++) {
        const { response } = await guardedFetch(`${base}/wild/${i}`, {
          ...hubGuardOptions(base),
          allowedHosts: ['*.0.0.1'],
          timeoutMs: 2_000,
        })
        expect(await response.text()).toBe('ok')
      }
      expect(connections).toBe(2)
    } finally {
      await closeServer(server)
    }
  })

  it('safeFetch 即使 spread hubGuardOptions 也不入池', async () => {
    let connections = 0
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-length': '2' })
      res.end('ok')
    })
    server.on('connection', () => { connections++ })
    const port = await listen(server)
    try {
      const base = `http://127.0.0.1:${port}`
      for (let i = 0; i < 2; i++) {
        const result = await safeFetch(`${base}/safe/${i}`, {
          ...hubGuardOptions(base),
          timeoutMs: 2_000,
        })
        expect(result.status).toBe(200)
      }
      expect(connections).toBe(2)
    } finally {
      await closeServer(server)
    }
  })

  it('中枢路 http 请求走 keepAlive/maxSockets=32 的 Agent 单例', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-length': '2' })
      res.end('ok')
    })
    const port = await listen(server)
    const originalRequest = http.request
    const seenAgents: unknown[] = []
    vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions, callback?: (res: http.IncomingMessage) => void) => {
      seenAgents.push(options.agent)
      return originalRequest(options, callback)
    }) as typeof http.request)
    try {
      const base = `http://127.0.0.1:${port}`
      for (let i = 0; i < 2; i++) {
        const { response } = await guardedFetch(`${base}/agent/${i}`, {
          ...hubGuardOptions(base),
          timeoutMs: 2_000,
        })
        expect(await response.text()).toBe('ok')
      }
      expect(seenAgents).toHaveLength(2)
      expect(seenAgents[0]).toBeInstanceOf(http.Agent)
      expect(seenAgents[1]).toBe(seenAgents[0])
      const agentOptions = (seenAgents[0] as unknown as {
        options: { keepAlive?: boolean; maxSockets?: number }
      }).options
      expect(agentOptions.keepAlive).toBe(true)
      expect(agentOptions.maxSockets).toBe(32)
    } finally {
      await closeServer(server)
    }
  })

  it('https 中枢走 https.Agent 池且复用连接', async () => {
    const { key, cert } = createSelfSignedCert({ dnsNames: [], ipAddresses: ['127.0.0.1'] })
    let connections = 0
    const server = https.createServer({ key, cert }, (_req, res) => {
      res.writeHead(200, { 'content-length': '2' })
      res.end('ok')
    })
    server.on('secureConnection', () => { connections++ })
    const port = await listen(server)
    const originalRequest = https.request
    const seenAgents: unknown[] = []
    // 仅测试注入受信 CA（与 ssrf-connection-pinning 同口径），生产不放宽证书校验
    vi.spyOn(https, 'request').mockImplementation(((options: https.RequestOptions, callback?: (res: http.IncomingMessage) => void) => {
      seenAgents.push(options.agent)
      return originalRequest({ ...options, ca: cert }, callback)
    }) as typeof https.request)
    try {
      const base = `https://127.0.0.1:${port}`
      for (let i = 0; i < 2; i++) {
        const { response } = await guardedFetch(`${base}/tls/${i}`, {
          ...hubGuardOptions(base),
          timeoutMs: 2_000,
        })
        expect(await response.text()).toBe('ok')
      }
      expect(seenAgents[0]).toBeInstanceOf(https.Agent)
      expect(seenAgents[1]).toBe(seenAgents[0])
      expect(connections).toBe(1)
    } finally {
      await closeServer(server)
    }
  })

  it('池中 stale socket 被掐断：GET 换新连接重试成功，POST 绝不重发', async () => {
    let connections = 0
    let requests = 0
    let destroyNext = false
    const server = http.createServer((req, res) => {
      requests++
      req.resume()
      req.on('end', () => {
        if (destroyNext) {
          destroyNext = false
          req.socket.destroy()
          return
        }
        res.writeHead(200, { 'content-length': '2' })
        res.end('ok')
      })
    })
    server.on('connection', () => { connections++ })
    const port = await listen(server)
    try {
      const base = `http://127.0.0.1:${port}`
      const hub = { ...hubGuardOptions(base), timeoutMs: 2_000 }

      // GET：首发入池，第二发在复用 socket 上被掐 → 自动换新连接重试
      const first = await guardedFetch(`${base}/stale-get`, hub)
      expect(await first.response.text()).toBe('ok')
      destroyNext = true
      const second = await guardedFetch(`${base}/stale-get`, hub)
      expect(second.response.status).toBe(200)
      expect(await second.response.text()).toBe('ok')
      expect(requests).toBe(3) // 首发 + 被掐 + 重试
      expect(connections).toBe(2)

      // POST：复用 socket 被掐后直接抛错，服务端只收到被掐那一次、不重发
      const postFirst = await guardedFetch(`${base}/stale-post`, hub, { method: 'POST', body: 'x=1' })
      expect(await postFirst.response.text()).toBe('ok')
      const requestsBefore = requests
      destroyNext = true
      await expect(
        guardedFetch(`${base}/stale-post`, hub, { method: 'POST', body: 'x=1' }),
      ).rejects.toThrow()
      expect(requests).toBe(requestsBefore + 1)
    } finally {
      await closeServer(server)
    }
  })

  it('池中 2 条 stale socket：幂等 GET 循环重试逐条销毁后成功（返修 ISSUE-1）', async () => {
    let connections = 0
    let requests = 0
    let destroyNext = 0
    let warmArrived = 0
    const warmWaiters: Array<() => void> = []
    const server = http.createServer((req, res) => {
      requests++
      req.resume()
      req.on('end', () => {
        if (destroyNext > 0) {
          destroyNext--
          req.socket.destroy()
          return
        }
        if (req.url?.startsWith('/warm')) {
          // 两发并发都到齐才回，逼池中留 2 条空闲连接
          warmArrived++
          if (warmArrived === 2) {
            for (const wake of warmWaiters.splice(0)) wake()
          } else {
            warmWaiters.push(() => {
              res.writeHead(200, { 'content-length': '2' })
              res.end('ok')
            })
            return
          }
        }
        res.writeHead(200, { 'content-length': '2' })
        res.end('ok')
      })
    })
    server.on('connection', () => { connections++ })
    const port = await listen(server)
    try {
      const base = `http://127.0.0.1:${port}`
      const hub = { ...hubGuardOptions(base), timeoutMs: 2_000 }
      const warm = await Promise.all([
        guardedFetch(`${base}/warm/1`, hub),
        guardedFetch(`${base}/warm/2`, hub),
      ])
      for (const { response } of warm) expect(await response.text()).toBe('ok')
      expect(connections).toBe(2)

      // api 重启后池中 2 条全 stale：只重试一次仍抽到第二条而失败（旧口径）；
      // 循环重试每轮销毁一条 stale，第三次走新连接成功
      destroyNext = 2
      const { response } = await guardedFetch(`${base}/after-restart`, hub)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('ok')
      expect(requests).toBe(5) // 预热 2 + 被掐 2 + 成功 1
      expect(connections).toBe(3)
    } finally {
      await closeServer(server)
    }
  })

  it('32 条流式长连接占满流式池时普通中枢请求不被排队饿死（返修 ISSUE-2）', async () => {
    let connections = 0
    const held: http.ServerResponse[] = []
    const server = http.createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        if (req.url?.startsWith('/stream')) {
          res.writeHead(200, { 'content-type': 'text/event-stream' })
          res.write('data: hi\n\n')
          held.push(res)
          return
        }
        res.writeHead(200, { 'content-length': '2' })
        res.end('ok')
      })
    })
    server.on('connection', () => { connections++ })
    const port = await listen(server)
    const streams: Response[] = []
    try {
      const base = `http://127.0.0.1:${port}`
      const hub = { ...hubGuardOptions(base), timeoutMs: 5_000 }
      // 32 条 SSE 长流（流式标记 + headerTimeoutOnly，与 hub 路由 SSE 同形态）
      const opened = await Promise.all(
        Array.from({ length: 32 }, (_, i) =>
          guardedFetch(`${base}/stream/${i}`, {
            ...hub,
            headerTimeoutOnly: true,
            hubStreamingPool: true,
          }),
        ),
      )
      for (const { response } of opened) {
        expect(response.status).toBe(200)
        streams.push(response)
      }
      expect(connections).toBe(32)

      // 普通中枢请求走普通池：不应排在 32 条长流后面等到超时
      const started = Date.now()
      const { response } = await guardedFetch(`${base}/ordinary`, { ...hub, timeoutMs: 2_000 })
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('ok')
      expect(Date.now() - started).toBeLessThan(1_500)
      expect(connections).toBe(33)
    } finally {
      for (const response of streams) await response.body?.cancel().catch(() => {})
      for (const res of held) res.destroy()
      await closeServer(server)
    }
  })
})
