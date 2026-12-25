/**
 * CSP sha256 hash 档守卫（2026-12-25 William 点选「CSP 改 hash、开首页
 * 15 秒微缓存」）：per-request nonce 使每份 HTML 独一无二、nginx 微缓存
 * 永不命中；hash 档 script-src 用内容哈希 'sha256-…' 替代 nonce，策略与
 * HTML 逐请求逐字节相同，才有微缓存前提。
 *
 * 守卫意图（先红后绿：本文件在 nonce-only 旧代码上必须失败）：
 *  - hash 档 script-src 无 'nonce-…'、无 'unsafe-inline'（两者任一在场，
 *    hash 档要么不可缓存、要么形同虚设——CSP2+ 浏览器在 hash/nonce
 *    在场时忽略 'unsafe-inline'，混写还会误拦框架内联脚本）；
 *  - 哈希清单覆盖全部已登记内联脚本常量，且与源码常量逐项复算一致
 *    （漏登记/改脚本漏更新 = 脚本被拦，先红不静默）；
 *  - 内联脚本零用户输入：登记脚本是编译期常量，唯一带参的 GA 配置
 *    脚本只接受白名单 GA ID，非法值不生成脚本也不进哈希清单；
 *  - 确定性：同 env 两次构建策略逐字节相同；proxy 两次请求 CSP 头
 *    逐字节相同且不下发 x-nonce（HTML 可缓存性的单元层证据）；
 *  - 逃生门保留：NAVHUB_CSP=off 全关、NAVHUB_CSP_REPORT_ONLY=1 观察档
 *    （hash 档首版建议先 Report-Only，见未覆盖清单）；
 *  - 未覆盖项如实登记不假装全覆盖：Next 框架 flight/$RC 内联脚本内容
 *    随路由与数据变化、无法哈希，hash enforce 下会被拦（2026-12-07
 *    collect-prod-enforce4 实测同型拦截 + React #419），清单必须点名。
 */
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import * as policy from '../src/lib/csp-policy'
import proxy from '../src/proxy'
import { buildThemePrepaintScript } from '../src/lib/theme-bootstrap'
import { DENSITY_PREPAINT_SCRIPT } from '../src/lib/density-bootstrap'
import { FONT_SIZE_PREPAINT_SCRIPT } from '../src/lib/font-size'
import { ELDER_MODE_PREPAINT_SCRIPT } from '../src/lib/elder-mode'
import { HIGH_CONTRAST_PREPAINT_SCRIPT } from '../src/lib/high-contrast'
import { PLUGIN_SHIELD_SCRIPT } from '../src/lib/plugin-shield-script'
import { HTML_LANG_PREPAINT_SCRIPT } from '../src/lib/html-lang-prepaint'
import {
  buildGaConfigScript,
  DEV_SW_CLEANUP_SCRIPT,
  PREPAINT_INLINE_SCRIPTS,
  resolveSafeGaId,
} from '../src/lib/csp-inline-scripts'

const sha256 = (s: string) => 'sha256-' + createHash('sha256').update(s, 'utf8').digest('base64')

function directive(csp: string, name: string): string {
  return (
    csp
      .split(';')
      .map((d) => d.trim())
      .find((d) => d === name || d.startsWith(name + ' ')) ?? ''
  )
}

const PREPAINT_SCRIPTS = [
  buildThemePrepaintScript('light'),
  buildThemePrepaintScript('dark'),
  buildThemePrepaintScript('system'),
  DENSITY_PREPAINT_SCRIPT,
  FONT_SIZE_PREPAINT_SCRIPT,
  ELDER_MODE_PREPAINT_SCRIPT,
  HIGH_CONTRAST_PREPAINT_SCRIPT,
  PLUGIN_SHIELD_SCRIPT,
  HTML_LANG_PREPAINT_SCRIPT,
]

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('CSP hash 档策略构建', () => {
  it('hash 档 script-src：self + 全部预绘哈希，无 nonce、无 unsafe-inline、无 strict-dynamic', () => {
    const csp = policy.buildCspDirectives(undefined, { tier: 'hash' })
    const scriptSrc = directive(csp, 'script-src')
    expect(scriptSrc).toContain("'self'")
    expect(scriptSrc).not.toContain('nonce-')
    expect(scriptSrc).not.toContain("'unsafe-inline'")
    expect(scriptSrc).not.toContain("'strict-dynamic'")
    expect(scriptSrc).not.toContain('unsafe-eval')
    for (const script of PREPAINT_SCRIPTS) {
      expect(scriptSrc).toContain(`'${sha256(script)}'`)
    }
    // 外链精确域名保留（GA/YouTube/百度推送靠域名放行，不加 https: 通配）
    expect(scriptSrc).toContain('https://www.googletagmanager.com')
    expect(scriptSrc).toContain('https://www.youtube.com')
    expect(scriptSrc).toContain('https://zz.bdstatic.com')
    expect(scriptSrc).not.toContain(' https: ')
  })

  it('hash 档确定性：两次构建逐字节相同（微缓存前提）', () => {
    const a = policy.buildCspHeaderValue({ tier: 'hash', reportUri: '/api/csp-report' })
    const b = policy.buildCspHeaderValue({ tier: 'hash', reportUri: '/api/csp-report' })
    expect(a).toBe(b)
    expect(a).not.toContain('nonce-')
  })

  it('hash 档除 script-src 外与其余档逐字一致', () => {
    const strip = (csp: string) =>
      csp
        .split(';')
        .map((d) => d.trim())
        .filter((d) => !d.startsWith('script-src'))
        .join('; ')
    expect(strip(policy.buildCspDirectives(undefined, { tier: 'hash' }))).toBe(
      strip(policy.buildCspDirectives()),
    )
  })

  it('档位开关：NAVHUB_CSP_HASH=1 开 hash 档且关 nonce 路线；默认仍 nonce 档', () => {
    expect(policy.cspHashEnabled({})).toBe(false)
    expect(policy.cspHashEnabled({ NAVHUB_CSP_HASH: '1' })).toBe(true)
    expect(policy.cspHashEnabled({ NAVHUB_CSP_HASH: '0' })).toBe(false)
    // hash 档下 nonce 路线必须关：layout 据 cspNonceEnabled 决定是否
    // connection() 切动态渲染、getCspNonce 是否读 headers()——hash 档
    // 两者都不得发生，HTML 才逐字节可缓存。
    expect(policy.cspNonceEnabled({ NAVHUB_CSP_HASH: '1' })).toBe(false)
    expect(policy.cspNonceEnabled({})).toBe(true)
  })

  it('登记表与预绘常量逐项一致；dev SW 清理脚本哈希在 hash 档内', () => {
    expect([...PREPAINT_INLINE_SCRIPTS]).toEqual(PREPAINT_SCRIPTS)
    const scriptSrc = directive(policy.buildCspDirectives(undefined, { tier: 'hash' }), 'script-src')
    expect(scriptSrc).toContain(`'${sha256(DEV_SW_CLEANUP_SCRIPT)}'`)
  })

  it('GA 配置脚本：白名单 ID 进哈希清单，非法 ID 不生成不放行（零用户输入）', () => {
    expect(resolveSafeGaId('G-ABC123XYZ')).toBe('G-ABC123XYZ')
    expect(resolveSafeGaId("G-X';alert(1)//")).toBeNull()
    expect(resolveSafeGaId('"><script>alert(1)</script>')).toBeNull()
    expect(resolveSafeGaId(undefined)).toBeNull()
    const withGa = directive(
      policy.buildCspDirectives(undefined, { tier: 'hash', gaId: 'G-ABC123XYZ' }),
      'script-src',
    )
    expect(withGa).toContain(`'${sha256(buildGaConfigScript('G-ABC123XYZ'))}'`)
    const withoutGa = directive(policy.buildCspDirectives(undefined, { tier: 'hash' }), 'script-src')
    expect(withoutGa).not.toContain(`'${sha256(buildGaConfigScript('G-ABC123XYZ'))}'`)
    // 哈希个数 = 预绘 9 + dev SW 1（+GA 1），不多不少：漏登记/多放行先红
    expect(withoutGa.match(/'sha256-/g)).toHaveLength(10)
    expect(withGa.match(/'sha256-/g)).toHaveLength(11)
  })

  it('未覆盖项如实登记：框架 flight 内联脚本在清单内点名', () => {
    const uncovered = policy.CSP_HASH_UNCOVERED_INLINE.join('\n')
    expect(uncovered).toMatch(/flight/i)
    expect(policy.CSP_HASH_UNCOVERED_INLINE.length).toBeGreaterThan(0)
  })
})

describe('proxy hash 档下发（NAVHUB_CSP_HASH=1）', () => {
  const req = (path: string) => new NextRequest(new URL(path, 'http://localhost:3000'))

  it('两次请求 CSP 头逐字节相同、无 x-nonce、无 nonce 串', async () => {
    vi.stubEnv('NAVHUB_CSP_HASH', '1')
    const a = await proxy(req('/sites'))
    const b = await proxy(req('/sites'))
    const cspA = a.headers.get('content-security-policy')
    const cspB = b.headers.get('content-security-policy')
    expect(cspA).toBeTruthy()
    expect(cspA).toBe(cspB)
    expect(cspA).not.toContain('nonce-')
    expect(a.headers.get('x-middleware-request-x-nonce')).toBeNull()
    expect(b.headers.get('x-middleware-request-x-nonce')).toBeNull()
    expect(a.headers.get('reporting-endpoints')).toContain('/api/csp-report')
  })

  it('hash + REPORT_ONLY=1：只下发 Report-Only 头（首版观察档逃生门）', async () => {
    vi.stubEnv('NAVHUB_CSP_HASH', '1')
    vi.stubEnv('NAVHUB_CSP_REPORT_ONLY', '1')
    const res = await proxy(req('/sites'))
    expect(res.headers.get('content-security-policy')).toBeNull()
    const ro = res.headers.get('content-security-policy-report-only')
    expect(ro).toBeTruthy()
    expect(ro).not.toContain('nonce-')
    expect(directive(ro ?? '', 'script-src')).toContain('sha256-')
  })

  it('hash + NAVHUB_CSP=off：不下发任何 CSP 头（全关逃生门）', async () => {
    vi.stubEnv('NAVHUB_CSP_HASH', '1')
    vi.stubEnv('NAVHUB_CSP', 'off')
    const res = await proxy(req('/sites'))
    expect(res.headers.get('content-security-policy')).toBeNull()
    expect(res.headers.get('content-security-policy-report-only')).toBeNull()
  })

  it('未开 hash 档时默认行为不变：nonce 档每请求唯一 nonce', async () => {
    const a = await proxy(req('/sites'))
    const b = await proxy(req('/sites'))
    expect(a.headers.get('content-security-policy')).toContain('nonce-')
    expect(a.headers.get('content-security-policy')).not.toBe(
      b.headers.get('content-security-policy'),
    )
  })
})
