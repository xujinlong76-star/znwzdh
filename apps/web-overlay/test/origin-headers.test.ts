import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  configuredSiteOrigin,
  isNonPublicHostname,
  normalizeConfiguredOrigin,
  originFromHeaders,
  siteOrigin,
  tryConfiguredSiteOrigin,
} from '../src/lib/seo/origin'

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

/**
 * 生产 origin 守卫（#830 重做）：NAVHUB_SITE_URL 误配 localhost/内网时
 * canonical/sitemap/OG 整站指向本机且静默——生产必须 fail-loud。
 * 豁免只有 NAVHUB_E2E_PROD=1，CI 本身不豁免。
 */
describe('isNonPublicHostname 非公网判定', () => {
  it.each([
    // localhost 家族与规范化绕过写法
    'localhost',
    'localhost.',
    'foo.localhost',
    'foo.localhost.',
    'LOCALHOST',
    '%6cocalhost',
    'ｌocalhost',
    // 单标签 / 内网与特殊用途域名后缀
    'intranet',
    'webserver',
    'foo.local',
    'foo.internal',
    'foo.home.arpa',
    'foo.onion',
    'foo.invalid',
    'foo.example',
    'foo.test',
    'foo.alt',
    'foo.lan',
    'foo.corp',
    'foo.home',
    // IPv4 私网/回环/特殊用途（IANA）
    '0.0.0.0',
    '0.1.2.3',
    '10.1.2.3',
    '100.64.0.1',
    '100.127.255.255',
    '127.0.0.1',
    '127.255.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.1',
    '192.0.0.9',
    '192.0.2.1',
    '192.31.196.1',
    '192.52.193.1',
    '192.88.99.1',
    '192.168.1.1',
    '192.175.48.1',
    '198.18.0.1',
    '198.19.255.255',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
    // 异常 IPv4 数字形式（WHATWG 规范化后判定）
    '0x7f.0.0.1',
    '0x7f000001',
    '2130706433',
    '0177.0.0.1',
    '017700000001',
    '127.1',
    '192.168.257',
    '0300.0250.0.1',
    '127.0.0.1.',
    // IPv6 回环/未指定/ULA/链路本地/站点本地/组播
    '::',
    '::1',
    '[::1]',
    'fc00::1',
    'fd00::1',
    'fd00:ec2::254',
    'fe80::1',
    'fe80::1%eth0',
    'fe80::1%25eth0',
    'febf::1',
    'fec0::1',
    'ff02::1',
    // IPv4 映射/翻译/兼容（含内嵌公网也拒绝：不是普通公网单播 origin）
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '0:0:0:0:0:ffff:7f00:0001',
    '::ffff:8.8.8.8',
    '::ffff:0:127.0.0.1',
    '::ffff:0:7f00:1',
    '::127.0.0.1',
    '::7f00:1',
    // NAT64 / 丢弃 / dummy / SRv6 / 未分配空间（2000::/3 之外）
    '64:ff9b::a00:1',
    '64:ff9b::808:808',
    '64:ff9b:1::a00:1',
    '100::1',
    '100:0:0:1::1',
    '5f00::1',
    '4000::1',
    '6000::1',
    // 2000::/3 内的特殊用途段
    '2001::1',
    '2001:0:4136:e378:8000:63bf:3fff:fdd2', // Teredo
    '2001:1::1',
    '2001:2::1', // 基准
    '2001:3::1', // AMT
    '2001:4:112::1', // AS112
    '2001:10::1', // ORCHID（已废弃）
    '2001:20::1', // ORCHIDv2
    '2001:30::1', // DET
    '2001:1ff:ffff::1', // 2001::/23 上界内
    '2001:db8::1',
    '2002:7f00:1::1', // 6to4 内嵌回环
    '2002:808:808::1', // 6to4 内嵌公网同样拒绝
    '2620:4f:8000::1', // AS112
    '3fff::1',
    '3fff:fff:ffff::1', // 3fff::/20 上界内
    // 形态非法 → fail closed
    '',
    ' ',
    'foo_bar.example.com',
    '_foo.example.com',
    '-bad.example.com',
    'bad-.example.com',
    'a..example.com',
    'localhost..',
    '999.1.1.1',
    '1.2.3.4.5',
    '9999999999',
    'example.com/path',
    'localhost:3000',
  ])('%s 为非公网', (host) => {
    expect(isNonPublicHostname(host)).toBe(true)
  })

  it.each([
    '58q8.com',
    '58q8.com.',
    'example.com',
    'navhub.example.com',
    'xn--mnchen-3ya.de',
    'münchen.de',
    // IPv4 公网与特殊段边界外侧
    '8.8.8.8',
    '1.1.1.1',
    '100.63.255.255',
    '100.128.0.1',
    '172.15.0.1',
    '172.32.0.1',
    '192.0.1.1',
    '192.0.3.1',
    '192.31.195.1',
    '192.169.1.1',
    '198.17.0.1',
    '198.20.0.1',
    '203.0.114.1',
    '223.255.255.255',
    // IPv6 全球单播与特殊段边界外侧
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
    '2001:200::1', // 2001::/23 之外
    '2001:db9::1',
    '2003::1',
    '3fff:1000::1', // 3fff::/20 之外
    '[2606:4700:4700::1111]',
  ])('%s 为公网', (host) => {
    expect(isNonPublicHostname(host)).toBe(false)
  })
})

describe('configuredSiteOrigin / siteOrigin 生产非公网守卫', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  function stubProd(siteUrl: string, extra: Record<string, string> = {}) {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NAVHUB_SITE_URL', siteUrl)
    vi.stubEnv('NAVHUB_E2E_PROD', '')
    vi.stubEnv('CI', '')
    for (const [key, value] of Object.entries(extra)) vi.stubEnv(key, value)
  }

  it.each([
    'http://localhost:3000',
    'http://localhost.:3000',
    'http://foo.localhost:3000',
    'http://127.0.0.1:3000',
    'http://0x7f.0.0.1:3000',
    'http://2130706433:3000',
    'http://0177.0.0.1:3000',
    'http://192.168.1.10:3000',
    'http://10.0.0.5',
    'http://[::1]:3000',
    'http://[::ffff:127.0.0.1]:3000',
    'http://[::ffff:7f00:1]:3000',
    'http://[fe80::1]:3000',
    'http://[2001:db8::1]',
    'http://intranet:3000',
    'http://foo.internal',
    'https://198.51.100.1',
  ])('生产误配 %s 直接抛错（fail-loud）', (siteUrl) => {
    stubProd(siteUrl)
    expect(() => configuredSiteOrigin()).toThrow(/非公网/)
  })

  it('siteOrigin 同样守卫（不回落请求头）', async () => {
    stubProd('http://localhost:3000')
    await expect(siteOrigin()).rejects.toThrow(/非公网/)
  })

  it('CI=true 不豁免：CI 构建不能掩盖生产误配', () => {
    stubProd('http://localhost:3000', { CI: 'true' })
    expect(() => configuredSiteOrigin()).toThrow(/非公网/)
  })

  it.each(['true', '0', 'yes', ''])('NAVHUB_E2E_PROD=%j 不豁免（只有 =1）', (value) => {
    stubProd('http://localhost:3000', { NAVHUB_E2E_PROD: value })
    expect(() => configuredSiteOrigin()).toThrow(/非公网/)
  })

  it('E2E 生产服务器（NAVHUB_E2E_PROD=1）豁免 localhost', async () => {
    stubProd('http://localhost:3000', { NAVHUB_E2E_PROD: '1' })
    expect(configuredSiteOrigin()).toBe('http://localhost:3000')
    await expect(siteOrigin()).resolves.toBe('http://localhost:3000')
  })

  it('开发环境 localhost 照常返回', () => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('NAVHUB_SITE_URL', 'http://localhost:3000')
    vi.stubEnv('NAVHUB_E2E_PROD', '')
    expect(configuredSiteOrigin()).toBe('http://localhost:3000')
  })

  it('test 环境 localhost 照常返回', () => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('NAVHUB_SITE_URL', 'http://127.0.0.1:3000')
    vi.stubEnv('NAVHUB_E2E_PROD', '')
    expect(configuredSiteOrigin()).toBe('http://127.0.0.1:3000')
  })

  it.each([
    ['https://58q8.com', 'https://58q8.com'],
    ['https://58q8.com.', 'https://58q8.com.'],
    ['https://8.8.8.8', 'https://8.8.8.8'],
    ['https://[2606:4700:4700::1111]', 'https://[2606:4700:4700::1111]'],
  ])('生产公网配置 %s 照常返回', (siteUrl, expected) => {
    stubProd(siteUrl)
    expect(configuredSiteOrigin()).toBe(expected)
  })

  it('生产未配置时返回 null（不抛错，请求头兜底路径不变）', () => {
    stubProd('')
    expect(configuredSiteOrigin()).toBeNull()
  })

  it('tryConfiguredSiteOrigin 生产非公网降级 null 不抛错（页面链专用）', () => {
    stubProd('http://localhost:3000')
    expect(tryConfiguredSiteOrigin()).toBeNull()
    stubProd('https://58q8.com')
    expect(tryConfiguredSiteOrigin()).toBe('https://58q8.com')
    stubProd('')
    expect(tryConfiguredSiteOrigin()).toBeNull()
  })

  it('tryConfiguredSiteOrigin 失败日志模块级去重（连续调用只记一次）', async () => {
    stubProd('http://localhost:3000')
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.resetModules()
      const fresh = await import('../src/lib/seo/origin')
      expect(fresh.tryConfiguredSiteOrigin()).toBeNull()
      expect(fresh.tryConfiguredSiteOrigin()).toBeNull()
      expect(fresh.tryConfiguredSiteOrigin()).toBeNull()
      expect(spy).toHaveBeenCalledTimes(1)
      expect(String(spy.mock.calls[0]?.[0])).not.toContain('localhost')
    } finally {
      spy.mockRestore()
      vi.resetModules()
    }
  })

  it('normalizeConfiguredOrigin 纯格式语义不变（守卫在调用层）', () => {
    expect(normalizeConfiguredOrigin('http://localhost:3000')).toBe('http://localhost:3000')
    expect(normalizeConfiguredOrigin('http://localhost:3000/path')).toBeNull()
  })
})
