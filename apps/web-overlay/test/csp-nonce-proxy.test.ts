/**
 * CSP nonce 路线 proxy 行为（§6.1）：按请求生成 nonce、把 nonce 档 CSP
 * 写进响应头，并以 x-nonce 请求头传给服务端组件。
 *
 * 守卫意图（真实行为，非源码文本）：
 *  - nonce 档（默认开）：文档响应带 Content-Security-Policy，头里的
 *    'nonce-…' 与传给下游的 x-nonce 请求头逐字一致（不一致则服务端
 *    组件给内联脚本挂的 nonce 与策略对不上，enforce 下全拦）；
 *  - 每请求 nonce 唯一（复用 nonce 等于没有 nonce）；
 *  - report-only 档只换头名、不换策略；off / NAVHUB_CSP_NONCE=0 时
 *    proxy 不下发 CSP（构建期路径接管），行为与改造前一致；
 *  - /admin 守卫重定向也带 CSP 头（登录页同样受策略保护），放行时
 *    重建带 x-nonce 的 next 响应；
 *  - 首页视图模式重写在 nonce 档下保留（重写目标不变 + CSP 头齐全）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import proxy, { resolveHomeViewModeRewrite } from '../src/proxy'

const BASE = 'http://localhost:3000'

function req(path: string, init?: { cookie?: string }): NextRequest {
  return new NextRequest(new URL(path, BASE), {
    headers: init?.cookie ? { cookie: init.cookie } : undefined,
  })
}

function nonceFromCsp(csp: string | null): string {
  const match = csp?.match(/'nonce-([^']+)'/)
  if (!match) throw new Error('CSP 头里找不到 nonce: ' + String(csp))
  return match[1]
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('proxy CSP nonce 下发', () => {
  it('默认档：文档响应带 enforce CSP，x-nonce 请求头与策略 nonce 一致', async () => {
    const res = await proxy(req('/sites'))
    const csp = res.headers.get('content-security-policy')
    expect(csp).toBeTruthy()
    expect(res.headers.get('content-security-policy-report-only')).toBeNull()
    const nonce = nonceFromCsp(csp)
    // NextResponse.next({request:{headers}}) 把请求头以 x-middleware-request-* 形式回显
    expect(res.headers.get('x-middleware-request-x-nonce')).toBe(nonce)
    expect(res.headers.get('x-middleware-request-content-security-policy')).toBe(csp)
    expect(res.headers.get('reporting-endpoints')).toContain('/api/csp-report')
    const scriptSrc = csp?.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src ')) ?? ''
    expect(scriptSrc).toContain("'self'")
    expect(scriptSrc).not.toContain("'unsafe-inline'")
  })

  it('每请求 nonce 唯一', async () => {
    const a = nonceFromCsp((await proxy(req('/sites'))).headers.get('content-security-policy'))
    const b = nonceFromCsp((await proxy(req('/sites'))).headers.get('content-security-policy'))
    expect(a).not.toBe(b)
    expect(a.length).toBeGreaterThan(16)
  })

  it('report-only 档：只下发 Report-Only 头，策略内容不变', async () => {
    vi.stubEnv('NAVHUB_CSP_REPORT_ONLY', '1')
    const res = await proxy(req('/sites'))
    expect(res.headers.get('content-security-policy')).toBeNull()
    const ro = res.headers.get('content-security-policy-report-only')
    expect(ro).toBeTruthy()
    expect(nonceFromCsp(ro)).toBe(res.headers.get('x-middleware-request-x-nonce'))
  })

  it('NAVHUB_CSP=off：不下发任何 CSP 头', async () => {
    vi.stubEnv('NAVHUB_CSP', 'off')
    const res = await proxy(req('/sites'))
    expect(res.headers.get('content-security-policy')).toBeNull()
    expect(res.headers.get('content-security-policy-report-only')).toBeNull()
    expect(res.headers.get('x-middleware-request-x-nonce')).toBeNull()
  })

  it('NAVHUB_CSP_NONCE=0：回构建期路径，proxy 不下发 CSP', async () => {
    vi.stubEnv('NAVHUB_CSP_NONCE', '0')
    const res = await proxy(req('/sites'))
    expect(res.headers.get('content-security-policy')).toBeNull()
    expect(res.headers.get('reporting-endpoints')).toBeNull()
  })

  it('自定义报告端点：Reporting-Endpoints 与 report-uri 同步', async () => {
    vi.stubEnv('NAVHUB_CSP_REPORT_URI', 'https://reports.example.com/csp')
    const res = await proxy(req('/sites'))
    expect(res.headers.get('reporting-endpoints')).toContain('https://reports.example.com/csp')
  })

  it('首页标准模式：放行且带 CSP', async () => {
    const res = await proxy(req('/'))
    expect(res.headers.get('x-middleware-rewrite')).toBeNull()
    expect(res.headers.get('content-security-policy')).toBeTruthy()
  })

  it('首页视图模式 cookie：重写到 /vm/[mode] 且带 CSP 与 x-nonce', async () => {
    const res = await proxy(req('/', { cookie: 'nav_view_mode=compact' }))
    const rewrite = res.headers.get('x-middleware-rewrite')
    expect(rewrite).toContain('/vm/compact')
    const nonce = nonceFromCsp(res.headers.get('content-security-policy'))
    expect(res.headers.get('x-middleware-request-x-nonce')).toBe(nonce)
  })

  it('resolveHomeViewModeRewrite：非首页返回 null，标准模式放行', () => {
    expect(resolveHomeViewModeRewrite(req('/sites'))).toBeNull()
    const home = resolveHomeViewModeRewrite(req('/'))
    expect(home).not.toBeNull()
    expect(home?.headers.get('x-middleware-rewrite')).toBeNull()
    const vm = resolveHomeViewModeRewrite(req('/', { cookie: 'nav_view_mode=list' }))
    expect(vm?.headers.get('x-middleware-rewrite')).toContain('/vm/list')
  })
})

describe('proxy /admin 守卫与 CSP 的组合', () => {
  it('未登录访问 /admin：重定向登录页且带 CSP 头', async () => {
    const res = await proxy(req('/admin'))
    expect(res.status).toBeGreaterThanOrEqual(300)
    expect(res.headers.get('location')).toContain('/auth/signin')
    expect(res.headers.get('location')).toContain('callbackUrl=')
    expect(res.headers.get('content-security-policy')).toBeTruthy()
    expect(res.headers.get('reporting-endpoints')).toContain('/api/csp-report')
  })

  it('会话端点不可达（fetch 抛错）：fail-closed 重定向登录页', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network down')
      }),
    )
    const res = await proxy(req('/admin', { cookie: 'session=abc' }))
    expect(res.headers.get('location')).toContain('/auth/signin')
    expect(res.headers.get('location')).not.toContain('AccessDenied')
  })

  it('已登录但非管理员：重定向并带 AccessDenied', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/api/auth/get-session')) {
        return new Response(JSON.stringify({ user: { id: 'u-1' } }), { status: 200 })
      }
      return new Response(
        JSON.stringify({ userId: 'u-1', email: 'someone@example.com', name: 'Someone' }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const res = await proxy(req('/admin', { cookie: 'session=abc' }))
    expect(res.headers.get('location')).toContain('error=AccessDenied')
    // 单跳自解（#612 §6.2）：只查一次 auth-nh/session，api 进程内验 cookie
    // 并回治理会话，不再先 get-session 取 subject 再带 x-navhub-subject。
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const onlyCall = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(String(onlyCall[0])).toContain('/api/auth-nh/session')
    expect((onlyCall[1].headers as Record<string, string>)['x-navhub-subject']).toBeUndefined()
  })

  it('管理员放行：next 响应带 x-nonce 与 CSP（不重定向）', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/api/auth/get-session')) {
        return new Response(JSON.stringify({ user: { id: 'admin-1' } }), { status: 200 })
      }
      return new Response(
        JSON.stringify({ userId: 'admin-1', email: 'admin@navhub.local', name: 'Admin' }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const res = await proxy(req('/admin', { cookie: 'session=abc' }))
    expect(res.headers.get('location')).toBeNull()
    const nonce = nonceFromCsp(res.headers.get('content-security-policy'))
    expect(res.headers.get('x-middleware-request-x-nonce')).toBe(nonce)
  })

  it('get-session 无 user.id：不进入第二段查询，直接回登录页', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ user: null }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const res = await proxy(req('/admin', { cookie: 'session=abc' }))
    expect(res.headers.get('location')).toContain('/auth/signin')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('nonce 关闭时 /admin 重定向不带 CSP（构建期路径行为不变）', async () => {
    vi.stubEnv('NAVHUB_CSP_NONCE', '0')
    const res = await proxy(req('/admin'))
    expect(res.headers.get('location')).toContain('/auth/signin')
    expect(res.headers.get('content-security-policy')).toBeNull()
  })

  it('首页 ?workspace=efficiency 走 308 规范重定向到 /workspace/efficiency（优先使用外部转发头）', async () => {
    const res = await proxy(
      new NextRequest('http://localhost:3000/?workspace=efficiency', {
        headers: {
          'x-forwarded-host': '58q8.com',
          'x-forwarded-proto': 'https',
        },
      }),
    )
    expect(res.status).toBe(308)
    expect(res.headers.get('location')).toBe('https://58q8.com/workspace/efficiency')
  })
})
