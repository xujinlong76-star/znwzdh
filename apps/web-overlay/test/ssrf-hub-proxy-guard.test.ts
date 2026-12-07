/**
 * SSRF 中枢代理加固回归（2026-11-25，6 条严重提醒 B2 线）。
 *
 * 覆盖：
 * ① guardedFetch 的 allowedHosts / allowedPorts 逐跳钉死（跨 host 重定向即拦，
 *    同 host 重定向放行）；② 外部取消信号穿透到上游 fetch；
 * ③ buildPinnedHubUrl / buildHubUrl 的路径段校验与 host 钉死；
 * ④ hubGuardOptions 的 host/端口推导；
 * ⑤ 七处 sink 的源码级调用关系（走守卫出口、不用裸 fetch、不破坏流式）。
 * ⑥ localhost 解析到多 IP（::1 在前、服务只绑 127.0.0.1）时连接失败换下一个
 *    候选（回归：CI 2026-11-25 ISR 阶段 4 的 502×60；裸 fetch 有 Happy Eyeballs
 *    兜底，旧实现只钉 resolvedIps[0] 没有）。
 *
 * 行为用例 mock `node:dns/promises` 与全局 fetch，与 ssrf-guard.test.ts 同口径；
 * 路由处理器本身串着 auth/会话/签名副作用，按仓库惯例只钉源码级调用关系。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import http, { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const { lookupMock } = vi.hoisted(() => ({ lookupMock: vi.fn() }))

vi.mock('node:dns/promises', () => ({ lookup: lookupMock }))

import {
  buildHubUrl,
  buildPinnedHubUrl,
  guardedFetch,
  hubGuardOptions,
  SsrfBlockedError,
} from '../src/lib/ssrf-guard'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位 overlay 里的真源；镜像副本（apps/web/test 这一份）不会被误当成源 */
function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return hit
}

/**
 * 去注释：负向断言不能被注释里的旧写法「匹配上」，正向断言也不该靠注释过关。
 *
 * 为什么不用正则直接剥（2026-12-06 W367/W369 实证）：行注释里出现
 * “斜杠 + me + 斜杠 + 星号”这类路径通配写法时，其中的斜杠星号会被块注释正则
 * 当成注释开头，一路吞到下一个星号斜杠，把 me 路由 L115 到 L442 共 328 行
 * 真实代码整段吃掉（464 行降到 104 行、21392 降到 3527 字节），于是
 * “guardedFetch 左括号”在去注释后归零、断言假红——断言本身没错，是辅助函数错了。
 * 这里改成字符状态机：区分字符串 / 模板串 / 行注释 / 块注释，只在真正处于
 * 注释态时丢弃内容；行注释优先于块注释识别（行注释里的斜杠星号只是注释文本）。
 */
function codeOnly(source: string): string {
  let out = ''
  let i = 0
  const n = source.length
  while (i < n) {
    const ch = source[i]!
    const next = source[i + 1] ?? ''
    if (ch === '/' && next === '/') {
      while (i < n && source[i] !== '\n') i++
      continue
    }
    // 块注释：吞到 */
    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) i++
      i += 2
      continue
    }
    // 字符串 / 模板串：原样保留（避免里面的 // 或 /* 被误判）
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch
      out += ch
      i++
      while (i < n) {
        const c = source[i]!
        out += c
        i++
        if (c === '\\') {
          if (i < n) {
            out += source[i]
            i++
          }
          continue
        }
        if (c === quote) break
      }
      continue
    }
    out += ch
    i++
  }
  return out
}

const GUARD_SRC = readFileSync(overlayFile('src/lib/ssrf-guard.ts'), 'utf8')
const HUB_ROUTE = codeOnly(readFileSync(overlayFile('src/app/api/hub/[...path]/route.ts'), 'utf8'))
const ME_ROUTE = codeOnly(readFileSync(overlayFile('src/app/api/me/[[...path]]/route.ts'), 'utf8'))
const SEARCH_ROUTE = codeOnly(readFileSync(overlayFile('src/app/api/search/route.ts'), 'utf8'))
const SUBMISSIONS_ROUTE = codeOnly(readFileSync(overlayFile('src/app/api/submissions/route.ts'), 'utf8'))
const SUBMISSION_NUMBER_ROUTE = codeOnly(
  readFileSync(overlayFile('src/app/api/submissions/[number]/route.ts'), 'utf8'),
)
const HUB_LIB = codeOnly(readFileSync(overlayFile('src/lib/server/hub.ts'), 'utf8'))
const BILI_ROUTE = codeOnly(
  readFileSync(overlayFile('src/app/api/videos/bili-stream/route.ts'), 'utf8'),
)

const LOCALHOST_RESOLVES_LOOPBACK = [{ address: '127.0.0.1', family: 4 }]

beforeEach(() => {
  lookupMock.mockReset()
  lookupMock.mockResolvedValue(LOCALHOST_RESOLVES_LOOPBACK)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

// mock 卫生（D2）：清除本文件的模块 mock 缓存，避免驻留同 worker 的后续文件
afterAll(() => {
  vi.resetModules()
})

describe('guardedFetch：host/端口逐跳钉死', () => {
  it('首跳 host 不在白名单内即拦，不发 DNS、不发请求', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      guardedFetch('http://evil.example/x', {
        allowedHosts: ['localhost'],
        timeoutMs: 1000,
      }),
    ).rejects.toThrow(SsrfBlockedError)
    await expect(
      guardedFetch('http://evil.example/x', {
        allowedHosts: ['localhost'],
        timeoutMs: 1000,
      }),
    ).rejects.toThrow(/不在域名白名单内/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('端口不在白名单内即拦', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(
      guardedFetch('http://localhost:9999/x', {
        allowedHosts: ['localhost'],
        allowedPorts: [8787],
        allowPrivateNetworks: true,
        timeoutMs: 1000,
      }),
    ).rejects.toThrow(/不在允许范围内/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('钉死的中枢 host 放行：http 明文钉到已校验 IP + Host 头保留原域名', async () => {
    // 新架构（2026-11-27）用 node:http + lookup 连接级钉扎，不再改写 URL 到全局 fetch。
    // 用真实本地服务 + http.request spy 验证：连接 IP 被钉成 127.0.0.1、Host 头保留原域名。
    const server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ host: req.headers.host, url: req.url }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const originalRequest = http.request
    let seenOptions: http.RequestOptions | undefined
    const spy = vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions, cb?: (res: http.IncomingMessage) => void) => {
      seenOptions = options
      return originalRequest(options, cb)
    }) as typeof http.request)
    try {
      const { response } = await guardedFetch(`http://localhost:${port}/api/search?q=x`, {
        ...hubGuardOptions(`http://localhost:${port}`),
        allowedPorts: [port, 80, 443],
        timeoutMs: 5000,
        maxBytes: 1024,
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ host: `localhost:${port}`, url: '/api/search?q=x' })
      // 连接层钉到已校验 IP（lookup 回调返回 127.0.0.1），Host 头保留原域名
      expect(seenOptions?.hostname).toBe('localhost')
      expect(typeof seenOptions?.lookup).toBe('function')
      // RequestOptions['headers'] 还可能是 raw 头数组（http.request 的数组分支），
      // 该分支没有 Host 语义；先用类型谓词收窄到对象分支，再断言 Host 头原样保留。
      function isOutgoingHeaders(
        headers: http.RequestOptions['headers'],
      ): headers is http.OutgoingHttpHeaders {
        return !!headers && !Array.isArray(headers)
      }
      const sentHeaders = seenOptions?.headers
      if (!isOutgoingHeaders(sentHeaders)) {
        throw new Error('http.request 的 headers 不应是 raw 头数组或空值')
      }
      expect(sentHeaders.host).toBe(`localhost:${port}`)
      expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('同 host 重定向跟随、跨 host 重定向即拦（且只发一次请求）', async () => {
    // 新架构：本地服务发 302 到 evil.example，guardedFetch 下一跳 host 校验即拦。
    let requests = 0
    const server = createServer((_req, res) => {
      requests++
      res.writeHead(302, { location: 'http://evil.example/steal' })
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    try {
      await expect(
        guardedFetch(`http://localhost:${port}/api/search?q=x`, {
          ...hubGuardOptions(`http://localhost:${port}`),
          allowedPorts: [port, 80, 443],
          timeoutMs: 5000,
        }),
      ).rejects.toThrow(/不在域名白名单内/)
      expect(requests).toBe(1)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('同 host 重定向正常跟随到底', async () => {
    // 新架构：本地服务同 host 302 到 /api/other，guardedFetch 跟到底并返回 finalUrl。
    const server = createServer((req, res) => {
      if (req.url?.startsWith('/api/search')) {
        res.writeHead(302, { location: `/api/other` })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{"ok":true}')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    try {
      const { response, finalUrl } = await guardedFetch(`http://localhost:${port}/api/search?q=x`, {
        ...hubGuardOptions(`http://localhost:${port}`),
        allowedPorts: [port, 80, 443],
        timeoutMs: 5000,
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ ok: true })
      expect(finalUrl).toBe(`http://localhost:${port}/api/other`)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('guardedFetch：外部取消信号穿透到上游', () => {
  it('调用方 abort ⇒ 上游 fetch 立刻 AbortError（hub 代理的「停止」按钮依赖这一路）', async () => {
    // 新架构：真实本地服务故意不响应，调用方 abort 应立刻中断 node:http 请求。
    const server = createServer(() => { /* 永不响应，靠 abort 打断 */ })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const client = new AbortController()
    try {
      const pending = guardedFetch(`http://localhost:${port}/api/ask`, {
        ...hubGuardOptions(`http://localhost:${port}`),
        allowedPorts: [port, 80, 443],
        timeoutMs: 10_000,
        signal: client.signal,
      })
      // 还没 abort 时它确实挂着——否则这条用例什么都没证明
      const racedWhilePending = await Promise.race([
        pending.then(
          () => 'resolved' as const,
          () => 'rejected' as const,
        ),
        new Promise((r) => setTimeout(() => r('pending' as const), 50)),
      ])
      expect(racedWhilePending).toBe('pending')
      client.abort()
      await expect(pending).rejects.toThrow(/abort/i)
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('guardedFetch：解析到多 IP 时连接失败换下一个候选', () => {
  it('localhost 解析到 ::1 在前、服务只绑 127.0.0.1 时仍能连上（回归：CI 2026-11-25 ISR 阶段 4 的 502×60）', async () => {
    // DNS mock 返回 ::1 在前（与本机/CI runner 的 lookup 顺序一致），服务只绑
    // 127.0.0.1：旧实现只钉 resolvedIps[0] 会 ECONNREFUSED ::1，新实现换下一个
    // 候选 IP 后 200。测试用真 fetch + 真本地服务，不 stub fetch。
    lookupMock.mockResolvedValue([
      { address: '::1', family: 6 },
      { address: '127.0.0.1', family: 4 },
    ])
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    try {
      const { response } = await guardedFetch(`http://localhost:${port}/api/categories`, {
        ...hubGuardOptions(`http://localhost:${port}`),
        timeoutMs: 5000,
        maxBytes: 1024,
      })
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ ok: true })
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('全部候选都拒绝连接时抛错、不静默吞掉', async () => {
    lookupMock.mockResolvedValue([
      { address: '::1', family: 6 },
      { address: '127.0.0.1', family: 4 },
    ])
    // 找一个当前无人监听的端口：先起一个服务取端口、关掉再用它。
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const port = (probe.address() as AddressInfo).port
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    await expect(
      guardedFetch(`http://localhost:${port}/api/categories`, {
        ...hubGuardOptions(`http://localhost:${port}`),
        timeoutMs: 5000,
        maxBytes: 1024,
      }),
    ).rejects.toThrow(/ECONNREFUSED|connect/)
  })
})

describe('buildPinnedHubUrl：路径段校验 + host 钉死', () => {
  it('正常段拼成 /api/... 并保留查询串', () => {
    expect(buildPinnedHubUrl('http://localhost:8787', ['search'], '?q=x').toString()).toBe(
      'http://localhost:8787/api/search?q=x',
    )
    expect(buildPinnedHubUrl('http://localhost:8787/', ['me', 'x']).toString()).toBe(
      'http://localhost:8787/api/me/x',
    )
    // HUB_BASE 带 /api 后缀时不重复拼 /api
    expect(buildPinnedHubUrl('http://localhost:8787/api', ['sites']).toString()).toBe(
      'http://localhost:8787/api/sites',
    )
  })

  it('段内特殊字符被编码，失去结构意义', () => {
    expect(buildPinnedHubUrl('http://localhost:8787', ['a b']).toString()).toBe(
      'http://localhost:8787/api/a%20b',
    )
  })

  it("'..' / '.' / 空段 / 反斜杠 / '?#' 段一律拒", () => {
    for (const bad of ['..', '.', '', 'a\\b', 'a?b', 'a#b']) {
      expect(() => buildPinnedHubUrl('http://localhost:8787', [bad])).toThrow(SsrfBlockedError)
    }
  })

  it('查询串含 # 即拒', () => {
    expect(() => buildPinnedHubUrl('http://localhost:8787', ['search'], '?q=a#b')).toThrow(
      SsrfBlockedError,
    )
  })
})

describe('buildHubUrl：hubGet/hubGetProbe 的 path 校验', () => {
  it('正常 path（含查询串）放行', () => {
    expect(buildHubUrl('http://localhost:8787', '/api/me/x?y=1').toString()).toBe(
      'http://localhost:8787/api/me/x?y=1',
    )
  })

  it("'//evil.com' 绝对形式、绝对 URL、反斜杠、'#' 一律拒", () => {
    for (const bad of [
      '//evil.com/x',
      'https://evil.com/api/x',
      '/api\\..',
      '/api/x#frag',
      'api/sites',
    ]) {
      expect(() => buildHubUrl('http://localhost:8787', bad)).toThrow(SsrfBlockedError)
    }
  })

  it("'..' 段拒：明文与 %2E 编码都算穿越", () => {
    for (const bad of ['/api/x/../admin', '/api/%2e%2e/admin', '/api/%2E%2E/admin']) {
      expect(() => buildHubUrl('http://localhost:8787', bad)).toThrow(SsrfBlockedError)
    }
  })
})

describe('hubGuardOptions：host/端口推导', () => {
  it('localhost:8787 钉死 host、放行私网、端口含 8787/80/443', () => {
    const opts = hubGuardOptions('http://localhost:8787')
    expect(opts.allowedHosts).toEqual(['localhost'])
    expect(opts.allowPrivateNetworks).toBe(true)
    expect(opts.allowedPorts).toEqual(expect.arrayContaining([8787, 80, 443]))
  })

  it('docker 内网主机名与 127.0.0.1 同理', () => {
    expect(hubGuardOptions('http://api:8787').allowedHosts).toEqual(['api'])
    expect(hubGuardOptions('http://127.0.0.1:8787').allowedHosts).toEqual(['127.0.0.1'])
    expect(hubGuardOptions('https://hub.internal').allowedPorts).toEqual(
      expect.arrayContaining([443, 80]),
    )
  })
})

describe('源码级调用关系：七处 sink 走守卫出口', () => {
  it('ssrf-guard：白名单/信号选项与中枢 helper 齐全', () => {
    expect(GUARD_SRC).toContain('allowedHosts?: readonly string[]')
    expect(GUARD_SRC).toContain('allowedPorts?: readonly number[]')
    expect(GUARD_SRC).toContain('signal?: AbortSignal')
    expect(GUARD_SRC).toContain('export function hubGuardOptions')
    expect(GUARD_SRC).toContain('export function buildPinnedHubUrl')
    expect(GUARD_SRC).toContain('export function buildHubUrl')
  })

  it('hub 代理：guardedFetch + host 钉死 + 合并信号，不再裸 fetch', () => {
    expect(HUB_ROUTE).toContain('guardedFetch(')
    expect(HUB_ROUTE).toContain('buildPinnedHubUrl(')
    expect(HUB_ROUTE).toContain('hubGuardOptions(')
    expect(HUB_ROUTE).toContain('hub_upstream_redirect_blocked')
    expect(HUB_ROUTE).toMatch(/signal:\s*upstreamSignal/)
    expect(HUB_ROUTE).not.toMatch(/\bawait\s+fetch\s*\(\s*target\b/)
  })

  it('me 代理：guardedFetch + host 钉死，不再裸 fetch（四路出口全走守卫）', () => {
    // 三层机制钉子：import 在位 → 实际调用点在位 → 裸出口为零。
    // 只钉 'guardedFetch(' 会被导入行骗过（import 里就含该串）；
    // 只钉调用点则丢掉「守卫被换成别的东西」的探测。
    // 2026-12-05 R65 起固定路径三处也改走守卫，故出口数从 1 变为 4。
    expect(ME_ROUTE).toMatch(/import\s*\{[^}]*\bguardedFetch\b[^}]*\}\s*from\s*['"]@\/lib\/ssrf-guard['"]/)
    expect(ME_ROUTE).toContain('buildPinnedHubUrl(')
    expect(ME_ROUTE).toContain('hubGuardOptions(')
    // 调用点：必须是 await guardedFetch( 的实调用，而不是导入名/注释
    const guardedCalls = (ME_ROUTE.match(/await\s+guardedFetch\s*\(/g) ?? []).length
    expect(guardedCalls, 'me 路由应有 4 处真实 guardedFetch 调用（主转发/会话核对/设备列表/固定路径）').toBe(4)
    // 裸出口为零：任何 await fetch( 都不允许（守卫是唯一出站口）
    expect(ME_ROUTE).not.toMatch(/\bawait\s+fetch\s*\(/)
  })

  it('search：guardedFetch + host 钉死，不再裸 fetch', () => {
    expect(SEARCH_ROUTE).toContain('guardedFetch(')
    expect(SEARCH_ROUTE).toContain('buildPinnedHubUrl(')
    expect(SEARCH_ROUTE).toContain('hubGuardOptions(')
    expect(SEARCH_ROUTE).not.toMatch(/\bawait\s+fetch\s*\(\s*targetUrl\b/)
  })

  it('submissions 列表：status 白名单 + guardedFetch，不再裸 fetch', () => {
    expect(SUBMISSIONS_ROUTE).toContain('ALLOWED_SUBMISSION_STATUS')
    expect(SUBMISSIONS_ROUTE).toContain('guardedFetch(')
    expect(SUBMISSIONS_ROUTE).toContain('hubGuardOptions(')
    expect(SUBMISSIONS_ROUTE).not.toMatch(/\bawait\s+fetch\s*\(\s*url\.toString\s*\(/)
  })

  it('submissions [number]：PATCH 入口 + 三个 helper 各自校验编号，GitHub 路径编码', () => {
    const guards = SUBMISSION_NUMBER_ROUTE.match(/\/\^\\d\+\$\/\.test\(issueNumber\)/g) ?? []
    // PATCH 入口 1 处 + updateIssueLabels/addIssueComment/closeIssue 各 1 处 = 4 处
    expect(guards.length).toBe(4)
    const encoded = SUBMISSION_NUMBER_ROUTE.match(/encodeURIComponent\(issueNumber\)/g) ?? []
    expect(encoded.length).toBeGreaterThanOrEqual(5)
    expect(SUBMISSION_NUMBER_ROUTE).toContain('guardedFetch(')
    expect(SUBMISSION_NUMBER_ROUTE).toContain('hubGuardOptions(')
  })

  it('hub.ts：hubGet/hubGetProbe 拼 URL 前校验 + 钉死 host', () => {
    expect(HUB_LIB).toContain('buildHubUrl(')
    expect(HUB_LIB).not.toMatch(/\bfetch\s*\(\s*`\$\{HUB_BASE\}\$\{path\}`/)
  })

  it('bili-stream：内联白名单 + 连接级钉扎流式出口，不走 safeFetch', () => {
    // 三层机制钉子（2026-12-06 W369 定性：源码把 fetchWithHeaderTimeout 升级成
    // guardedFetchWithHeaderTimeout——守卫调用在位，属等价换写法，不是守卫丢失）。
    // 故断言改钉「import 守卫 → 封装函数存在 → 实调用点 → 裸出口为零」，
    // 不再钉具体 helper 名（helper 名会随实现演进，钉它等于把重构判成回归）。
    expect(BILI_ROUTE).toMatch(/import\s*\{[^}]*\bguardedFetch\b[^}]*\}\s*from\s*['"]@\/lib\/ssrf-guard['"]/)
    expect(BILI_ROUTE).toContain('isAllowedBiliStreamHostInline(')
    expect(BILI_ROUTE).toContain('BILI_STREAM_ALLOWED_SUFFIXES')
    expect(BILI_ROUTE).toContain('port !== 80 && port !== 443')
    // R68：内层已升级为 guardedFetchWithHeaderTimeout（guardedFetch + 头超时），
    // 比旧 fetchWithHeaderTimeout 多一层 IP 钉死，断言随新实现更新、强度不降。
    expect(BILI_ROUTE).toContain('guardedFetchWithHeaderTimeout(')
    expect(BILI_ROUTE).toContain('headerTimeoutOnly: true')
    // 封装函数在位：流式出口必须由 guardedFetch 承载（header 超时只是它的一层计时器）
    expect(BILI_ROUTE).toMatch(/function\s+guardedFetchWithHeaderTimeout\s*\(/)
    const biliGuardedCalls = (BILI_ROUTE.match(/await\s+guardedFetch(?:WithHeaderTimeout)?\s*\(/g) ?? []).length
    expect(biliGuardedCalls, 'bili-stream 应有真实 guardedFetch 出站调用').toBeGreaterThanOrEqual(1)
    // 裸出口为零 + 不用 safeFetch（safeFetch 会 arrayBuffer 全量缓冲，吃掉 Range 流式）
    expect(BILI_ROUTE).not.toMatch(/\bawait\s+fetch\s*\(/)
    expect(BILI_ROUTE).not.toContain('safeFetch(')
  })
})
