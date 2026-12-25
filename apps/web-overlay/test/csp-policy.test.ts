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
 *  - 档位解析与 next.config.js 同口径：off > enforce(默认) > report-only，
 *    nonce 路线默认开（NAVHUB_CSP_NONCE=0 关），开关独立于档位。
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { buildCspDirectives, buildCspDirectivesForMode, buildCspHeaderValue, cspNonceEnabled, resolveCspMode, sanitizeScriptHashes } from '../src/lib/csp-policy'
import { PREPAINT_SCRIPT_HASHES } from '../src/lib/csp-script-hashes'
import { buildThemePrepaintScript } from '../src/lib/theme-bootstrap'
import { DENSITY_PREPAINT_SCRIPT } from '../src/lib/density-bootstrap'
import { FONT_SIZE_PREPAINT_SCRIPT } from '../src/lib/font-size'
import { ELDER_MODE_PREPAINT_SCRIPT } from '../src/lib/elder-mode'
import { HIGH_CONTRAST_PREPAINT_SCRIPT } from '../src/lib/high-contrast'
import { PLUGIN_SHIELD_SCRIPT } from '../src/lib/plugin-shield-script'
import { HTML_LANG_PREPAINT_SCRIPT } from '../src/lib/html-lang-prepaint'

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
    expect(directive(csp, 'script-src')).toContain('https://zz.bdstatic.com')
  })

  it('无 nonce 时与构建期策略一致（unsafe-inline 过渡档）', () => {
    const csp = buildCspDirectives()
    expect(directive(csp, 'script-src')).toContain("'unsafe-inline'")
    expect(directive(csp, 'script-src')).toContain('https://zz.bdstatic.com')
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

describe('CSP hash 档（首页微缓存填充期实算，规格 5219）', () => {
  const fillHash = 'sha256-' + createHash('sha256').update('self.__next_f.push([])').digest('base64')

  it('hash 档 script-src：self + 预绘哈希 + 填充哈希，无 nonce/unsafe-inline/strict-dynamic', () => {
    const csp = buildCspDirectivesForMode({ kind: 'hash', hashes: [fillHash] })
    const scriptSrc = directive(csp, 'script-src')
    expect(scriptSrc).toContain("'self'")
    expect(scriptSrc).toContain(`'${fillHash}'`)
    for (const hash of PREPAINT_SCRIPT_HASHES) expect(scriptSrc).toContain(`'${hash}'`)
    expect(scriptSrc).not.toContain('nonce-')
    expect(scriptSrc).not.toContain("'unsafe-inline'")
    expect(scriptSrc).not.toContain('strict-dynamic')
    // style 有意保留 unsafe-inline（规格 §1.4，非遗漏）
    expect(directive(csp, 'style-src-attr')).toContain("'unsafe-inline'")
  })

  it('三档除 script-src 外逐字一致（改一处漏改另一处先红）', () => {
    const strip = (csp: string) =>
      csp
        .split(';')
        .map((d) => d.trim())
        .filter((d) => !d.startsWith('script-src'))
        .join('; ')
    const transition = strip(buildCspDirectivesForMode({ kind: 'transition' }))
    expect(strip(buildCspDirectivesForMode({ kind: 'nonce', nonce: 'abc' }))).toBe(transition)
    expect(strip(buildCspDirectivesForMode({ kind: 'hash', hashes: [fillHash] }))).toBe(transition)
  })

  it('hash 清单净化：非法形态剔除防策略注入、去重', () => {
    expect(sanitizeScriptHashes([fillHash, fillHash, "x'; script-src *", 'sha256-short'])).toEqual([
      fillHash,
    ])
    const csp = buildCspDirectivesForMode({ kind: 'hash', hashes: ["x'; script-src *"] })
    expect(csp).not.toContain('script-src *')
  })

  it('buildCspHeaderValue mode 入参走 hash 档', () => {
    const value = buildCspHeaderValue({
      mode: { kind: 'hash', hashes: [fillHash] },
      reportUri: '/api/csp-report',
    })
    expect(directive(value, 'script-src')).toContain(`'${fillHash}'`)
    expect(value).toContain('report-to csp-endpoint')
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
      sha256(HTML_LANG_PREPAINT_SCRIPT),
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
  it('默认 enforce（2026-12-07 拍板）；REPORT_ONLY=1 回观察档；off 全关；dev 默认观察档', () => {
    // 行为变更原因（非凑绿）：旧断言「默认 report-only」是 R22 观察期口径
    // （当时无满足 §6 门槛的观察数据）；§6.1 实施线已补齐证据——nonce 档
    // enforce 实测零拦截（collect-prod-enforce5：11 页全 200、console 0、
    // cspFailures 0）+ report-only 采集零 CSP 违规，William 2026-12-07
    // 拍板切默认 enforce（知晓 nonce 档路由动态化代价）。断言按新行为改写。
    expect(resolveCspMode({})).toBe('enforce')
    expect(resolveCspMode({ NAVHUB_CSP: '1' })).toBe('enforce')
    expect(resolveCspMode({ NAVHUB_CSP_REPORT_ONLY: '1' })).toBe('report-only')
    expect(resolveCspMode({ NAVHUB_CSP: 'off' })).toBe('off')
    expect(resolveCspMode({ NAVHUB_CSP: 'off', NAVHUB_CSP_REPORT_ONLY: '1' })).toBe('off')
    // REPORT_ONLY=0 旧口径为 off（默认观察档时代「关掉 RO」即全关）；默认
    // enforce 后 =0 语义为「明确不要观察档」即 enforce，彻底关闭改用
    // NAVHUB_CSP=off（上一条已覆盖）。
    expect(resolveCspMode({ NAVHUB_CSP_REPORT_ONLY: '0' })).toBe('enforce')
    // enforce 优先于 report-only（与 next.config.js 同口径）
    expect(resolveCspMode({ NAVHUB_CSP: '1', NAVHUB_CSP_REPORT_ONLY: '1' })).toBe('enforce')
    // dev 默认观察档：Next dev HMR 依赖 eval，enforce 会打挂热更新；
    // 显式 NAVHUB_CSP=1 仍可强制 enforce 做 dev 验证。
    expect(resolveCspMode({ NODE_ENV: 'development' })).toBe('report-only')
    expect(resolveCspMode({ NODE_ENV: 'development', NAVHUB_CSP: '1' })).toBe('enforce')
    expect(resolveCspMode({ NODE_ENV: 'production' })).toBe('enforce')
  })

  it('nonce 路线默认开；NAVHUB_CSP_NONCE=0 回构建期路径', () => {
    // 默认开的依据：enforce 的实际 XSS 收益在 nonce 档（构建期档 script-src
    // 仍带 'unsafe-inline' 过渡）；§6.1 enforce 实测证据即 nonce 档产物。
    expect(cspNonceEnabled({})).toBe(true)
    expect(cspNonceEnabled({ NAVHUB_CSP_NONCE: '1' })).toBe(true)
    expect(cspNonceEnabled({ NAVHUB_CSP_NONCE: '0' })).toBe(false)
  })
})
