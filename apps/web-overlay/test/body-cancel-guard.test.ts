import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

// 治慢小步（2026-12-24）：服务端 fetch 错误早退必须 cancel body，
// 否则 socket 不回 undici 连接池，api 5xx 风暴时批量占连接。
// 范式同 storage-adapter.ts 的 res.body?.cancel()。
const FILES = [
  'apps/web-overlay/src/lib/server/hub.ts',
  'apps/web-overlay/src/lib/server/me-overview.ts',
  'apps/web-overlay/src/lib/auth.ts',
  'apps/web-overlay/src/lib/auth-server-session.ts',
]

describe('服务端 fetch 错误早退 cancel body 守卫', () => {
  it('四文件无未 cancel 的 !res.ok / 404 早退', () => {
    const offenders: string[] = []
    for (const file of FILES) {
      const src = readFileSync(file, 'utf8')
      for (const line of src.split('\n')) {
        if (/if \(!res\.ok\) return/.test(line)) offenders.push(`${file}: ${line.trim()}`)
        if (/res\.status === 404\) return/.test(line)) offenders.push(`${file}: ${line.trim()}`)
      }
      expect(src).toContain('res.body?.cancel()')
    }
    expect(offenders).toEqual([])
  })
})
