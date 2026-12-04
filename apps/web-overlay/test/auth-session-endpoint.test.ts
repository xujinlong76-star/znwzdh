/**
 * /api/auth/session 端点契约守卫（2026-12-03 实况故障 U-1）。
 *
 * 事故形态：实况 /api/auth/session 全站 404，客户端探测器把非 2xx 判为
 * 「登录状态暂时无法确认」，未登录访客在 /me 只看到错误卡、看不到登录引导。
 * 客户端语义本身是对的（故障 ≠ 匿名），坏的是端点没有按契约回答。
 *
 * 本文件用真实 NextAuth 处理器钉住契约（不是源码文本断言）：
 *  - 未登录 GET /api/auth/session → 200 + 字面量 null（「没有会话」的正常回答）；
 *  - GET /api/auth/csrf → 200 + csrfToken（登录链路的另一半契约）；
 *  - 负对照：basePath 配错时同一请求必须是 404——证明本测试真能区分
 *    「端点在」与「端点不在」，而不是永远绿。
 */
import { describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { createAuthHandler } from '../src/lib/auth-handler'

function handlerWith(basePath?: string) {
  return createAuthHandler({
    secret: 'test-secret-for-session-contract-0123456789',
    trustHost: true,
    providers: [],
    ...(basePath ? { basePath } : {}),
  })
}

describe('/api/auth/session 契约：未登录是 200 + null，不是故障', () => {
  it('未登录 GET session 返回 200 且正文为字面量 null', async () => {
    const { handlers } = handlerWith()
    const res = await handlers.GET(new NextRequest('http://localhost/api/auth/session'))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('null')
  })

  it('GET csrf 返回 200 且带 csrfToken（登录链路可用）', async () => {
    const { handlers } = handlerWith()
    const res = await handlers.GET(new NextRequest('http://localhost/api/auth/csrf'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { csrfToken?: unknown }
    expect(typeof body.csrfToken).toBe('string')
    expect((body.csrfToken as string).length).toBeGreaterThan(0)
  })

  it('负对照：basePath 配错时 session 请求不是 200（本测试能抓到端点缺失）', async () => {
    // Auth.js 对 basePath 之外的路径回 400（路由层无此路由时 Next 回 404）；
    // 两者对客户端探测器都是非 2xx → kind:'http'。断言钉「非 200」这个
    // 契约面，而不是某一种具体错误码。
    const { handlers } = handlerWith('/api/wrong-auth')
    const res = await handlers.GET(new NextRequest('http://localhost/api/auth/session'))
    expect(res.status).not.toBe(200)
    expect(res.status).toBeGreaterThanOrEqual(400)
  })
})
