import { isIP } from 'node:net'

import { headers } from 'next/headers'

/**
 * 站点对外 origin 的唯一来源。
 *
 * 为什么不用 `NAVHUB_PUBLIC_URL`：那个变量与 `PORT=8787` 相邻、示例值是
 * `http://localhost:8787`，语义上是中枢 API 自己的对外地址，一个变量不能
 * 同时承担「API 地址」与「站点地址」两种语义。canonical / sitemap / OG 全部
 * 依赖这里，写错就是整站指向错误域名。
 *
 * 顺序很重要：先读环境变量，只有缺失时才触碰 `headers()`。
 * 一旦无条件调用 `headers()`，sitemap / robots / 详情页都会被钉死为动态渲染，
 * `revalidate` 写了也不生效。
 */
/**
 * 从请求头里提取 origin。
 *
 * `Host` / `x-forwarded-*` 都可由客户端伪造（Host 头投毒会把 canonical、
 * sitemap、OG 全部指向攻击者域名）。这里做格式收敛：只接受
 * `host[:port]`，拒绝 userinfo、路径、空白与控制字符；协议只认 http/https。
 * 真正部署时仍应优先配置 `NAVHUB_SITE_URL`，请求头推导只是兜底。
 */
export function originFromHeaders(
  hostHeader: string | null | undefined,
  protoHeader: string | null | undefined,
): string | null {
  // 取第一个值（逗号分隔的转发链）。这里刻意**不 trim**：首尾空白本身
  // 就是可疑格式（正常代理不会带），直接拒绝比“帮忙修正”更安全。
  const rawHost = (hostHeader ?? '').split(',')[0] ?? ''
  if (!rawHost || rawHost.length > 253) return null
  if (/[\/\\?#@\s]/.test(rawHost)) return null
  let normalizedHost: string
  try {
    const parsed = new URL(`http://${rawHost}`)
    if (!parsed.hostname || parsed.username || parsed.password || parsed.pathname !== '/') return null
    normalizedHost = parsed.host
  } catch {
    return null
  }
  const rawProto = (protoHeader ?? 'https').split(',')[0]?.trim().toLowerCase() ?? 'https'
  const proto = rawProto === 'http' ? 'http' : 'https'
  return `${proto}://${normalizedHost}`
}

/**
 * 配置值的格式收敛：必须是纯 origin（http/https + host[:port]），
 * 拒绝路径、查询串、userinfo 与非法协议。canonical/sitemap/OG 都靠这个值，
 * 一个尾斜杠或路径都会拼出错误 URL。
 */
export function normalizeConfiguredOrigin(value: string | null | undefined): string | null {
  const raw = value?.trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username || url.password || url.search || url.hash) return null
    if (url.pathname !== '/' && url.pathname !== '') return null
    return url.origin
  } catch {
    return null
  }
}

/**
 * 非公网 IPv4 网段（IANA IPv4 Special-Purpose Address Registry 中
 * Globally Reachable=false 的段，外加组播/保留与 AS112/AMT/6to4 中继等
 * 特殊用途 anycast 段——它们都不是普通站点 origin 能用的公网单播地址）。
 * 以 [网络地址整数, 前缀长度] 表示，逐段精确匹配，不用字符串前缀猜。
 */
const IPV4_NON_PUBLIC_CIDRS: ReadonlyArray<readonly [number, number]> = [
  [0x00000000, 8], // 0.0.0.0/8 本网络 / 未指定
  [0x0a000000, 8], // 10.0.0.0/8 私网
  [0x64400000, 10], // 100.64.0.0/10 CGNAT 共享地址
  [0x7f000000, 8], // 127.0.0.0/8 回环
  [0xa9fe0000, 16], // 169.254.0.0/16 链路本地（含云元数据）
  [0xac100000, 12], // 172.16.0.0/12 私网
  [0xc0000000, 24], // 192.0.0.0/24 IETF 协议分配
  [0xc0000200, 24], // 192.0.2.0/24 TEST-NET-1 文档
  [0xc01fc400, 24], // 192.31.196.0/24 AS112 anycast
  [0xc034c100, 24], // 192.52.193.0/24 AMT anycast
  [0xc0586300, 24], // 192.88.99.0/24 6to4 中继（已废弃）
  [0xc0a80000, 16], // 192.168.0.0/16 私网
  [0xc0af3000, 24], // 192.175.48.0/24 AS112 anycast
  [0xc6120000, 15], // 198.18.0.0/15 基准测试
  [0xc6336400, 24], // 198.51.100.0/24 TEST-NET-2 文档
  [0xcb007100, 24], // 203.0.113.0/24 TEST-NET-3 文档
  [0xe0000000, 4], // 224.0.0.0/4 组播
  [0xf0000000, 4], // 240.0.0.0/4 保留（含 255.255.255.255 广播）
]

function isNonPublicIpv4(host: string): boolean {
  const parts = host.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const ip = (((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0)
  return IPV4_NON_PUBLIC_CIDRS.some(([base, prefix]) => {
    const mask = (0xffffffff << (32 - prefix)) >>> 0
    return (ip & mask) >>> 0 === (base & mask) >>> 0
  })
}

/** IPv6 文本 → 16 字节。调用前已由 net.isIP 严格校验，这里只做展开。 */
function ipv6ToBytes(input: string): Uint8Array | null {
  let s = input.toLowerCase()
  if (s.includes('.')) {
    const idx = s.lastIndexOf(':')
    if (idx < 0) return null
    const v4 = s.slice(idx + 1).split('.').map((p) => Number(p))
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
    s = `${s.slice(0, idx + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  let groups: string[]
  if (halves.length === 2) {
    const missing = 8 - left.length - right.length
    if (missing < 0) return null
    groups = [...left, ...Array<string>(missing).fill('0'), ...right]
  } else {
    if (left.length !== 8) return null
    groups = left
  }
  const bytes = new Uint8Array(16)
  for (let i = 0; i < 8; i++) {
    const g = groups[i]!
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null
    const v = Number.parseInt(g, 16)
    bytes[i * 2] = v >> 8
    bytes[i * 2 + 1] = v & 0xff
  }
  return bytes
}

function isNonPublicIpv6(host: string): boolean {
  const b = ipv6ToBytes(host)
  if (!b) return true // 解析不了 → fail closed
  // 全球单播只分配在 2000::/3。其外全部非公网，一条规则覆盖：
  // ::/128 未指定、::1/128 回环、::ffff:0:0/96 IPv4 映射、
  // ::ffff:0:x.x.x.x IPv4 翻译、::x.x.x.x IPv4 兼容、64:ff9b::/96 与
  // 64:ff9b:1::/48 NAT64、100::/64 丢弃、100:0:0:1::/64 dummy、
  // 5f00::/16 SRv6、fc00::/7 ULA、fe80::/10 链路本地、
  // fec0::/10 站点本地（已废弃）、ff00::/8 组播及未分配空间。
  // 映射/翻译/NAT64 形式即使内嵌公网 IPv4 也不是普通公网单播
  // origin（IANA 映射段 Globally Reachable=false），一律拒绝。
  if ((b[0]! & 0xe0) !== 0x20) return true
  // 2000::/3 内的特殊用途段（IANA IPv6 Special-Purpose Registry）：
  if (b[0] === 0x20 && b[1] === 0x01 && b[2]! <= 0x01) return true // 2001::/23 IETF 协议分配（Teredo/基准/ORCHID/AMT/AS112 等）
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true // 2001:db8::/32 文档
  if (b[0] === 0x20 && b[1] === 0x02) return true // 2002::/16 6to4
  if (b[0] === 0x26 && b[1] === 0x20 && b[2] === 0x00 && b[3] === 0x4f && b[4] === 0x80 && b[5] === 0x00) return true // 2620:4f:8000::/48 AS112
  if (b[0] === 0x3f && b[1] === 0xff && (b[2]! & 0xf0) === 0x00) return true // 3fff::/20 文档
  return false
}

/**
 * 特殊用途 / 内网域名后缀：IANA Special-Use Domain Names
 * （localhost、local、internal、onion、invalid、example、test、alt、
 * arpa）外加公网根区不存在的常见内网后缀。命中即非公网；
 * example.com 这类二级域名不受影响（后缀是 com）。
 */
const NON_PUBLIC_DOMAIN_SUFFIXES = [
  'localhost',
  'local',
  'internal',
  'onion',
  'invalid',
  'example',
  'test',
  'alt',
  'arpa',
  'home',
  'lan',
  'corp',
  'intranet',
  'private',
  'localdomain',
] as const

/**
 * hostname 规范化：先按 WHATWG URL 规则收敛再判断，避免绕过写法漏检——
 * `localhost.`（尾点）、`%6cocalhost`（百分号编码）、全角字符（IDNA 映射）、
 * `0x7f.0.0.1` / `2130706433` / `0177.0.0.1` / `127.1`（异常 IPv4 数字
 * 形式）都会被 URL 解析器归一成标准形态；IPv6 统一压缩小写。
 * 规范化失败或形态可疑（空白、路径字符、空标签、双尾点）返回 null，
 * 调用方按非公网 fail-closed。
 */
function canonicalHostname(rawInput: string): string | null {
  if (!rawInput || rawInput !== rawInput.trim() || /[\s/?#@\\]/.test(rawInput)) return null
  let host = rawInput.toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  else if (host.includes('[') || host.includes(']')) return null
  if (host.includes(':')) {
    // IPv6 zone id（fe80::1%eth0 / fe80::1%25eth0）：剥掉 zone 再判地址本身
    const zoneIdx = host.indexOf('%')
    if (zoneIdx >= 0) {
      if (zoneIdx === host.length - 1) return null
      host = host.slice(0, zoneIdx)
    }
  }
  let hostname: string
  try {
    hostname = new URL(host.includes(':') ? `http://[${host}]` : `http://${host}`).hostname
  } catch {
    return null
  }
  hostname = hostname.replace(/^\[|\]$/g, '')
  if (hostname.endsWith('.')) hostname = hostname.slice(0, -1) // FQDN 根尾点
  if (!hostname || hostname.startsWith('.') || hostname.endsWith('.') || hostname.includes('..')) return null
  return hostname
}

/**
 * 主机名是否非公网（localhost / 回环 / 私网 / 链路本地 / 特殊用途地址 /
 * 内网域名）。生产环境把 NAVHUB_SITE_URL 配成这类地址，canonical /
 * sitemap / OG 会整站指向本机或内网且静默降级——siteOrigin /
 * configuredSiteOrigin 在生产环境对此直接抛错（fail-loud）。
 *
 * 口径：只判字面地址与特殊用途域名，不做 DNS 解析（配置是运维者自己
 * 填的，不是攻击者输入；域名解析到内网属部署问题，不在此拦截）。
 * 无法规范化或形态非法一律按非公网处理（fail closed）。
 */
export function isNonPublicHostname(hostname: string): boolean {
  const host = canonicalHostname(hostname)
  if (!host) return true
  const version = isIP(host)
  if (version === 4) return isNonPublicIpv4(host)
  if (version === 6) return isNonPublicIpv6(host)
  const labels = host.split('.')
  if (labels.length < 2) return true // 单标签主机名只在内网解析
  if (host.length > 253) return true
  for (const label of labels) {
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label) || label.length > 63) return true
  }
  if (/^\d+$/.test(labels[labels.length - 1]!)) return true // 数字 TLD = 写坏的 IP
  return NON_PUBLIC_DOMAIN_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))
}

/**
 * 生产守卫：显式配置的 origin 必须指向公网。
 * 豁免只有两条：非生产环境；E2E 生产服务器专用标记 NAVHUB_E2E_PROD=1
 * （scripts/e2e-prod-server.mjs 本就以 http://localhost:<port> 注入
 * NAVHUB_SITE_URL）。CI 环境变量本身**不**豁免——CI 里真要跑 localhost
 * 必须显式带 NAVHUB_E2E_PROD=1，否则任何 CI 构建都会把误配掩盖过去。
 */
function assertPublicConfiguredOrigin(origin: string): string {
  if (process.env.NODE_ENV !== 'production') return origin
  if (process.env.NAVHUB_E2E_PROD === '1') return origin
  if (!isNonPublicHostname(new URL(origin).hostname)) return origin
  throw new Error(
    `NAVHUB_SITE_URL 指向非公网地址 ${origin}：生产环境的 canonical/sitemap/OG 不能指向 localhost/内网/特殊用途地址，请改成公网域名（E2E 生产服务器请显式设置 NAVHUB_E2E_PROD=1）`,
  )
}

/**
 * 解析本站公开 origin：优先用 NAVHUB_SITE_URL 配置，非法配置生产环境直接抛错、开发环境降级为请求头推导。
 * @returns 配置或请求头推导出的 origin；请求头不可用时返回 null
 */
export async function siteOrigin(): Promise<string | null> {
  const configured = normalizeConfiguredOrigin(process.env.NAVHUB_SITE_URL)
  if (configured) return assertPublicConfiguredOrigin(configured)
  // 配了但格式非法时不要悄悄回落到请求头：Host 可由客户端伪造，
  // canonical 指向攻击者域名比配置错误更危险。生产环境直接失败，
  // 开发环境降级为请求头推导但留日志。
  if (process.env.NAVHUB_SITE_URL?.trim()) {
    const message = 'NAVHUB_SITE_URL 格式非法（必须是纯 http/https origin，不含路径/查询串）'
    if (process.env.NODE_ENV === 'production') throw new Error(message)
    console.error(message)
  }

  const h = await headers()
  // 反代链路上没有 x-forwarded-proto 时按 https 兜底：自托管的公开站点基本都是 https，
  // 兜底成 http 会让 sitemap 出现 http 地址，比兜底成 https 更容易出问题。
  return originFromHeaders(h.get('x-forwarded-host') ?? h.get('host'), h.get('x-forwarded-proto'))
}

/** 同步版本：给不能 await 的地方（如 route handler 的常量初始化）用。 */
export function configuredSiteOrigin(): string | null {
  const configured = normalizeConfiguredOrigin(process.env.NAVHUB_SITE_URL)
  return configured ? assertPublicConfiguredOrigin(configured) : null
}

/**
 * 页面/metadata 链专用安全版：configuredSiteOrigin() 在生产
 * NAVHUB_SITE_URL 非公网时抛错（fail-loud，sitemap/feed 靠它收敛
 * 503）。但根布局 generateMetadata 参与每条路由、详情页与分享图
 * 也走这条链，裸调抛错 = 全站页面 500，与各处「缺 origin 降级
 * 不输出 canonical/OG/JSON-LD」的既有承诺矛盾。这里捕获后回
 * null 走既有降级；日志只记类别，不打印 env 原值（抛错信息含
 * 配置的 origin 值）。sitemap/feed/robots 等需要 503 纪律的
 * 路由不要用这个版本，继续用 configuredSiteOrigin()/siteOrigin()
 * 并自行收敛（见 #1672）。
 *
 * 当前唯一抛错源是 assertPublicConfiguredOrigin（生产 +
 * NAVHUB_SITE_URL 非公网，E2E 豁免不变）；未来 configuredSiteOrigin
 * 新增抛错源时，须先评估该错误是否仍可静默降级为无 origin，
 * 不可默认被这里吞掉。
 */
// 模块级去重：根布局参与每条路由，误配时进程内只记一次防刷屏。
let tryOriginFailureLogged = false

export function tryConfiguredSiteOrigin(): string | null {
  try {
    return configuredSiteOrigin()
  } catch {
    if (!tryOriginFailureLogged) {
      tryOriginFailureLogged = true
      console.error('NAVHUB_SITE_URL 非公网：页面 metadata 链降级为无 origin（不输出 canonical/OG/JSON-LD）')
    }
    return null
  }
}
