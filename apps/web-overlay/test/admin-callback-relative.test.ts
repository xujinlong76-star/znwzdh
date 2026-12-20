/**
 * /admin 未登录回跳 callbackUrl 必须只带站内相对路径（2026-12-20）。
 *
 * 线上实测（未登录 GET https://www.58q8.com/admin）：
 *   location: /auth/signin?callbackUrl=https%3A%2F%2Flocalhost%3A3000%2Fadmin
 * 根因是 proxy 的 guardAdmin 直接把 req.url（含内部 origin）塞进 callbackUrl，
 * 把 localhost:3000 暴露给访客，登录完也回不到真实站点。
 *
 * 守卫钉死行为（不看具体写法）：
 *  - 未登录 / AccessDenied 两条分支，callbackUrl 解码后都只有 pathname+search；
 *  - 无论请求来自内部地址还是公网 Host，callbackUrl 都不含 localhost:3000；
 *  - 用户原本要去的路径与查询参数保留，登录后能回到原页。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import proxy from '../src/proxy'

const LOCAL = 'http://localhost:3000'

function req(path: string, base = LOCAL, init?: { cookie?: string }): NextRequest {
  return new NextRequest(new URL(path, base), {
    headers: init?.cookie ? { cookie: init.cookie } : undefined,
  })
}

/** 从 Location 里取出 callbackUrl 参数（Location 可能是相对或绝对 URL）。 */
function callbackOf(location: string | null): string | null {
  if (!location) return null
  return new URL(location, 'https://www.58q8.com').searchParams.get('callbackUrl')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('/admin 未登录回跳 callbackUrl 不暴露 localhost:3000', () => {
  it('未登录：callbackUrl 是相对路径 /admin，不含本机 origin', async () => {
    const res = await proxy(req('/admin'))
    const location = res.headers.get('location')
    expect(location).toContain('/auth/signin')
    expect(callbackOf(location)).toBe('/admin')
    expect(callbackOf(location) ?? '').not.toContain('localhost:3000')
  })

  it('带查询参数访问 /admin 子页：callbackUrl 保留 pathname+search 且仍是相对路径', async () => {
    const res = await proxy(req('/admin/navigation?tab=categories'))
    const callback = callbackOf(res.headers.get('location'))
    expect(callback).toBe('/admin/navigation?tab=categories')
    expect(callback?.startsWith('/')).toBe(true)
    expect(callback ?? '').not.toContain('localhost')
  })

  it('公网 Host 请求：callbackUrl 同样不含内部 origin', async () => {
    const res = await proxy(req('/admin', 'https://www.58q8.com'))
    const callback = callbackOf(res.headers.get('location'))
    expect(callback).toBe('/admin')
    expect(callback ?? '').not.toContain('localhost:3000')
  })

  it('已登录非管理员（AccessDenied）：callbackUrl 同样是相对路径', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ userId: 'u-1', email: 'someone@example.com', name: 'Someone' }),
          { status: 200 },
        ),
      ),
    )
    const res = await proxy(req('/admin', 'https://www.58q8.com', { cookie: 'session=abc' }))
    const location = res.headers.get('location')
    expect(location).toContain('error=AccessDenied')
    expect(callbackOf(location)).toBe('/admin')
    expect(callbackOf(location) ?? '').not.toContain('localhost:3000')
  })
})
