/**
 * /api/auth/session 端点契约守卫（2026-12-03 实况故障 U-1）。
 *
 * 事故形态：实况 /api/auth/session 全站 404，客户端探测器把非 2xx 判为
 * 「登录状态暂时无法确认」，未登录访客在 /me 只看到错误卡、看不到登录引导。
 * 客户端语义本身是对的（故障 ≠ 匿名），坏的是端点没有按契约回答。
 *
 * 实现已换代：认证宿主迁到 apps/api 的 better-auth（ADR-0012），Web 侧
 * [...nextauth]/route.ts 做透明转发；`/session` 与服务端同源走
 * auth-nh/session（2026-12-18 登录态分裂修复：get-session 不带 provider，
 * 客户端/服务端 canonical 身份不一致），响应体换回 `{ user, expires } | null`。
 * 本文件改用真实转发处理器 + 上游 fetch 替身钉住同一份契约：
 *  - 未登录 GET /api/auth/session → 200 + 字面量 null（「没有会话」的正常回答）；
 *  - 已登录 → 200 + { user: {id,name,email}, expires }（白名单字段，不带治理列）；
 *  - 上游不可达 → 503（依赖不可用，不是 500）；
 *  - 负对照：未知子路径的上游 404 原样透传——证明本测试真能区分
 *    「端点在」与「端点不在」，而不是永远绿。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '../src/app/api/auth/[...nextauth]/route'

const originalFetch = globalThis.fetch

function ctx(...segments: string[]) {
  return { params: Promise.resolve({ nextauth: segments }) }
}

function stubUpstream(handler: (url: string) => Response | Promise<Response>) {
  const seen: string[] = []
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input instanceof URL ? input.href : input)
    seen.push(url)
    return handler(url)
  }) as typeof fetch
  return seen
}

afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

describe('/api/auth/session 契约：未登录是 200 + null，不是故障', () => {
  it('未登录 GET session 返回 200 且正文为字面量 null（auth-nh 401 转 null）', async () => {
    const seen = stubUpstream(() => new Response('{"error":"未授权"}', { status: 401, headers: { 'content-type': 'application/json' } }))
    const res = await GET(new NextRequest('http://localhost/api/auth/session'), ctx('session'))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('null')
    expect(seen[0]).toContain('/api/auth-nh/session')
  })

  it('已登录返回 next-auth 形状：只带白名单用户字段与 expires', async () => {
    stubUpstream(
      () =>
        new Response(
          JSON.stringify({
            userId: 'u1', name: '测试用户', email: 'u@example.com',
            provider: 'credential', sid: 's', passwordVersion: 3,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    )
    const res = await GET(new NextRequest('http://localhost/api/auth/session'), ctx('session'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { user: Record<string, unknown>; expires: string }
    expect(body.user).toEqual({ id: 'u1', name: '测试用户', email: 'u@example.com', provider: 'credential' })
    expect(body.expires).toBeNull()
  })

  it('上游不可达时回 503 而不是 500（依赖不可用）', async () => {
    stubUpstream(() => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:8787')
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const res = await GET(new NextRequest('http://localhost/api/auth/session'), ctx('session'))
    expect(res.status).toBe(503)
  })

  it('负对照：未知子路径的上游 404 原样透传（本测试能抓到端点缺失）', async () => {
    stubUpstream(() => new Response('not found', { status: 404 }))
    const res = await GET(new NextRequest('http://localhost/api/auth/wrong-path'), ctx('wrong-path'))
    expect(res.status).toBe(404)
  })
})
