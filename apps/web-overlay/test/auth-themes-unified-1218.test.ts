/**
 * 登录态分裂 + themes 上游守卫（2026-12-18 人工测试）。
 *
 * 现象：/me、/me/account 已登录，/favorites、/me/history、/me/settings
 * 显示匿名；/me/settings 主题区报上游不可达且露出 127.0.0.1:8787。
 *
 * 根因钉子（本文件逐条证伪旧实现）：
 *  1. 上游地址两套 env 家族：auth 族只认 STORAGE/API_BASE_URL，hub 族只认
 *     STORAGE/API_URL/NEXT_PUBLIC_API_URL，且空串不跳过——生产只配其中
 *     一套（或留空串）时另一族回落本机 8787，页面间登录态/主题分裂。
 *  2. 客户端会话探测走 better-auth get-session（不带 provider），服务端
 *     走 auth-nh/session（带 provider+治理）——canonical 身份不一致，
 *     SessionSync 每页重同步，同步一失败就按匿名广播且不再重试。
 *  3. 探测一次失败（上游慢/抖动）即落匿名，无重试；favorites/history
 *     只认 SessionSync 的一次性结果，SPA 内永不自愈。
 *  4. hub 错误文案原样透传服务端 message，内网地址随 UI 外露。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { GET } from '../src/app/api/auth/[...nextauth]/route'
import { hubBaseUrl } from '../src/lib/hub-base-url'
import { hubServerMessage } from '../src/lib/navhub-api/core'
import { probeClientSession } from '../src/lib/client-session'

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
})

function ctx(...segments: string[]) {
  return { params: Promise.resolve({ nextauth: segments }) }
}

describe('上游地址统一解析（hub-base-url）', () => {
  it('空串 env 跳过，不把空串当上游地址', () => {
    expect(
      hubBaseUrl({ NAVHUB_STORAGE_BASE_URL: '', NAVHUB_API_BASE_URL: 'http://hub.internal:9000/' }),
    ).toBe('http://hub.internal:9000')
  })
  it('auth 族与 hub 族的变量名都认（任一生产配置都通）', () => {
    expect(hubBaseUrl({ NAVHUB_API_BASE_URL: 'http://a:1' })).toBe('http://a:1')
    expect(hubBaseUrl({ NAVHUB_API_URL: 'http://b:2' })).toBe('http://b:2')
    expect(hubBaseUrl({ NEXT_PUBLIC_API_URL: 'http://c:3' })).toBe('http://c:3')
  })
  it('优先级 STORAGE > API_BASE_URL > API_URL > NEXT_PUBLIC，缺省本机', () => {
    expect(
      hubBaseUrl({
        NAVHUB_STORAGE_BASE_URL: 'http://s:1',
        NAVHUB_API_BASE_URL: 'http://a:1',
        NAVHUB_API_URL: 'http://b:2',
      }),
    ).toBe('http://s:1')
    expect(hubBaseUrl({})).toBe('http://127.0.0.1:8787')
  })
  it('src 内不再有第二份 env 回落链（只许 hub-base-url 一处）', () => {
    const root = join(__dirname, '..', 'src')
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name)
        if (entry.isDirectory()) walk(p)
        else if (/\.(ts|tsx)$/.test(entry.name) && !p.endsWith('hub-base-url.ts')) {
          const text = readFileSync(p, 'utf8')
          if (/process\.env\.NAVHUB_(STORAGE_BASE_URL|API_BASE_URL|API_URL)/.test(text)) {
            offenders.push(p.slice(root.length + 1))
          }
        }
      }
    }
    walk(root)
    expect(offenders).toEqual([])
  })
})

describe('客户端会话与服务端同源（auth-nh/session）', () => {
  it('已登录：带 provider 的白名单形状，治理字段不外露', async () => {
    const seen: string[] = []
    globalThis.fetch = (async (input: unknown) => {
      seen.push(String(input instanceof URL ? input.href : input))
      return new Response(
        JSON.stringify({
          userId: 'u-uuid',
          email: 'u@example.com',
          name: '测试用户',
          provider: 'credential',
          sid: 'secret-sid',
          issuedAt: 1,
          passwordVersion: 3,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof fetch
    const res = await GET(new NextRequest('http://localhost/api/auth/session'), ctx('session'))
    expect(res.status).toBe(200)
    const body = (await res.json()) as { user: Record<string, unknown> }
    expect(body.user).toEqual({
      id: 'u-uuid',
      name: '测试用户',
      email: 'u@example.com',
      provider: 'credential',
    })
    expect(seen[0]).toContain('/api/auth-nh/session')
  })

  it('未登录：auth-nh 401 转 200 + null（匿名是正常回答，不是故障）', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: '未授权' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch
    const res = await GET(new NextRequest('http://localhost/api/auth/session'), ctx('session'))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('null')
  })
})

describe('会话探测失败重试一次（上游抖动不落匿名）', () => {
  it('首次 503、重试 200 带用户 → ok', async () => {
    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      if (calls === 1) return new Response('{}', { status: 503 })
      return new Response(JSON.stringify({ user: { id: 'u1', provider: 'credential' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    const probe = await probeClientSession()
    expect(calls).toBe(2)
    expect(probe.kind).toBe('ok')
    if (probe.kind === 'ok') expect(probe.session.user?.id).toBe('u1')
  })
})

describe('hub 错误文案不外露内网地址', () => {
  it('服务端 message 含 127.0.0.1:8787 时换通用文案', async () => {
    const res = new Response(
      JSON.stringify({ message: 'API upstream unreachable 127.0.0.1:8787/api/themes' }),
      { status: 500, headers: { 'content-type': 'application/json' } },
    )
    const detail = await hubServerMessage(res)
    expect(detail.message ?? '').not.toContain('127.0.0.1')
    expect(detail.message ?? '').not.toContain('8787')
    expect(detail.message).toBeTruthy()
  })
  it('正常人话 message 原样保留', async () => {
    const res = new Response(JSON.stringify({ message: '缺少用户身份标识' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })
    expect((await hubServerMessage(res)).message).toBe('缺少用户身份标识')
  })
})
