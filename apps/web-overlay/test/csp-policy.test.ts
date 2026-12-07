/**
 * CSP nonce 策略构建器（§6.1 nonce 路线）。
 *
 * 守卫意图：
 *  - nonce 模式的 script-src 必须去掉 'unsafe-inline'（否则 nonce 形同虚设，
 *    注入的内联脚本照样能跑）；
 *  - 必须带 'strict-dynamic'（Next 动态插入的 chunk 脚本靠信任传播放行，
 *    否则水合后懒加载的脚本会被拦）；
 *  - 除 script-src 外，其余指令与构建期策略逐字一致（观察/拦截同一套策略，
 *    只差脚本信任机制）；
 *  - 档位解析与 next.config.js 同口径：off > enforce > report-only(默认)，
 *    nonce 开关独立于档位。
 */
import { describe, expect, it } from 'vitest'
import { buildCspDirectives, buildCspHeaderValue, resolveCspMode } from '../src/lib/csp-policy'

function directive(csp: string, name: string): string {
  return (
    csp
      .split(';')
      .map((d) => d.trim())
      .find((d) => d === name || d.startsWith(name + ' ')) ?? ''
  )
}

describe('CSP nonce 策略构建', () => {
  it('nonce 模式 script-src：nonce + strict-dynamic，且无 unsafe-inline', () => {
    const csp = buildCspDirectives('testnonce123')
    const scriptSrc = directive(csp, 'script-src')
    expect(scriptSrc).toContain("'nonce-testnonce123'")
    expect(scriptSrc).toContain("'strict-dynamic'")
    expect(scriptSrc).not.toContain("'unsafe-inline'")
    expect(scriptSrc).not.toContain('unsafe-eval')
  })

  it('nonce 模式保留 GA 精确域名作旧浏览器回落（strict-dynamic 下被忽略但无害）', () => {
    const csp = buildCspDirectives('n')
    expect(directive(csp, 'script-src')).toContain('https://www.googletagmanager.com')
  })

  it('无 nonce 时与构建期策略一致（unsafe-inline 过渡档）', () => {
    const csp = buildCspDirectives()
    expect(directive(csp, 'script-src')).toContain("'unsafe-inline'")
    expect(directive(csp, 'script-src')).not.toContain('strict-dynamic')
  })

  it('nonce 与非 nonce 两档除 script-src 外逐字一致', () => {
    const strip = (csp: string) =>
      csp
        .split(';')
        .map((d) => d.trim())
        .filter((d) => !d.startsWith('script-src'))
        .join('; ')
    expect(strip(buildCspDirectives('abc'))).toBe(strip(buildCspDirectives()))
  })

  it('完整头值追加 report-uri 与 report-to', () => {
    const value = buildCspHeaderValue({ nonce: 'x', reportUri: '/api/csp-report' })
    expect(value).toContain('report-uri /api/csp-report')
    expect(value).toContain('report-to csp-endpoint')
  })

  it('PostHog 自定义端点进入 connect-src（非法值回落默认端点）', () => {
    const custom = buildCspDirectives(undefined, { posthogHost: 'https://eu.i.posthog.com/' })
    expect(directive(custom, 'connect-src')).toContain('https://eu.i.posthog.com')
    const bad = buildCspDirectives(undefined, { posthogHost: 'javascript:alert(1)' })
    expect(directive(bad, 'connect-src')).toContain('https://us.i.posthog.com')
    expect(bad).not.toContain('javascript:')
  })
})

describe('CSP 档位解析（proxy 运行时口径）', () => {
  it('默认 report-only；NAVHUB_CSP=1 enforce；off 全关', () => {
    expect(resolveCspMode({})).toBe('report-only')
    expect(resolveCspMode({ NAVHUB_CSP: '1' })).toBe('enforce')
    expect(resolveCspMode({ NAVHUB_CSP: 'off' })).toBe('off')
    expect(resolveCspMode({ NAVHUB_CSP: 'off', NAVHUB_CSP_REPORT_ONLY: '1' })).toBe('off')
    expect(resolveCspMode({ NAVHUB_CSP_REPORT_ONLY: '0' })).toBe('off')
    // enforce 优先于 report-only（与 next.config.js 同口径）
    expect(resolveCspMode({ NAVHUB_CSP: '1', NAVHUB_CSP_REPORT_ONLY: '1' })).toBe('enforce')
  })
})
