/**
 * 额外服务端 fetch / 代理非 2xx 早退 cancel body 守卫（2026-12-24 单 B）。
 * 与 body-cancel-guard.test.ts 同范式，覆盖漏补的四处服务端入口。
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const CHECKS: Array<{ file: string; needle: string }> = [
  { file: 'apps/web-overlay/src/app/api/search/route.ts', needle: 'res.body?.cancel()' },
  {
    file: 'apps/web-overlay/src/app/api/videos/bili-stream/route.ts',
    needle: 'upstreamRes?.body?.cancel()',
  },
  { file: 'apps/web-overlay/src/lib/session-governance.ts', needle: 'res.body?.cancel()' },
  { file: 'apps/web-overlay/src/lib/server/hub-session-check.ts', needle: 'res.body?.cancel()' },
]

describe('额外服务端非 2xx 早退 cancel body 守卫', () => {
  it('四文件均在非 2xx 早退路径取消响应体', () => {
    for (const { file, needle } of CHECKS) {
      const src = readFileSync(file, 'utf8')
      expect(src, `${file} 缺少 ${needle}`).toContain(needle)
    }
    const sg = readFileSync('apps/web-overlay/src/lib/session-governance.ts', 'utf8')
    expect(sg).not.toMatch(/if \(!res\.ok\) return \{\}/)
  })
})
