import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  encodeAnonCookie,
  isAnonIdentity,
  parseAnonCookie,
  resolveHubIdentity,
} from '../src/lib/hub-identity-guard'
import { identityFromRequest } from '../src/lib/identity-signature'

/**
 * /api/hub/* 身份裁决的单元测试。
 *
 * 守护的核心命题：**签名 ≠ 授权**。代理必须把「会话派生身份」当作唯一可信来源，
 * 客户端自报的非匿名身份一律拒绝；否则改一个 anonId 参数就能读写他人数据。
 */

const ROOT = resolve(__dirname, '..')

describe('resolveHubIdentity：会话优先', () => {
  it('有会话时忽略客户端自称的任意身份（anon 与 github 都不例外）', () => {
    expect(
      resolveHubIdentity({ sessionIdentity: 'github:42', claimedIdentity: 'anon-aaaaaaaa-1111' }),
    ).toEqual({ kind: 'session', identity: 'github:42' })
    expect(
      resolveHubIdentity({ sessionIdentity: 'github:42', claimedIdentity: 'github:999' }),
    ).toEqual({ kind: 'session', identity: 'github:42' })
  })

  it('会话身份为空串时按无会话处理', () => {
    expect(resolveHubIdentity({ sessionIdentity: '  ', claimedIdentity: 'anon-bbbbbbbb-2222' })).toEqual({
      kind: 'anon',
      identity: 'anon-bbbbbbbb-2222',
    })
  })
})

describe('resolveHubIdentity：匿名域与拒绝', () => {
  it('无会话 + anon 前缀 → 允许（凭据即 localStorage 内的随机 UUID）', () => {
    expect(resolveHubIdentity({ claimedIdentity: 'anon-9f8e7d6c-5b4a-3210-fedc-ba9876543210' })).toEqual({
      kind: 'anon',
      identity: 'anon-9f8e7d6c-5b4a-3210-fedc-ba9876543210',
    })
  })

  it('无会话 + 非匿名自称（github:victim）→ 拒绝', () => {
    expect(resolveHubIdentity({ claimedIdentity: 'github:123456' })).toEqual({
      kind: 'rejected',
      claimed: 'github:123456',
    })
    expect(resolveHubIdentity({ claimedIdentity: 'admin' }).kind).toBe('rejected')
  })

  it('无任何自称 → 匿名（中枢回退默认匿名身份）', () => {
    expect(resolveHubIdentity({ claimedIdentity: '' })).toEqual({ kind: 'anonymous' })
    expect(resolveHubIdentity({})).toEqual({ kind: 'anonymous' })
  })
})

describe('isAnonIdentity 边界', () => {
  it('接受合法 UUID 形态，拒绝过短/带点/空值', () => {
    expect(isAnonIdentity('anon-12345678')).toBe(true)
    expect(isAnonIdentity('anon-abc')).toBe(false) // 太短
    expect(isAnonIdentity('anon-abc.def')).toBe(false) // cookie 分隔符不进身份
    expect(isAnonIdentity('anon-')).toBe(false)
    expect(isAnonIdentity('github:1')).toBe(false)
    expect(isAnonIdentity(null)).toBe(false)
  })
})

describe('匿名绑定 cookie 编解码', () => {
  const mac = 'a'.repeat(64)
  const anonId = 'anon-9f8e7d6c-5b4a-3210-fedc-ba9876543210'

  it('roundtrip 保持 anonId 与 mac', () => {
    const parsed = parseAnonCookie(encodeAnonCookie(anonId, mac))
    expect(parsed).toEqual({ anonId, mac })
  })

  it('拒绝畸形值（无点/空 mac/非法 anonId/短 mac）', () => {
    expect(parseAnonCookie(null)).toBeNull()
    expect(parseAnonCookie('')).toBeNull()
    expect(parseAnonCookie(anonId)).toBeNull()
    expect(parseAnonCookie(anonId + '.')).toBeNull()
    expect(parseAnonCookie('github:1.' + mac)).toBeNull()
    expect(parseAnonCookie(anonId + '.abc')).toBeNull()
  })
})

describe('源码守卫：代理与 BFF 真的用了裁决器', () => {
  it('/api/hub 代理：会话优先、拒绝非匿名自称、剥离客户端身份头', () => {
    const src = readFileSync(resolve(ROOT, 'src/app/api/hub/[...path]/route.ts'), 'utf8')
    expect(src).toContain('resolveHubIdentity(')
    expect(src).toContain('identityFromRequest(url')
    expect(src).toContain("verdict.kind === 'rejected'")
    expect(src).toContain("headers['x-navhub-user-id'] = verdict.identity")
    expect(src).toContain("delete headers['x-navhub-anon-id']")
    // 匿名请求必须写绑定 cookie（共享设备防串号）
    expect(src).toContain('encodeAnonCookie(')
    expect(src).toContain('set-cookie')
  })

  it('/api/me BFF：合并前必须校验匿名绑定 cookie，无绑定无操作、MAC 失败即 401', () => {
    const src = readFileSync(resolve(ROOT, 'src/app/api/me/[[...path]]/route.ts'), 'utf8')
    expect(src).toContain('parseAnonCookie(')
    // 第36轮口径：无绑定 cookie 成功无操作（不代签 body anonId），
    // 有绑定但 MAC 校验失败仍 401；不一致时以带 MAC 的 cookie 身份为准。
    expect(src).toContain('no_anon_binding')
    expect(src).toContain('匿名身份绑定校验失败，已拒绝合并')
    expect(src).not.toContain('pendingAnonCookie')
    expect(src).toContain('ANON_COOKIE')
  })
})

/* ------------------------------------------------------------------ *
 * 浏览器扩展（extension/）的匿名身份前缀
 *
 * 事故（2026-12-16 分发资产）：扩展用 `ext-<uuid>` 当 x-navhub-anon-id，
 * 而代理的 ANON_PATTERN 只认 `anon-[A-Za-z0-9_-]{8,64}` —— 每个请求都走
 * 「rejected → 403 身份无效」。用户在新标签页看到的只有「搜索暂时不可用」
 * 「收藏加载失败」，弹窗验真也永远失败。
 *
 * 这里直接加载扩展真实脚本（MV3 经典脚本，用 new Function 注入 chrome /
 * fetch / crypto 宿主），把它生成并发出的身份头喂给代理同一对纯函数
 * （identityFromRequest → resolveHubIdentity），复现那次 403 判定。
 * ------------------------------------------------------------------ */

/** 扩展目录在仓库根：overlay/test 与镜像 web/test 到根都是上两级 */
const REPO_ROOT = resolve(ROOT, '..', '..')

/** 代理侧对「请求自称身份」的完整裁决：与 /api/hub/[...path] 路由逐行同口径 */
function hubVerdictOf(headerValue: string) {
  const claimed = identityFromRequest(
    new URL('https://58q8.com/api/hub/favorites'),
    undefined,
    { 'x-navhub-anon-id': headerValue },
  )
  return resolveHubIdentity({ sessionIdentity: null, claimedIdentity: claimed })
}

interface ExtensionShared {
  identityHeaders: () => Promise<Record<string, string>>
  searchSites: (q: string, limit?: number) => Promise<Array<{ id?: string; url?: string }>>
}

/**
 * 加载 extension/shared.js：脚本读 chrome.storage 存身份、用 fetch 发请求。
 * 用 new Function 注入最小宿主（与扩展页面的加载语义一致），不 mock 被测逻辑。
 */
function loadExtensionShared(state: Record<string, unknown>): {
  shared: ExtensionShared
  lastRequestHeaders: () => Record<string, string> | null
} {
  const source = readFileSync(resolve(REPO_ROOT, 'extension/shared.js'), 'utf8')
  const storageLocal = {
    async get(keys: string[]) {
      const out: Record<string, unknown> = {}
      for (const key of keys) out[key] = state[key]
      return out
    },
    async set(values: Record<string, unknown>) {
      Object.assign(state, values)
    },
  }
  let lastHeaders: Record<string, string> | null = null
  const fetchStub = async (_url: string, init?: { headers?: Record<string, string> }) => {
    lastHeaders = init?.headers ?? null
    return Response.json({ hits: [], favorites: [] })
  }
  const factory = new Function(
    'chrome',
    'fetch',
    'crypto',
    source + '\nreturn { identityHeaders, searchSites }',
  ) as unknown as (chrome: unknown, fetch: unknown, crypto: Crypto) => ExtensionShared
  const shared = factory({ storage: { local: storageLocal } }, fetchStub, globalThis.crypto)
  return { shared, lastRequestHeaders: () => lastHeaders }
}

/** 加载 extension/background.js，返回触发 onInstalled 的方法。 */
function loadExtensionBackground(state: Record<string, unknown>): { runInstalled: () => void } {
  const source = readFileSync(resolve(REPO_ROOT, 'extension/background.js'), 'utf8')
  const listeners: Array<() => void> = []
  const chromeStub = {
    runtime: { onInstalled: { addListener: (fn: () => void) => listeners.push(fn) } },
    storage: {
      local: {
        get(keys: string[], done: (values: Record<string, unknown>) => void) {
          const out: Record<string, unknown> = {}
          for (const key of keys) out[key] = state[key]
          done(out)
        },
        set(values: Record<string, unknown>) {
          Object.assign(state, values)
        },
      },
    },
  }
  const factory = new Function('chrome', 'crypto', source) as unknown as (
    chrome: unknown,
    crypto: Crypto,
  ) => void
  factory(chromeStub, globalThis.crypto)
  return {
    runInstalled: () => {
      const listener = listeners[0]
      if (listener) listener()
    },
  }
}

describe('浏览器扩展匿名身份：必须落在代理接受的 anon- 域', () => {
  it('全新安装生成的 x-navhub-anon-id 能被代理裁决（不再 403）', async () => {
    const state: Record<string, unknown> = {}
    const { shared } = loadExtensionShared(state)
    const headers = await shared.identityHeaders()
    const anonId = headers['x-navhub-anon-id'] ?? ''
    expect(anonId).toBe(state.anonId)
    expect(hubVerdictOf(anonId)).toEqual({ kind: 'anon', identity: anonId })
  })

  it('v0.1 已存下的 ext-* 身份要就地迁移，否则老用户修完仍全挂', async () => {
    const legacy = 'ext-' + crypto.randomUUID()
    const state: Record<string, unknown> = { anonId: legacy }
    const { shared } = loadExtensionShared(state)
    const headers = await shared.identityHeaders()
    const anonId = headers['x-navhub-anon-id'] ?? ''
    expect(anonId).not.toBe(legacy)
    expect(state.anonId).toBe(anonId)
    expect(hubVerdictOf(anonId)).toEqual({ kind: 'anon', identity: anonId })
  })

  it('搜索请求实际带出的身份头同样可裁决（搜索/收藏全 403 的直接原因）', async () => {
    const state: Record<string, unknown> = {}
    const { shared, lastRequestHeaders } = loadExtensionShared(state)
    await shared.searchSites('vite')
    const sent = lastRequestHeaders()
    expect(sent).not.toBeNull()
    const anonId = sent?.['x-navhub-anon-id'] ?? ''
    expect(hubVerdictOf(anonId)).toEqual({ kind: 'anon', identity: anonId })
  })

  it('background 安装埋点种下的匿名身份同样可裁决（首装先经过它）', () => {
    const state: Record<string, unknown> = {}
    loadExtensionBackground(state).runInstalled()
    const anonId = typeof state.anonId === 'string' ? state.anonId : ''
    expect(hubVerdictOf(anonId)).toEqual({ kind: 'anon', identity: anonId })
  })
})
