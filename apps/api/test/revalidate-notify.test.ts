/**
 * 中枢写后刷新通知的单测（2026-12-14，/videos 数据错位事故的后半段）。
 *
 * 事故：抓取/CLI 写入的 videos 文档绕过了 web 自己的 revalidatePath，
 * 页面长期停在构建期基线。本模块负责补上这条通知链，测试守四件事：
 *  ① 未配置密钥时静默跳过、绝不发起请求；
 *  ② 配了密钥就按约定打 POST（头、体、URL 都要对）；
 *  ③ web 侧非 2xx 只返回 false，不抛错；
 *  ④ 网络异常/超时同样只返回 false —— 通知失败不能影响写入。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  notifyWebRevalidate,
  resolveRevalidateUrl,
} from '../src/revalidate-notify.ts'

const SECRET = 'test-revalidate-secret'
const ORIGINAL_ENV = { ...process.env }

function jsonResponse(status: number) {
  return new Response(JSON.stringify({ ok: status < 400 }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('revalidate-notify', () => {
  beforeEach(() => {
    delete process.env.NAVHUB_REVALIDATE_SECRET
    delete process.env.NAVHUB_REVALIDATE_URL
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
    vi.restoreAllMocks()
  })

  afterAll(() => {
    vi.resetModules()
  })

  it('未配置密钥时静默跳过，不发起任何请求', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchImpl = vi.fn()
    const ok = await notifyWebRevalidate({ paths: ['/videos'], reason: '单测' }, fetchImpl as unknown as typeof fetch)
    expect(ok).toBe(false)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('配了密钥按约定打 POST：URL、密钥头、paths/tags 体都要对', async () => {
    process.env.NAVHUB_REVALIDATE_SECRET = SECRET
    const fetchImpl = vi.fn(async () => jsonResponse(200))
    const ok = await notifyWebRevalidate(
      { paths: ['/videos'], tags: ['navhub-hub'], reason: '单测' },
      fetchImpl as unknown as typeof fetch,
    )
    expect(ok).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:3000/api/revalidate')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['x-revalidate-secret']).toBe(SECRET)
    expect(JSON.parse(String(init.body))).toEqual({ paths: ['/videos'], tags: ['navhub-hub'] })
  })

  it('NAVHUB_REVALIDATE_URL 可覆盖默认入口', async () => {
    process.env.NAVHUB_REVALIDATE_SECRET = SECRET
    process.env.NAVHUB_REVALIDATE_URL = 'http://10.0.0.2:3000/api/revalidate'
    expect(resolveRevalidateUrl()).toBe('http://10.0.0.2:3000/api/revalidate')
    const fetchImpl = vi.fn(async () => jsonResponse(200))
    await notifyWebRevalidate({ reason: '单测' }, fetchImpl as unknown as typeof fetch)
    expect((fetchImpl.mock.calls[0] as unknown as [string])[0]).toBe('http://10.0.0.2:3000/api/revalidate')
  })

  it('web 返回非 2xx 只返回 false，不抛错', async () => {
    process.env.NAVHUB_REVALIDATE_SECRET = SECRET
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchImpl = vi.fn(async () => jsonResponse(401))
    await expect(
      notifyWebRevalidate({ reason: '单测' }, fetchImpl as unknown as typeof fetch),
    ).resolves.toBe(false)
  })

  it('网络异常同样只返回 false（通知失败不影响写入）', async () => {
    process.env.NAVHUB_REVALIDATE_SECRET = SECRET
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })
    await expect(
      notifyWebRevalidate({ reason: '单测' }, fetchImpl as unknown as typeof fetch),
    ).resolves.toBe(false)
  })
})