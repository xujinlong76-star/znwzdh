/**
 * CSRF 防护单元测试（R06，2026-12-05 安全审计 W3）。
 *
 * 覆盖 `hub-proxy.ts` 的集中式 Origin 校验与 `csrf-token.ts` 的一次性 token，
 * 均为纯逻辑；路由级行为（403 落点、转发与否）见 `hub-csrf.test.ts`、
 * `navigation-restore-csrf.test.ts` 与 `csrf-token-route.test.ts`。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  __clearCsrfTokens,
  consumeCsrfToken,
  issueCsrfToken,
  MAX_CSRF_TOKENS,
  MAX_CSRF_TOKENS_PER_IDENTITY,
  requiresCsrfToken,
} from '../src/lib/csrf-token'
import {
  checkWriteOrigin,
  isWriteMethod,
  trustedOriginsFromEnv,
} from '../src/lib/hub-proxy'

afterEach(() => {
  __clearCsrfTokens()
  vi.useRealTimers()
})

describe('isWriteMethod', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'post'])('%s 是写方法', (m) => {
    expect(isWriteMethod(m)).toBe(true)
  })
  it.each(['GET', 'HEAD', 'OPTIONS', '', null, undefined])('%s 不是写方法', (m) => {
    expect(isWriteMethod(m as string)).toBe(false)
  })
})

describe('trustedOriginsFromEnv', () => {
  it('默认只含本站 NAVHUB_SITE_URL，非法条目丢弃', () => {
    const origins = trustedOriginsFromEnv({
      NAVHUB_SITE_URL: 'https://www.58q8.com/',
      NAVHUB_TRUSTED_ORIGINS: 'https://a.example.com, not-a-url, https://b.example.com:8443',
    })
    expect(origins).toEqual([
      'https://a.example.com',
      'https://b.example.com:8443',
      'https://www.58q8.com',
    ])
  })

  it('两个变量都不配时返回空数组（最严形态：只放行请求源本身）', () => {
    expect(trustedOriginsFromEnv({})).toEqual([])
  })
})

describe('checkWriteOrigin', () => {
  const base = {
    requestOrigin: 'http://web.test',
    trustedOrigins: [] as string[],
  }

  it('同源 Origin 放行', () => {
    expect(
      checkWriteOrigin({ ...base, origin: 'http://web.test', referer: null, secFetchSite: 'same-origin' }),
    ).toMatchObject({ allowed: true })
  })

  it('跨站 Origin 拒绝', () => {
    expect(
      checkWriteOrigin({ ...base, origin: 'https://evil.example', referer: null, secFetchSite: 'cross-site' }),
    ).toMatchObject({ allowed: false })
  })

  it('Sec-Fetch-Site: cross-site 优先拒绝（即使 Origin 同源——两者矛盾时取最严）', () => {
    expect(
      checkWriteOrigin({ ...base, origin: 'http://web.test', referer: null, secFetchSite: 'cross-site' }),
    ).toMatchObject({ allowed: false })
  })

  it('Origin: null（沙箱 iframe 序列化出的 null 源）拒绝', () => {
    expect(
      checkWriteOrigin({ ...base, origin: 'null', referer: null, secFetchSite: null }),
    ).toMatchObject({ allowed: false })
  })

  it('非法 Origin 拒绝', () => {
    expect(
      checkWriteOrigin({ ...base, origin: '::::', referer: null, secFetchSite: null }),
    ).toMatchObject({ allowed: false })
  })

  it('无 Origin 时按 Referer 校验：同源放行、跨站拒绝', () => {
    expect(
      checkWriteOrigin({ ...base, origin: null, referer: 'http://web.test/admin', secFetchSite: null }),
    ).toMatchObject({ allowed: true })
    expect(
      checkWriteOrigin({ ...base, origin: null, referer: 'https://evil.example/x', secFetchSite: null }),
    ).toMatchObject({ allowed: false })
  })

  it('Origin 与 Referer 都缺失时放行（非浏览器客户端：curl/服务端调用不发 Origin）', () => {
    expect(
      checkWriteOrigin({ ...base, origin: null, referer: null, secFetchSite: null }),
    ).toMatchObject({ allowed: true })
  })

  it('已配置的可信源放行', () => {
    expect(
      checkWriteOrigin({
        ...base,
        origin: 'https://a.example.com',
        referer: null,
        secFetchSite: null,
        trustedOrigins: ['https://a.example.com'],
      }),
    ).toMatchObject({ allowed: true })
  })

  it('端口不同即不同源', () => {
    expect(
      checkWriteOrigin({ ...base, origin: 'http://web.test:3001', referer: null, secFetchSite: null }),
    ).toMatchObject({ allowed: false })
  })

  it('回环源等价：请求源是 localhost 时 127.0.0.1 同端口放行（F48-1）', () => {
    // Next.js 把 request.url 的回环 hostname 统一改写成 localhost，而浏览器
    // 按真实源（E2E 下 127.0.0.1:3000）发 Origin；两者归一化后等价。
    const loopback = {
      requestOrigin: 'http://localhost:3000',
      trustedOrigins: [] as string[],
    }
    expect(
      checkWriteOrigin({ ...loopback, origin: 'http://127.0.0.1:3000', referer: null, secFetchSite: 'same-origin' }),
    ).toMatchObject({ allowed: true })
    expect(
      checkWriteOrigin({ ...loopback, origin: 'http://[::1]:3000', referer: null, secFetchSite: 'same-origin' }),
    ).toMatchObject({ allowed: true })
    expect(
      checkWriteOrigin({ ...loopback, origin: null, referer: 'http://127.0.0.1:3000/x', secFetchSite: null }),
    ).toMatchObject({ allowed: true })
  })

  it('回环归一化不跨端口：127.0.0.1 不同端口仍拒绝', () => {
    expect(
      checkWriteOrigin({
        requestOrigin: 'http://localhost:3000',
        trustedOrigins: [],
        origin: 'http://127.0.0.1:3001',
        referer: null,
        secFetchSite: null,
      }),
    ).toMatchObject({ allowed: false })
  })

  it('回环归一化不放行非回环跨站源', () => {
    expect(
      checkWriteOrigin({
        requestOrigin: 'http://localhost:3000',
        trustedOrigins: [],
        origin: 'https://evil.example',
        referer: null,
        secFetchSite: null,
      }),
    ).toMatchObject({ allowed: false })
  })
})

describe('一次性 CSRF token', () => {
  it('签发后一次消费成功，第二次消费失败（一次一用）', () => {
    const token = issueCsrfToken('github:alice')
    expect(token).toBeTruthy()
    expect(consumeCsrfToken(token, 'github:alice')).toBe(true)
    expect(consumeCsrfToken(token, 'github:alice')).toBe(false)
  })

  it('身份不一致消费失败，且 token 同样作废（不留给重试枚举）', () => {
    const token = issueCsrfToken('github:alice')
    expect(consumeCsrfToken(token, 'github:bob')).toBe(false)
    expect(consumeCsrfToken(token, 'github:alice')).toBe(false)
  })

  it('未知 token、空 token、空身份一律失败', () => {
    expect(consumeCsrfToken('no-such-token', 'github:alice')).toBe(false)
    expect(consumeCsrfToken(null, 'github:alice')).toBe(false)
    expect(consumeCsrfToken(issueCsrfToken('github:alice'), null)).toBe(false)
    expect(issueCsrfToken('')).toBeNull()
  })

  it('单身份灌池不淘汰他人 token，超限只淘汰自己最早一条', () => {
    const victim = issueCsrfToken('github:admin')
    const attackerTokens: (string | null)[] = []
    // 灌量超过全局池上限：无每身份上限时受害者最早过期、必被淘汰
    for (let i = 0; i < MAX_CSRF_TOKENS + MAX_CSRF_TOKENS_PER_IDENTITY; i++) {
      attackerTokens.push(issueCsrfToken('github:attacker'))
    }
    // 受害者 token 未被灌池挤掉
    expect(consumeCsrfToken(victim, 'github:admin')).toBe(true)
    // 攻击者最早签发的已被自己上限淘汰，最新一条仍可用
    expect(consumeCsrfToken(attackerTokens[0], 'github:attacker')).toBe(false)
    expect(
      consumeCsrfToken(attackerTokens[attackerTokens.length - 1], 'github:attacker'),
    ).toBe(true)
  })

  it('过期 token 消费失败', () => {
    vi.useFakeTimers()
    try {
      const token = issueCsrfToken('github:alice')
      vi.advanceTimersByTime(11 * 60 * 1000)
      expect(consumeCsrfToken(token, 'github:alice')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('requiresCsrfToken', () => {
  it('备份恢复两条路径的写方法都要 token（含 dryRun 预演）', () => {
    expect(requiresCsrfToken(['backup', 'restore'], 'POST')).toBe(true)
    expect(requiresCsrfToken(['backup', 'restore', 'async'], 'POST')).toBe(true)
    expect(requiresCsrfToken(['navigation', 'restore'], 'POST')).toBe(true)
  })

  it('加密导出与密钥轮换也要 token（P1-5 线A：全库导出/口令轮换同属敏感写）', () => {
    expect(requiresCsrfToken(['backup', 'export'], 'POST')).toBe(true)
    expect(requiresCsrfToken(['backup', 'rewrap'], 'POST')).toBe(true)
  })

  it('读方法与无关路径不要 token', () => {
    expect(requiresCsrfToken(['backup', 'restore'], 'GET')).toBe(false)
    // GET /api/export/backup.json 是读方法：走 cleanPath[0]='export'，本就不在此清单
    expect(requiresCsrfToken(['export', 'backup.json'], 'GET')).toBe(false)
    expect(requiresCsrfToken(['favorites'], 'POST')).toBe(false)
    expect(requiresCsrfToken(['me', 'tokens'], 'POST')).toBe(false)
  })
})
