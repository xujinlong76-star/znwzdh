import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { isBlockedIp as aiBlockedIp } from '../packages/ai/src/ssrf.ts'
import { isBlockedIp as webBlockedIp } from '../apps/web-overlay/src/lib/ssrf-guard.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')
// 剥注释后断言：注释里也写了 guardedFetch 等词，不剥的话断言可能靠注释假绿
// （check-comment-only-assertions 棘轮）；剥后断言只认真实代码。
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
const readCode = (rel) => stripComments(read(rel))

/**
 * SSRF 三处实现一致性回归（深度扫描 2026-12-07 SEC-04/SEC-05/SEC-10/SEC-11）。
 *
 * 规范口径只有两份：packages/ai 与 apps/web-overlay（两者行为一致由
 * apps/web-overlay/test/ssrf-parity.test.ts 钉死）。第三份手写判定
 * （scripts/screenshot-capture.mjs）已删除，改为 import 规范实现；
 * 自愈脚本探活已改走 guardedFetch。本文件钉死「不再漂移」：
 *  - 七个绕过向量（含 AS112 与 local-use NAT64）在两份规范实现里都必须拦截；
 *  - 两份脚本不得再出现手写判定 / 裸 fetch 跟随重定向 / 无界整读；
 *  - Taps 创建的 DNS 解析后判定与截图采集的远端 IP 比对必须在位。
 */
const BYPASS_VECTORS = [
  '::ffff:7f00:1',
  '2002:7f00:1::1',
  '2001:0:7f00:1::1',
  '64:ff9b::7f00:1',
  '64:ff9b:1::8.8.8.8',
  '2001:4:112::1',
  '2620:4f:8000::1',
]

describe('SEC-05 绕过向量：两份规范实现都拦截', () => {
  it.each(BYPASS_VECTORS)('%s 被 packages/ai 拦截', (ip) => {
    expect(aiBlockedIp(ip)).toBe(true)
  })

  it.each(BYPASS_VECTORS)('%s 被 web-overlay 拦截', (ip) => {
    expect(webBlockedIp(ip)).toBe(true)
  })
})

describe('SEC-05 截图脚本不再自带手写判定', () => {
  it('import 规范实现，不定义自己的 isBlockedIp', () => {
    const src = readCode('scripts/screenshot-capture.mjs')
    expect(src).toContain('import { isBlockedIp } from "../packages/ai/src/ssrf.ts"')
    expect(src).not.toMatch(/function isBlockedIp\s*\(/)
  })
})

describe('SEC-04 自愈脚本探活走 guardedFetch', () => {
  it('不用裸 fetch 跟随重定向，不无界整读响应体', () => {
    const selfHealingSrc = readCode('scripts/self-healing-agent.mjs')
    expect(selfHealingSrc).toContain('guardedFetch')
    expect(selfHealingSrc).toContain('import { guardedFetch, SsrfBlockedError } from "../packages/ai/src/ssrf.ts"')
    expect(selfHealingSrc).not.toContain('redirect: "follow"')
    expect(selfHealingSrc).not.toContain('resp.text()')
    expect(selfHealingSrc).toContain('maxBytes: 256 * 1024')
  })
})

describe('SEC-10 Taps 创建做 DNS 解析后判定', () => {
  it('p5-shortlinks-and-taps.ts 调用 resolveAndCheck', () => {
    const tapsSrc = readCode('apps/api/src/routes/plugins/p5-shortlinks-and-taps.ts')
    expect(tapsSrc).toContain('resolveAndCheck(parsedUrl')
    expect(tapsSrc).toContain('SsrfBlockedError } from "@navhub/ai"')
  })

  it('只有解析到受保护地址才拒绝，DNS 失败不拦截（取数侧 guardedFetch 仍兜底）', () => {
    const tapsSrc = readCode('apps/api/src/routes/plugins/p5-shortlinks-and-taps.ts')
    expect(tapsSrc).toContain('err.reason === "blocked-ip"')
  })
})

describe('SEC-11 截图采集比对实际远端 IP', () => {
  it('规范 .ts 版与 .mjs 脚本都启用 Network 域并核对 remoteIPAddress', () => {
    for (const rel of ['apps/api/src/screenshot-capture.ts', 'scripts/screenshot-capture.mjs']) {
      const src = readCode(rel)
      expect(src).toContain('Network.enable')
      expect(src).toContain('remoteIPAddress')
      expect(src).toContain('verifyObservedRemoteIps')
    }
  })
})
