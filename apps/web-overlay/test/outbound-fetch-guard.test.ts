/**
 * D-06：服务端出站 fetch 必须有超时与有界读。
 *
 * 此前多条服务端出站无超时/无界读：auth 转发无 signal（上游挂起
 * 则请求无限悬挂）、submissions 直连中枢裸 fetch + res.json() 无界、
 * GitHub helper 裸 fetch 带 PAT 无超时且不查 ok 就 .labels.map。
 * 修复后统一走 lib/outbound-fetch（超时 + 有界 JSON 读），
 * alerts webhook 拒绝跟随重定向（3xx 记投递失败）。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { fetchWithTimeout, readJsonLimited } from '../src/lib/outbound-fetch'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = resolve(HERE, '..', 'src')
const API_SRC = resolve(HERE, '..', '..', 'api', 'src')

function read(base: string, rel: string): string {
  return readFileSync(resolve(base, rel), 'utf8')
}

describe('fetchWithTimeout', () => {
  it('给请求带上超时 signal', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }))
    await fetchWithTimeout('https://example.com/x', { method: 'GET' }, 1234)
    const init = spy.mock.calls[0]?.[1] as RequestInit
    expect(init.signal).toBeInstanceOf(AbortSignal)
    spy.mockRestore()
  })

  it('超时后中止（不无限悬挂）', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          ;(init as RequestInit).signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
    )
    await expect(fetchWithTimeout('https://example.com/slow', {}, 20)).rejects.toThrow()
    spy.mockRestore()
  })
})

describe('readJsonLimited', () => {
  it('正常 JSON 解析', async () => {
    const res = new Response(JSON.stringify({ ok: true }), { status: 200 })
    await expect(readJsonLimited(res, 1024)).resolves.toEqual({ ok: true })
  })

  it('超限抛错而非无界读入', async () => {
    const big = 'x'.repeat(5000)
    const res = new Response(JSON.stringify({ data: big }), { status: 200 })
    await expect(readJsonLimited(res, 1024)).rejects.toThrow()
  })

  it('非法 JSON 回 null 不抛', async () => {
    const res = new Response('not-json', { status: 200 })
    await expect(readJsonLimited(res, 1024)).resolves.toBeNull()
  })
})

describe('出站调用点已收敛', () => {
  it('auth 转发带超时', () => {
    const src = read(SRC, 'app/api/auth/[...nextauth]/route.ts')
    expect(src).toContain('fetchWithTimeout')
  })

  it('submissions 两路由无裸 fetch', () => {
    for (const rel of ['app/api/submissions/route.ts', 'app/api/submissions/[number]/route.ts']) {
      const src = read(SRC, rel)
      expect(src, rel).not.toMatch(/await fetch\(/)
      expect(src, rel).toContain('fetchWithTimeout')
    }
  })

  it('GitHub 标签更新先查 ok 再读 labels', () => {
    const src = read(SRC, 'app/api/submissions/[number]/route.ts')
    expect(src).toMatch(/if \(!issueResponse\.ok\)/)
  })

  it('alerts webhook 不跟随重定向', () => {
    const src = read(API_SRC, 'alerts.ts')
    expect(src).toContain("redirect: \"manual\"")
  })
})
