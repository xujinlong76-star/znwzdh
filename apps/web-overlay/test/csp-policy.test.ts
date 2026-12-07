/**
 * CSP nonce 策略构建器（§6.1 nonce 路线）。
 *
 * 守卫意图：
 *  - nonce 模式的 script-src 必须去掉 'unsafe-inline'（否则 nonce 形同虚设，
 *    注入的内联脚本照样能跑）；
 *  - 不得带 'strict-dynamic'：2026-12-07 enforce 实测证伪——PPR 预渲染
 *    静态壳的框架 chunk 脚本拿不到每请求 nonce，strict-dynamic 使 'self'
 *    对脚本失效，全站 chunk 被拦、水合失效（collect-prod-enforce2/3）。
 *    同源 chunk 靠 'self' 放行，内联脚本靠 nonce+哈希，两者缺一不可；
 *  - 除 script-src 外，其余指令与构建期策略逐字一致（观察/拦截同一套策略，
 *    只差脚本信任机制）；
 *  - 档位解析与 next.config.js 同口径：off > enforce > report-only(默认)，
 *    nonce 开关独立于档位。
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { buildCspDirectives, buildCspHeaderValue, resolveCspMode } from '../src/lib/csp-policy'
import { PREPAINT_SCRIPT_HASHES } from '../src/lib/csp-script-hashes'
import { buildThemePrepaintScript } from '../src/lib/theme-bootstrap'
import { DENSITY_PREPAINT_SCRIPT } from '../src/lib/density-bootstrap'
import { FONT_SIZE_PREPAINT_SCRIPT } from '../src/lib/font-size'
import { ELDER_MODE_PREPAINT_SCRIPT } from '../src/lib/elder-mode'
import { HIGH_CONTRAST_PREPAINT_SCRIPT } from '../src/lib/high-contrast'
import { PLUGIN_SHIELD_SCRIPT } from '../src/lib/plugin-shield-script'

function directive(csp: string, name: string): string {
  return (
    csp
      .split(';')
      .map((d) => d.trim())
      .find((d) => d === name || d.startsWith(name + ' ')) ?? ''
  )
}

describe('CSP nonce 策略构建', () => {
  it('nonce 模式 script-src：self + nonce + 预绘哈希，无 strict-dynamic、无 unsafe-inline', () => {
    const csp = buildCspDirectives('testnonce123')
    const scriptSrc = directive(csp, 'script-src')
    expect(scriptSrc).toContain("'self'")
    expect(scriptSrc).toContain("'nonce-testnonce123'")
    // strict-dynamic 与 PPR 静态壳不兼容（enforce 实测 298 次 chunk 拦截），
    // 断言按新行为改写：禁止回归 strict-dynamic，理由见 csp-policy.ts 头注释。
    expect(scriptSrc).not.toContain("'strict-dynamic'")
    expect(scriptSrc).not.toContain("'unsafe-inline'")
    expect(scriptSrc).not.toContain('unsafe-eval')
  })

  it('nonce 模式保留 GA 精确域名（外链脚本靠精确域名放行）', () => {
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

describe('首屏预绘脚本哈希白名单（nonce 档静态壳放行）', () => {
  const sha256 = (s: string) => 'sha256-' + createHash('sha256').update(s, 'utf8').digest('base64')

  it('哈希常量与源码脚本逐项一致（改脚本漏改哈希先红）', () => {
    const computed = [
      sha256(buildThemePrepaintScript('light')),
      sha256(buildThemePrepaintScript('dark')),
      sha256(buildThemePrepaintScript('system')),
      sha256(DENSITY_PREPAINT_SCRIPT),
      sha256(FONT_SIZE_PREPAINT_SCRIPT),
      sha256(ELDER_MODE_PREPAINT_SCRIPT),
      sha256(HIGH_CONTRAST_PREPAINT_SCRIPT),
      sha256(PLUGIN_SHIELD_SCRIPT),
    ]
    expect([...PREPAINT_SCRIPT_HASHES]).toEqual(computed)
  })

  it('nonce 档 script-src 含全部预绘哈希；非 nonce 档不含（unsafe-inline 已覆盖）', () => {
    const nonceSrc = directive(buildCspDirectives('n'), 'script-src')
    for (const hash of PREPAINT_SCRIPT_HASHES) {
      expect(nonceSrc).toContain(`'${hash}'`)
    }
    expect(directive(buildCspDirectives(), 'script-src')).not.toContain('sha256-')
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
