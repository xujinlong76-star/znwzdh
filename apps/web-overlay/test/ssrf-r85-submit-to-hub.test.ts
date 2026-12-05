/**
 * R85 回归（2026-12-05）：投稿落库 submitToHub 是 R65 同根的第 8 处遗漏点。
 *
 * 修复：与同文件 getSubmissionsFromHub 对齐，改走 guardedFetch +
 * hubGuardOptions(HUB_BASE)（host 钉死、逐跳复验、超时与响应体上限）。
 * 路由处理器串着会话/签名副作用，按仓库惯例（ssrf-hub-proxy-guard.test.ts）
 * 只钉源码级调用关系；302 不跟随与签名头不外泄的行为在 guardedFetch 层
 * 用本地双服务器实测。
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  guardedFetch,
  hubGuardOptions,
  SsrfBlockedError,
} from '../src/lib/ssrf-guard'

const HERE = dirname(fileURLToPath(import.meta.url))
const OVERLAY = resolve(HERE, '..')

/** 去注释：负向断言不能被注释里的旧写法「匹配上」 */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const SUBMISSIONS_ROUTE = codeOnly(
  readFileSync(resolve(OVERLAY, 'src/app/api/submissions/route.ts'), 'utf8'),
)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

afterAll(() => {
  vi.resetModules()
})

describe('R85：submitToHub 不再裸 fetch（源码级）', () => {
  it('submitToHub 走 guardedFetch + hubGuardOptions，与 GET 范式一致', () => {
    expect(SUBMISSIONS_ROUTE).toContain('guardedFetch(HUB_BASE')
    expect(SUBMISSIONS_ROUTE).toContain('...hubGuardOptions(HUB_BASE)')
    expect(SUBMISSIONS_ROUTE).toContain('maxBytes: 16 * 1024 * 1024')
  })

  it('submitToHub 不再有裸 fetch(HUB_BASE + /api/submissions)', () => {
    expect(SUBMISSIONS_ROUTE).not.toContain("fetch(HUB_BASE + '/api/submissions'")
    expect(SUBMISSIONS_ROUTE).not.toMatch(/await fetch\(HUB_BASE/)
  })

  it('拦截时按失败降级（502），不把守卫异常抛成 500 透传', () => {
    expect(SUBMISSIONS_ROUTE).toContain('instanceof SsrfBlockedError')
    expect(SUBMISSIONS_ROUTE).toContain("status: 502")
  })
})

describe('R85：guardedFetch 层行为——302 不跟随、签名头不发往重定向目标', () => {
  it('跨端口 302 即拦，身份签名头绝不到达重定向目标', async () => {
    const seenAtEvil: Array<{ url: string; signature: string | null }> = []
    const evil = createServer((_req, res) => {
      seenAtEvil.push({
        url: _req.url ?? '',
        signature: _req.headers['x-navhub-identity-signature'] ?? null,
      })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end('{}')
    })
    const hub = createServer((_req, res) => {
      const evilPort = (evil.address() as AddressInfo).port
      res.writeHead(302, { Location: `http://127.0.0.1:${evilPort}/steal` })
      res.end()
    })
    await new Promise<void>((r) => evil.listen(0, '127.0.0.1', () => r()))
    await new Promise<void>((r) => hub.listen(0, '127.0.0.1', () => r()))
    try {
      const hubPort = (hub.address() as AddressInfo).port
      const hubBase = `http://127.0.0.1:${hubPort}`
      await expect(
        guardedFetch(`${hubBase}/api/submissions`, {
          ...hubGuardOptions(hubBase),
          timeoutMs: 5_000,
          maxBytes: 16 * 1024 * 1024,
        }, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            // 假签名头（测试常量，非真实密钥）：只验「不外泄」，不验真值
            'x-navhub-identity-signature': 'test-signature-value',
          },
          body: JSON.stringify({ title: 't' }),
        }),
      ).rejects.toBeInstanceOf(SsrfBlockedError)
      // 重定向目标一跳都没收到：签名头无处可泄
      expect(seenAtEvil).toHaveLength(0)
    } finally {
      await new Promise<void>((r) => hub.close(() => r()))
      await new Promise<void>((r) => evil.close(() => r()))
    }
  })

  it('正向对照：同 host 200 的 POST 能正常走通（修复没把落库通道打断）', async () => {
    let gotBody = ''
    const hub = createServer((req, res) => {
      req.on('data', (c: Buffer) => {
        gotBody += c.toString()
      })
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ success: true, siteId: 's1' }))
      })
    })
    await new Promise<void>((r) => hub.listen(0, '127.0.0.1', () => r()))
    try {
      const hubPort = (hub.address() as AddressInfo).port
      const hubBase = `http://127.0.0.1:${hubPort}`
      const { response } = await guardedFetch(`${hubBase}/api/submissions`, {
        ...hubGuardOptions(hubBase),
        timeoutMs: 5_000,
        maxBytes: 16 * 1024 * 1024,
      }, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 't' }),
      })
      expect(response.status).toBe(200)
      expect(JSON.parse(gotBody)).toEqual({ title: 't' })
    } finally {
      await new Promise<void>((r) => hub.close(() => r()))
    }
  })
})
