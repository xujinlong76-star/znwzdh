/**
 * CSP nonce 读写两侧小库的真实行为：
 *  - 服务端 getCspNonce：只在 nonce 档读 x-nonce 请求头；关档时不碰
 *    headers()（动态 API 会把调用方拖入动态渲染，静态壳必须不受影响）；
 *  - 客户端 readCspNonceFromMeta：读 layout 渲染的 meta，无 document /
 *    无 meta / 空值一律 undefined（沙盒回退改造前行为）；
 *  - injectNonceIntoSrcDoc：给 srcdoc 的 <script> 补 nonce，已有 nonce
 *    的不重复注入，无 nonce 时原样返回；
 *  - useCspNonce：SSR 首帧无 document 返回 undefined，meta 在场时
 *    渲染期即取到值（水合补挂的依据）。
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

// mock 卫生（mock-hygiene 守卫）：跨模块 vi.mock('next/headers') 的模块缓存
// 须在文件结束时清掉，防 isolate:false 下跨文件驻留
afterAll(() => {
  vi.resetModules()
})
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { injectNonceIntoSrcDoc, readCspNonceFromMeta } from '../src/lib/csp-nonce-client'
import { useCspNonce } from '../src/lib/csp-nonce-hook'

const headersMock = vi.hoisted(() => vi.fn())

vi.mock('next/headers', () => ({
  headers: headersMock,
}))

import { getCspNonce } from '../src/lib/csp-nonce'

function stubMetaDocument(content: string | null): void {
  vi.stubGlobal('document', {
    querySelector: (selector: string) => {
      if (selector !== 'meta[name="csp-nonce"]') return null
      if (content === null) return null
      return { getAttribute: (name: string) => (name === 'content' ? content : null) }
    },
  })
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  headersMock.mockReset()
})

describe('getCspNonce（服务端）', () => {
  it('nonce 档：返回 x-nonce 请求头的值', async () => {
    headersMock.mockResolvedValue(new Headers({ 'x-nonce': 'abc123nonce' }))
    await expect(getCspNonce()).resolves.toBe('abc123nonce')
    expect(headersMock).toHaveBeenCalledTimes(1)
  })

  it('nonce 档但请求头缺失/为空：返回 undefined', async () => {
    headersMock.mockResolvedValue(new Headers())
    await expect(getCspNonce()).resolves.toBeUndefined()
    headersMock.mockResolvedValue(new Headers({ 'x-nonce': '' }))
    await expect(getCspNonce()).resolves.toBeUndefined()
  })

  it('NAVHUB_CSP_NONCE=0：不读 headers() 直接返回 undefined（静态壳不被动态 API 拖住）', async () => {
    vi.stubEnv('NAVHUB_CSP_NONCE', '0')
    await expect(getCspNonce()).resolves.toBeUndefined()
    expect(headersMock).not.toHaveBeenCalled()
  })
})

describe('readCspNonceFromMeta（客户端）', () => {
  it('无 document（SSR）：返回 undefined', () => {
    expect(readCspNonceFromMeta()).toBeUndefined()
  })

  it('meta 在场：返回其 content', () => {
    stubMetaDocument('metanonce42')
    expect(readCspNonceFromMeta()).toBe('metanonce42')
  })

  it('meta 缺失或 content 为空：返回 undefined', () => {
    stubMetaDocument(null)
    expect(readCspNonceFromMeta()).toBeUndefined()
    stubMetaDocument('')
    expect(readCspNonceFromMeta()).toBeUndefined()
  })
})

describe('injectNonceIntoSrcDoc', () => {
  it('无 nonce：原样返回', () => {
    const html = '<script>console.log(1)</script>'
    expect(injectNonceIntoSrcDoc(html, undefined)).toBe(html)
  })

  it('给每个无 nonce 的 <script> 注入 nonce', () => {
    const html = '<script>a()</script><p>x</p><script src="b.js"></script>'
    const out = injectNonceIntoSrcDoc(html, 'n0nce')
    expect(out).toContain('<script nonce="n0nce">a()</script>')
    expect(out).toContain('<script nonce="n0nce" src="b.js"></script>')
  })

  it('已有 nonce 的 script 不重复注入', () => {
    const html = '<script nonce="old">a()</script><script>b()</script>'
    const out = injectNonceIntoSrcDoc(html, 'new')
    expect(out).toContain('<script nonce="old">a()</script>')
    expect(out).toContain('<script nonce="new">b()</script>')
    expect(out).not.toContain('nonce="new" nonce=')
  })

  it('大小写不敏感地识别 <SCRIPT>', () => {
    expect(injectNonceIntoSrcDoc('<SCRIPT>a()</SCRIPT>', 'zz')).toContain('nonce="zz"')
  })

  it('无 script 标签时不改动文档', () => {
    const html = '<html><body>hi</body></html>'
    expect(injectNonceIntoSrcDoc(html, 'zz')).toBe(html)
  })
})

describe('useCspNonce（客户端 hook）', () => {
  function Probe() {
    const nonce = useCspNonce()
    return createElement('span', null, nonce ?? 'none')
  }

  it('SSR 无 document：渲染 none（不抛错）', () => {
    expect(renderToString(createElement(Probe))).toContain('none')
  })

  it('meta 在场：渲染期取到 nonce', () => {
    stubMetaDocument('hooknonce7')
    expect(renderToString(createElement(Probe))).toContain('hooknonce7')
  })
})
