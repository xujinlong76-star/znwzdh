/**
 * guardedFetch 的 headerTimeoutOnly 语义（2026-12-05 R68，W4b 新建）。
 *
 * 背景：bili-stream 是流式长连接，响应头到位后视频体要播几分钟，不能用一个
 * 贯穿全程的总超时掐断正在播放的流；但「响应头迟迟不来」仍必须到点 abort。
 * GuardOptions.headerTimeoutOnly=true 时守卫自己的计时器只覆盖响应头等待
 * 阶段，头到位即停表，之后由调用方的空闲看门狗接管。
 *
 * 用真实本地桩服务测：先发响应头、300ms 后再发首块，区分三种行为——
 *   1. headerTimeoutOnly：头到后慢体不受头超时影响，首块照常到达；
 *   2. 默认（总超时）：头到后体仍慢，总超时到点即掐断流，读操作以超时失败；
 *   3. headerTimeoutOnly 下头本身迟迟不来：仍按 timeoutMs 抛超时（头等待是有界的）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { guardedFetch } from '../src/lib/ssrf-guard'

let server: Server
let port = 0
let base = ''

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const path = (req.url ?? '/').split('?')[0]
    if (path === '/slow-chunk') {
      // 头立刻出，首块 300ms 后才到：总超时 100ms 下必被掐断，头超时下安然无恙。
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.flushHeaders()
      setTimeout(() => {
        res.write('late-chunk')
        res.end()
      }, 300)
      return
    }
    if (path === '/stall-headers') {
      // 响应头永远不来：accept 后挂起，等客户端 abort 或服务端关闭。
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}`
})

afterAll(async () => {
  server.closeAllConnections?.()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

const OPTS = {
  timeoutMs: 100,
  maxBytes: 64 * 1024,
  maxRedirects: 0,
  allowPrivateNetworks: true,
}

describe('guardedFetch headerTimeoutOnly（R68）', () => {
  it('头超时模式：头到后流停滞不被头超时杀死，300ms 后的首块照常到达', async () => {
    const { response } = await guardedFetch(`${base}/slow-chunk`, {
      ...OPTS,
      headerTimeoutOnly: true,
    })
    expect(response.status).toBe(200)
    // 首块在头超时（100ms）之后 200ms 才到：若计时器没在头到位时停表，
    // 这里读到的就是超时错误而不是 late-chunk。
    expect(await response.text()).toBe('late-chunk')
  })

  it('总超时模式：头到后体仍慢，总超时到点即掐断流', async () => {
    const { response } = await guardedFetch(`${base}/slow-chunk`, OPTS)
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    try {
      // 读请求在头超时（100ms）之前就挂起；到点流被销毁，读以超时失败，
      // 而不是等到 300ms 的首块。
      await expect(reader.read()).rejects.toThrow(/超时/)
    } finally {
      await reader.cancel().catch(() => {})
    }
  })

  it('头超时模式：响应头本身迟迟不来，仍按 timeoutMs 抛超时', async () => {
    await expect(
      guardedFetch(`${base}/stall-headers`, { ...OPTS, headerTimeoutOnly: true }),
    ).rejects.toThrow(/超时/)
  })
})
