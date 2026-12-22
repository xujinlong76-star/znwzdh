import { afterEach, describe, expect, it, vi } from 'vitest'
import { configuredSiteOrigin, isNonPublicHostname, originFromHeaders } from '../src/lib/seo/origin'

/**
 * canonical / sitemap / OG 的 origin 只能来自可信格式的 Host 头。
 *
 * 旧实现直接拼接 `proto://host`，攻击者可以用 `Host: evil.com/x` 或
 * `Host: user@evil.com` 把整站 canonical 指到外部；这里守住格式收敛边界。
 */
describe('originFromHeaders', () => {
  it('接受普通 host，并默认 https', () => {
    expect(originFromHeaders('navhub.example.com', null)).toBe('https://navhub.example.com')
  })

  it('保留合法端口，只认 http/https 协议', () => {
    expect(originFromHeaders('localhost:3000', 'http')).toBe('http://localhost:3000')
    expect(originFromHeaders('navhub.example.com:8443', 'ftp')).toBe('https://navhub.example.com:8443')
  })

  it('x-forwarded-host 多值取第一个', () => {
    expect(originFromHeaders('navhub.example.com, proxy.internal', 'https')).toBe('https://navhub.example.com')
  })

  it.each([
    ['带路径', 'evil.example.com/path'],
    ['带查询', 'evil.example.com?x=1'],
    ['带 userinfo', 'user@evil.example.com'],
    ['带空白', 'evil.example.com '],
    ['带反斜杠', 'evil.example.com\\path'],
    ['空值', ''],
  ])('拒绝%s的 Host', (_label, host) => {
    expect(originFromHeaders(host, 'https')).toBeNull()
  })
})

describe('isNonPublicHostname', () => {
  it.each([
    'localhost', 'foo.localhost', '127.0.0.1', '0.0.0.0', '10.1.2.3',
    '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.1.1',
    '100.64.0.1', '::1', '[::1]', 'fd00::1', 'fe80::1',
  ])('%s 为非公网', (host) => {
    expect(isNonPublicHostname(host)).toBe(true)
  })

  it.each(['58q8.com', 'example.com', '8.8.8.8', '172.32.0.1', '192.169.1.1'])(
    '%s 为公网',
    (host) => {
      expect(isNonPublicHostname(host)).toBe(false)
    },
  )
})

describe('configuredSiteOrigin 生产非公网守卫', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('生产环境配置 localhost 直接抛错（fail-loud）', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NAVHUB_SITE_URL', 'http://localhost:3000')
    vi.stubEnv('NAVHUB_E2E_PROD', '')
    vi.stubEnv('CI', '')
    expect(() => configuredSiteOrigin()).toThrow(/非公网/)
  })

  it('生产环境配置内网 IP 直接抛错', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NAVHUB_SITE_URL', 'http://192.168.1.10:3000')
    vi.stubEnv('NAVHUB_E2E_PROD', '')
    vi.stubEnv('CI', '')
    expect(() => configuredSiteOrigin()).toThrow(/非公网/)
  })

  it('e2e 生产服务器（NAVHUB_E2E_PROD=1）豁免 localhost', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NAVHUB_SITE_URL', 'http://localhost:3000')
    vi.stubEnv('NAVHUB_E2E_PROD', '1')
    expect(configuredSiteOrigin()).toBe('http://localhost:3000')
  })

  it('开发环境 localhost 照常返回', () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('NAVHUB_SITE_URL', 'http://localhost:3000')
    expect(configuredSiteOrigin()).toBe('http://localhost:3000')
  })

  it('生产环境公网域名照常返回', () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NAVHUB_SITE_URL', 'https://58q8.com')
    vi.stubEnv('NAVHUB_E2E_PROD', '')
    vi.stubEnv('CI', '')
    expect(configuredSiteOrigin()).toBe('https://58q8.com')
  })
})
