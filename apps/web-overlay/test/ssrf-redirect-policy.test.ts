/**
 * web 侧 guardedFetch / safeFetch 的 3xx 口径（2026-12-05 R73，W4b 新建）。
 *
 * 与 packages/ai/src/ssrf.ts 同口径：只跟随 301/302/303/307/308，其余 3xx
 * 按终态返回；缺 Location 的重定向状态在 web 侧同样按终态返回（不抛错——与
 * ai 侧「缺 Location 抛 SsrfBlockedError」不同，web 侧保持原行为，两侧内部
 * 已对齐，见 W4 笔记）。
 *
 * 用真实本地桩服务测（不用 mock）：重定向跟随、逐跳白名单、跳数上限都要走
 * 真实的 requestOnce + DNS/IP 校验链路。桩服务只绑 127.0.0.1，调用方显式
 * allowPrivateNetworks: true；safeFetch 另需 allowedPorts 放行随机端口
 * （它默认只放行 80/443）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { guardedFetch, safeFetch, SsrfBlockedError } from '../src/lib/ssrf-guard'

let server: Server
let port = 0
let base = ''

interface SeenRequest {
  method: string
  url: string
}
let seen: SeenRequest[] = []

function redirect(res: ServerResponse, status: number, location: string | null): void {
  res.writeHead(status, location ? { location } : {})
  res.end()
}

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    seen.push({ method: req.method ?? '', url: req.url ?? '' })
    const path = (req.url ?? '/').split('?')[0]
    switch (path) {
      case '/final':
      case '/final-post':
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('final')
        return
      case '/r301':
        redirect(res, 301, '/final')
        return
      case '/r302':
        redirect(res, 302, '/final')
        return
      case '/r303':
        redirect(res, 303, '/final')
        return
      case '/r307':
        redirect(res, 307, '/final')
        return
      case '/r308':
        redirect(res, 308, '/final')
        return
      case '/r303-post':
        redirect(res, 303, '/final-post')
        return
      case '/r304':
        redirect(res, 304, '/final')
        return
      case '/r305':
        redirect(res, 305, '/final')
        return
      case '/r301-noloc':
        redirect(res, 301, null)
        return
      case '/loop':
        redirect(res, 302, '/loop')
        return
      case '/to-external':
        // 目标端口故意用本地桩端口：端口在 safeFetch 的 allowedPorts 内，
        // 拦截必须由主机白名单触发（否则先撞端口检查，测不到逐跳 host 校验）。
        redirect(res, 302, `http://example.com:${port}/`)
        return
      default:
        res.writeHead(404)
        res.end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}`
})

afterAll(async () => {
  server.closeAllConnections?.()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

const GUARD_OPTS = {
  timeoutMs: 5000,
  maxBytes: 64 * 1024,
  maxRedirects: 3,
  allowPrivateNetworks: true,
  allowedHosts: ['127.0.0.1'] as const,
}

describe('guardedFetch 重定向口径（R73）', () => {
  it.each([301, 302, 303, 307, 308])('%s 跟随到终态', async (status) => {
    const { response, finalUrl } = await guardedFetch(`${base}/r${status}`, GUARD_OPTS, {
      method: 'GET',
    })
    expect(response.status).toBe(200)
    expect(finalUrl).toBe(`${base}/final`)
    expect(await response.text()).toBe('final')
  })

  it('POST 遇 303 转 GET（不带原 body 再发）', async () => {
    seen = []
    const { response, finalUrl } = await guardedFetch(`${base}/r303-post`, GUARD_OPTS, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'x=1',
    })
    expect(response.status).toBe(200)
    expect(finalUrl).toBe(`${base}/final-post`)
    const hops = seen.filter((r) => r.url === '/final-post')
    expect(hops).toHaveLength(1)
    expect(hops[0]?.method).toBe('GET')
  })

  it('304 / 305 带 Location 也不跟随，按终态返回', async () => {
    for (const status of [304, 305]) {
      const { response, finalUrl } = await guardedFetch(`${base}/r${status}`, GUARD_OPTS, {
        method: 'GET',
      })
      expect(response.status).toBe(status)
      expect(finalUrl).toBe(`${base}/r${status}`)
    }
  })

  it('缺 Location 的 301 按终态返回，不抛错', async () => {
    const { response, finalUrl } = await guardedFetch(`${base}/r301-noloc`, GUARD_OPTS, {
      method: 'GET',
    })
    expect(response.status).toBe(301)
    expect(finalUrl).toBe(`${base}/r301-noloc`)
  })

  it('跳数超上限抛 SsrfBlockedError', async () => {
    await expect(
      guardedFetch(`${base}/loop`, { ...GUARD_OPTS, maxRedirects: 2 }, { method: 'GET' }),
    ).rejects.toThrow(SsrfBlockedError)
    await expect(
      guardedFetch(`${base}/loop`, { ...GUARD_OPTS, maxRedirects: 2 }, { method: 'GET' }),
    ).rejects.toThrow(/重定向次数超过上限/)
  })

  it('跳出白名单的主机逐跳拦截，不发第二跳', async () => {
    seen = []
    await expect(guardedFetch(`${base}/to-external`, GUARD_OPTS, { method: 'GET' })).rejects.toThrow(
      /不在域名白名单内/,
    )
    expect(seen.map((r) => r.url)).toEqual(['/to-external'])
  })
})

describe('safeFetch 重定向口径（R73）', () => {
  // 注意：allowedPorts 必须取真实监听端口，而 describe 回调在 beforeAll 之前
  // 执行（那时 port 还是 0），所以这里用函数在每个用例内现取，不能写成模块级常量。
  const safeOpts = () => ({ ...GUARD_OPTS, allowedPorts: [port] })

  it.each([301, 302, 303, 307, 308])('%s 跟随到终态', async (status) => {
    const result = await safeFetch(`${base}/r${status}`, safeOpts())
    expect(result.status).toBe(200)
    expect(result.finalUrl).toBe(`${base}/final`)
    expect(new TextDecoder().decode(result.body)).toBe('final')
  })

  it('304 / 305 带 Location 也不跟随，按终态返回', async () => {
    for (const status of [304, 305]) {
      const result = await safeFetch(`${base}/r${status}`, safeOpts())
      expect(result.status).toBe(status)
      expect(result.finalUrl).toBe(`${base}/r${status}`)
    }
  })

  it('缺 Location 的 301 按终态返回，不抛错（web 侧保持原行为）', async () => {
    const result = await safeFetch(`${base}/r301-noloc`, safeOpts())
    expect(result.status).toBe(301)
    expect(result.finalUrl).toBe(`${base}/r301-noloc`)
  })

  it('跳数超上限抛 SsrfBlockedError', async () => {
    await expect(
      safeFetch(`${base}/loop`, { ...safeOpts(), maxRedirects: 2 }),
    ).rejects.toThrow(/重定向次数超过上限/)
  })

  it('跳出白名单的主机逐跳拦截，不发第二跳', async () => {
    seen = []
    await expect(safeFetch(`${base}/to-external`, safeOpts())).rejects.toThrow(/不在域名白名单内/)
    expect(seen.map((r) => r.url)).toEqual(['/to-external'])
  })
})
