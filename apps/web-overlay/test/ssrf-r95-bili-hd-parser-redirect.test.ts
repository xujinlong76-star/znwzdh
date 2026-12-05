/**
 * R95 回归（2026-12-05）：B 站高清解析引擎 7 处裸 fetch。
 *
 * 修复：7 处 fetchImpl 调用统一加 redirect:'manual'（302 按失败降级，
 * 不跟随到任意重定向目标）；7 处 res.json() 全量解析改走 readCappedJson
 *（512 KiB 有界读，超限抛错、由引擎 failover 换下一引擎）。
 * access_key 以 query 发给第三方是既有设计，不动。
 *
 * 未改走 safeFetch 的原因（见修复笔记）：引擎函数以 fetchImpl: typeof fetch
 * 可注入，测试与 video-harvester 的 mock 缝都依赖它；safeFetch 返回
 * {ok, status, body: Uint8Array} 而非 Response，7 处响应处理全得重写且
 * 断 mock 缝。首跳 host 全是写死常量，manual + 有界读已堵住重定向面。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  HD_PARSER_MAX_JSON_BYTES,
  clearBilibiliHdStreamCache,
  parseBilibiliWithMir6,
  parseBilibiliWithNativeHtml5,
  parseBilibiliWithXingzhige,
} from '../src/lib/video-bilibili-hd-parser'

const HERE = dirname(fileURLToPath(import.meta.url))
const OVERLAY = resolve(HERE, '..')

/** 去注释：负向断言不能被注释里的旧写法「匹配上」 */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const PARSER_SRC = codeOnly(
  readFileSync(resolve(OVERLAY, 'src/lib/video-bilibili-hd-parser.ts'), 'utf8'),
)

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

afterEach(() => {
  clearBilibiliHdStreamCache()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('R95：7 处引擎 fetch 全部 redirect manual + 有界读（源码级）', () => {
  it('7 处 fetchImpl 调用与 7 处 redirect manual 一一对应', () => {
    // fetchImpl 引用共 20 处（参数声明/透传/默认值在内）；真正出站调用 7 处
    expect(count(PARSER_SRC, 'await fetchImpl(')).toBe(7)
    expect(count(PARSER_SRC, "redirect: 'manual'")).toBe(7)
  })

  it('7 处 res.json() 全量解析已全部改走有界读', () => {
    expect(count(PARSER_SRC, 'readCappedJson(')).toBe(7) // 7 处调用（定义行是 readCappedJson<T...>，不含括号）
    expect(PARSER_SRC).not.toContain('await viewRes.json()')
    expect(PARSER_SRC).not.toContain('await res.json()')
    expect(PARSER_SRC).not.toContain('await playRes.json()')
    expect(HD_PARSER_MAX_JSON_BYTES).toBe(512 * 1024)
  })
})

const VIEW_OK = {
  code: 0,
  data: {
    bvid: 'BV1MmUSB5Efw',
    aid: 115609228544903,
    cid: 34249113943,
    title: 't',
    desc: '',
    pic: 'https://i2.hdslb.com/bfs/archive/pic.jpg',
    pages: [{ page: 1, cid: 34249113943 }],
    owner: { name: 'u' },
    stat: { view: 1 },
  },
}
const PLAYURL_OK = {
  code: 0,
  data: {
    durl: [{ url: 'https://upos-sz-mirrorhw.bilivideo.com/upgcxcode/test.mp4' }],
    quality: 80,
  },
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status })
}

describe('R95：302 不跟随（行为级，mock fetchImpl）', () => {
  it('星之阁 302：不跟随、抛错，且 Location 目标一次都没被请求', async () => {
    const seen: Array<{ url: string; redirect: unknown }> = []
    const mockFetch: typeof fetch = (async (input, init) => {
      seen.push({ url: String(input), redirect: (init as RequestInit)?.redirect })
      return new Response('', {
        status: 302,
        headers: { Location: 'https://evil.example.com/steal' },
      })
    }) as unknown as typeof fetch
    await expect(
      parseBilibiliWithXingzhige({ bvid: 'BV1MmUSB5Efw' }, mockFetch),
    ).rejects.toThrow(/HTTP 302/)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.redirect).toBe('manual')
    expect(seen[0]?.url).toContain('api.xingzhige.com')
    expect(seen.map((s) => s.url).join('|')).not.toContain('evil.example.com')
  })

  it('米人 302：同样不跟随、抛错', async () => {
    const seen: Array<{ redirect: unknown }> = []
    const mockFetch: typeof fetch = (async (_input, init) => {
      seen.push({ redirect: (init as RequestInit)?.redirect })
      return new Response('', {
        status: 302,
        headers: { Location: 'https://evil.example.com/steal' },
      })
    }) as unknown as typeof fetch
    await expect(
      parseBilibiliWithMir6({ bvid: 'BV1MmUSB5Efw' }, mockFetch),
    ).rejects.toThrow(/HTTP 302/)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.redirect).toBe('manual')
  })

  it('官方 playurl 302：view 正常、playurl 302 时抛错且两次调用都带 manual', async () => {
    const redirects: unknown[] = []
    const mockFetch: typeof fetch = (async (input, init) => {
      redirects.push((init as RequestInit)?.redirect)
      if (String(input).includes('/x/web-interface/view')) return jsonResponse(VIEW_OK)
      return new Response('', {
        status: 302,
        headers: { Location: 'https://evil.example.com/steal' },
      })
    }) as unknown as typeof fetch
    await expect(
      parseBilibiliWithNativeHtml5({ bvid: 'BV1MmUSB5Efw' }, mockFetch),
    ).rejects.toThrow(/HTTP 302/)
    expect(redirects).toEqual(['manual', 'manual'])
  })
})

describe('R95：超大响应体被拒绝（行为级，mock fetchImpl）', () => {
  it('playurl 返回 >512 KiB 体：抛「响应体过大」，不进 JSON 解析', async () => {
    const big = JSON.stringify({
      ...PLAYURL_OK,
      pad: 'x'.repeat(600 * 1024),
    })
    const mockFetch: typeof fetch = (async (input, init) => {
      expect((init as RequestInit)?.redirect).toBe('manual')
      if (String(input).includes('/x/web-interface/view')) return jsonResponse(VIEW_OK)
      return new Response(big, { status: 200 })
    }) as unknown as typeof fetch
    await expect(
      parseBilibiliWithNativeHtml5({ bvid: 'BV1MmUSB5Efw' }, mockFetch),
    ).rejects.toThrow(/响应体过大/)
  })

  it('正向对照：正常小体仍能解析成功（有界读没把正常通道打断）', async () => {
    const mockFetch: typeof fetch = (async (input) => {
      if (String(input).includes('/x/web-interface/view')) return jsonResponse(VIEW_OK)
      return jsonResponse(PLAYURL_OK)
    }) as unknown as typeof fetch
    const result = await parseBilibiliWithNativeHtml5({ bvid: 'BV1MmUSB5Efw' }, mockFetch)
    expect(result.ok).toBe(true)
    expect(result.streamUrl).toBe('https://upos-sz-mirrorhw.bilivideo.com/upgcxcode/test.mp4')
  })
})
