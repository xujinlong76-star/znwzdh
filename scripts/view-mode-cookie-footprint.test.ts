import { beforeAll, expect, it } from 'vitest'
import { build } from 'esbuild'
import { resolve } from 'node:path'

let bytes: number
let cookie: {
  parseViewModeCookie: (raw?: string | null) => string | null
  serializeViewModeCookie: (mode: string) => string
}

beforeAll(async () => {
  const result = await build({
    entryPoints: [resolve('apps/web-overlay/src/lib/modular/view-mode-cookie.ts')],
    bundle: true, write: false, minify: true, platform: 'browser', format: 'iife', globalName: 'cookieContract',
  })
  const source = result.outputFiles[0].text
  bytes = Buffer.byteLength(source)
  cookie = new Function(`${source};return cookieContract`)()
})

it('模式 Cookie 浏览器包保持 ≤2KiB，不能拉入整份展示注册表', () => {
  expect(bytes).toBeLessThanOrEqual(2048)
})

it('精简后的浏览器包仍严格校验模式并兼容历史别名', () => {
  expect(cookie.parseViewModeCookie('glass-dock')).toBe('glass-dock')
  expect(cookie.parseViewModeCookie(' mini-chip ')).toBe('minimal')
  expect(cookie.parseViewModeCookie('%6cist')).toBe('list')
  for (const raw of [null, undefined, '', '%', 'constructor', 'not-a-mode']) {
    expect(cookie.parseViewModeCookie(raw)).toBeNull()
  }
  expect(cookie.serializeViewModeCookie('mini-chip')).toBe('nav_view_mode=minimal; Path=/; Max-Age=31536000; SameSite=Lax')
  expect(cookie.serializeViewModeCookie('unknown')).toBe('nav_view_mode=standard; Path=/; Max-Age=31536000; SameSite=Lax')
})
