/**
 * SSRF 判定层：GuardOptions、协议/端口白名单、IP 网段阻断与 DNS 解析校验
 * （从 ssrf-guard.ts 拆出，文件行数棘轮真实拆分；逻辑原样移动，
 * ssrf-guard.ts 转出保持既有导入口径）。
 */
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

export interface GuardOptions {
  timeoutMs: number
  maxBytes: number
  maxRedirects: number
  /** 显式放行私网（仅本地开发/内网导航站需要） */
  allowPrivateNetworks: boolean
  userAgent: string
  /**
   * 允许的主机白名单（undefined = 不限制）。
   * 中枢代理类调用方用它把出站 host 钉死到 env 配置的 HUB_BASE hostname：
   * 用户可控的路径/查询串再也改不了 host，重定向逐跳复验，302 逃逸即拦。
   */
  allowedHosts?: readonly string[]
  /**
   * 允许的端口白名单（undefined = 不限制，仅拦高危端口表）。
   * 与 allowedHosts 联用时，每一跳的端口也要落在表内。
   */
  allowedPorts?: readonly number[]
  /**
   * 调用方传入的取消信号（与内部超时信号合并后交给 fetch）。
   * 代理路由用它把「客户端断开」穿透到上游，不加则取消只能等超时。
   */
  signal?: AbortSignal
  /**
   * 仅流式长连接（视频流代理）使用：超时只覆盖“响应头等待”阶段，头到位后
   * 不再设总超时，由调用方的空闲看门狗接管（2026-12-05 R68）。
   * 默认 false：总超时贯穿全程，慢速分包也不能绕过 timeoutMs。
   */
  headerTimeoutOnly?: boolean
  /**
   * 中枢 keep-alive 连接池标记（治慢小步 4，2026-12-24）：仅 hubGuardOptions
   * 置 true。guardedFetch 还须本跳 host 与 allowedHosts 精确命中（非通配）
   * 才真正入池——外部路即使误带标记、或 allowedHosts 是 *.example.com
   * 通配写法，也保持 agent:false。safeFetch 恒不入池（不读此标记）。
   *
   * 为什么复用 socket 不破坏钉 IP/SSRF：池键为 hostname:port，池中 socket
   * 只可能由中枢路建立——建立时 lookup 钉的是当次已校验 IP；复用不重解析
   * DNS，反而把连接继续钉在已校验地址上。每请求仍逐跳做 host/端口白名单
   * 与 resolveAndCheckAddresses（元数据/链路本地等永久阻断照拦），校验
   * 不过根本走不到取池那一步。外部路 agent:false，从不填充也不取用池中
   * socket，跨策略复用不存在。
   */
  hubKeepAlivePool?: boolean
  /**
   * 中枢流式长连接标记（2026-12-24 返修 ISSUE-2）：仅 hub 路由按 SSE 路径
   * （isHubStreamingPath）置 true。流式路走独立 Agent 池，不与普通中枢请求
   * 共用 maxSockets——否则 32 条 SSE 长流占满普通池，/api/me、search 等
   * 全部排队至超时。入池双条件不变：仍须 hubKeepAlivePool + allowedHosts
   * 精确命中，本标记只决定进哪个池；无 hubKeepAlivePool 时本标记无效。
   * 不能拿 headerTimeoutOnly 当流式判据：hub 路由对全部请求都置它
   * （非流式总超时靠外层 deadline），那样整个 hub 路由都会被踢出普通池。
   */
  hubStreamingPool?: boolean
}
export const DEFAULT_GUARD: GuardOptions = {
  timeoutMs: 8_000,
  maxBytes: 2 * 1024 * 1024,
  maxRedirects: 3,
  allowPrivateNetworks: false,
  userAgent: 'NavHubBot/0.1 (+https://github.com/navhub)',
}

export class SsrfBlockedError extends Error {
  readonly reason: string
  // SSRF 拦截错误的构造：错误名固定为 SsrfBlockedError，并保存拦截原因
  constructor(reason: string) {
    super(`SSRF 防护拦截: ${reason}`)
    this.name = 'SsrfBlockedError'
    this.reason = reason
  }
}

export const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])

/**
 * 明确拒绝的高危内网服务端口。
 *
 * 2026-11-06 深扫 P2-2：本表此前与 packages/ai/src/ssrf.ts 各维护一份，
 * 口径已漂移（40 vs 37，仅 28 共有）——同一个 URL 在两套实现里可能得到相反判定。
 * 现两侧统一为 packages/core/src/ssrf-ports.ts 的 BLOCKED_PORTS_UNION（并集 49 个）。
 *
 * 为什么这里是**数值副本**而不是 `import from "@navhub/core"`：
 * apps/web 是 vendored 底座、不在 pnpm workspace 内，Next 构建期无法解析 @navhub/core
 * （vitest 有别名，但 next build 没有）。所以必须复制；一致性由
 * apps/web-overlay/test/ssrf-ports-drift.test.ts 守住（它会比对两侧与 core 的三方一致；执行的副本在 apps/web/test 下）。
 */
export const BLOCKED_PORTS = new Set([
  21, 22, 23, 25, 110, 111, 135, 139, 143, 445,
  512, 513, 514, 1433, 1521, 2049, 2181, 2375, 2376, 2379,
  2380, 3306, 3389, 4222, 5432, 5601, 5672, 5900, 5984, 6379,
  6380, 6443, 7000, 7001, 7002, 8086, 8500, 8600, 9042, 9092,
  9200, 9300, 10250, 10255, 11211, 15672, 27017, 27018, 27019,
])

/**
 * 校验 URL 形状：只放行 http/https、禁带认证凭据、主机名不能为空、端口须合法且不在黑名单。
 * @param url 待校验的 URL 对象
 * @returns 校验通过无返回值；不通过抛 SsrfBlockedError
 */
export function assertUrlShape(url: URL): void {
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new SsrfBlockedError(`协议不允许: ${url.protocol}`)
  }
  if (url.username || url.password) {
    throw new SsrfBlockedError('禁止在 URL 中携带认证凭据')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').trim()
  if (!host) {
    throw new SsrfBlockedError('URL 缺少有效主机名')
  }
  if (url.port) {
    const port = Number(url.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535 || BLOCKED_PORTS.has(port)) {
      throw new SsrfBlockedError(`端口不允许访问: ${url.port}`)
    }
  }
}

// 判断 IPv4 是否在受保护网段：私网、环回、CGNAT、云元数据、保留与组播段全拦
function isBlockedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true
  const [a, b, c] = parts as [number, number, number, number]
  if (a === 0) return true                              // 0.0.0.0/8
  if (a === 10) return true                             // 10.0.0.0/8
  if (a === 127) return true                            // 127.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true     // 100.64.0.0/10 CGNAT
  if (a === 169 && b === 254) return true               // 169.254.0.0/16 云元数据
  if (a === 172 && b >= 16 && b <= 31) return true      // 172.16.0.0/12
  if (a === 192 && b === 168) return true               // 192.168.0.0/16
  // 保留网段必须精确到 /24：只比较前两段会误伤 192.0.1.x/192.88.1.x 等正常公网，
  // 同时漏掉 192.0.2.0/24（TEST-NET-1）。两处实现（core 与本镜像）保持一致。
  if (a === 192 && b === 0 && c === 0) return true      // 192.0.0.0/24 IETF 保留
  if (a === 192 && b === 0 && c === 2) return true      // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 31 && c === 196) return true   // 192.31.196.0/24 AS112 sinkhole
  if (a === 192 && b === 175 && c === 48) return true   // 192.175.48.0/24 AS112 sinkhole
  if (a === 192 && b === 88 && c === 99) return true    // 192.88.99.0/24 6to4 中继
  if (a === 198 && (b === 18 || b === 19)) return true  // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true   // 198.51.100.0/24 文档
  if (a === 203 && b === 0 && c === 113) return true    // 203.0.113.0/24 文档
  if (a >= 224) return true                             // 组播 + 保留
  return false
}

/**
 * IPv6 文本 → 16 字节。
 *
 * 不能靠字符串前缀判断：`::ffff:127.0.0.1`、`::ffff:7f00:1`、
 * `0:0:0:0:0:ffff:127.0.0.1`、`::127.0.0.1` 是同一个地址的不同写法，
 * 前缀匹配必然漏掉一部分，而漏掉的那个就是 SSRF 绕过口子。
 */
function ipv6ToBytes(input: string): Uint8Array | null {
  let s = input.toLowerCase().split('%')[0] ?? ''
  if (!s || !s.includes(':')) return null

  if (s.includes('.')) {
    const idx = s.lastIndexOf(':')
    if (idx < 0) return null
    const v4 = s.slice(idx + 1).split('.').map((p) => Number(p))
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
    const hi = ((v4[0]! << 8) | v4[1]!).toString(16)
    const lo = ((v4[2]! << 8) | v4[3]!).toString(16)
    s = s.slice(0, idx + 1) + hi + ':' + lo
  }

  const halves = s.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : []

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

// 判断一段字节是否全零（IPv6 地址分段比对用）
function allZero(bytes: Uint8Array, from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (bytes[i] !== 0) return false
  return true
}

// 取 IPv6 地址末 4 字节拼成内嵌 IPv4 串
function embeddedIpv4(bytes: Uint8Array): string {
  return [bytes[12], bytes[13], bytes[14], bytes[15]].join('.')
}

/**
 * 特殊用途 IPv6 段（A2-4，与 packages/ai/src/ssrf.ts 同口径）：5f00::/16 SRv6、
 * 3fff::/20 文档（RFC 9637）、2001::/23 IETF 协议分配（含 Teredo/基准/ORCHID
 * 子段）。/23 内全局可达例外不拦：2001:1::1/::2 anycast、2001:3::/32 AMT、
 * 2001:4:112::/48 AS112；2001:30::/28 按 R76 既有口径放行。
 */
function isSpecialIpv6Bytes(b: Uint8Array): boolean {
  if (b[0] === 0x5f && b[1] === 0x00) return true
  if (b[0] === 0x3f && b[1] === 0xff && (b[2]! & 0xf0) === 0x00) return true
  if (b[0] !== 0x20 || b[1] !== 0x01 || b[2]! > 0x01) return false
  if (b[2] === 0x00 && b[3] === 0x03) return false
  if (b[2] === 0x00 && b[3] === 0x04 && b[4] === 0x01 && b[5] === 0x12) return false
  if (b[2] === 0x00 && (b[3]! & 0xf0) === 0x30) return false
  if (b[2] === 0x00 && b[3] === 0x01 && allZero(b, 4, 15) && (b[15] === 1 || b[15] === 2)) return false
  return true
}

/**
 * 判断 IP 是否在受保护网段：IPv4 走网段表，IPv6 覆盖 ::/::1/映射/6to4/Teredo/链路本地等；非法文本一律拦截。
 * @param ip 待判断的 IP 文本
 * @returns 受保护返回 true，可公开访问返回 false
 */
export function isBlockedIp(ip: string): boolean {
  const v = ip.toLowerCase()
  if (isIP(v) === 4) return isBlockedIpv4(v)
  // 非法 IP 文本一律按 fail-closed 拦截（与 packages/ai/src/ssrf.ts 保持一致）
  if (isIP(v) !== 6) return true

  const b = ipv6ToBytes(v)
  if (!b) return true // 解析不了 → fail closed
  if (allZero(b, 0, 16)) return true                                  // ::
  if (allZero(b, 0, 15) && b[15] === 1) return true                   // ::1
  if (allZero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) {        // ::ffff:v4
    return isBlockedIpv4(embeddedIpv4(b))
  }
  if (allZero(b, 0, 8) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) {
    return isBlockedIpv4(embeddedIpv4(b))                             // ::ffff:0:v4（IPv4 翻译，A2-4）
  }
  if (allZero(b, 0, 12)) return isBlockedIpv4(embeddedIpv4(b))        // ::v4（IPv4 兼容）
  // well-known NAT64 64:ff9b::/96：前 96 位必须完整匹配，不能只比前 32 位。
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && allZero(b, 4, 12)) {
    return isBlockedIpv4(embeddedIpv4(b))
  }
  // local-use NAT64 64:ff9b:1::/48：运营方可定义映射，尾部公网 IPv4 不能证明安全。
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && b[4] === 0x00 && b[5] === 0x01) return true
  // AS112 anycast/sinkhole 特殊用途前缀（IPv6）。
  if (b[0] === 0x26 && b[1] === 0x20 && b[2] === 0x00 && b[3] === 0x4f && b[4] === 0x80 && b[5] === 0x00) return true
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x00 && b[3] === 0x04 && b[4] === 0x01 && b[5] === 0x12) return true // 2001:4:112::/48 AS112 sinkhole（与 v4 AS112 同口径拦）
  if (b[0] === 0x20 && b[1] === 0x02) return true                      // 6to4 2002::/16
  if (isSpecialIpv6Bytes(b)) return true                              // 5f00/16、3fff/20、2001::/23（A2-4）
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true // 2001:db8::/32
  if (b[0] === 0xfe && ((b[1]! & 0xc0) === 0x80 || (b[1]! & 0xc0) === 0xc0)) return true // fe80::/10 与已废弃的站点本地 fec0::/10（与 ai isBlockedIpv6 一致，SSRF-21）
  if ((b[0]! & 0xfe) === 0xfc) return true                            // fc00::/7
  if (b[0] === 0xff) return true                                      // ff00::/8
  if (b[0] === 0x01 && b[1] === 0x00 && allZero(b, 2, 8)) return true // 100::/64 丢弃前缀
  return false
}

/**
 * 即使显式 allowPrivateNetworks=true 也永久拒绝的地址。
 *
 * 普通环回/私网/ULA 可以供本地开发或内网导航站使用；链路本地和云元数据
 * 端点不是普通内网服务，仍必须 fail-closed。IPv4 映射/兼容与 NAT64 形式
 * 要剥出内嵌 IPv4 再判，避免换一种文本写法就绕过。
 */
export function isAlwaysBlockedIp(ip: string): boolean {
  const version = isIP(ip)
  if (version === 4) {
    const [a, b, c, d] = ip.split('.').map(Number) as [number, number, number, number]
    if (a === 0) return true                              // 0.0.0.0/8
    if (a === 169 && b === 254) return true               // 链路本地 / 云元数据
    if (a === 100 && b === 100 && c === 100 && d === 200) return true // 阿里云元数据
    return false
  }
  if (version !== 6) return true                          // 非法地址 fail-closed

  const bytes = ipv6ToBytes(ip)
  if (!bytes) return true
  if (allZero(bytes, 0, 16)) return true                   // :: 未指定地址
  if (allZero(bytes, 0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isAlwaysBlockedIp(embeddedIpv4(bytes))         // ::ffff:a.b.c.d
  }
  if (allZero(bytes, 0, 8) && bytes[8] === 0xff && bytes[9] === 0xff && bytes[10] === 0 && bytes[11] === 0) {
    return isAlwaysBlockedIp(embeddedIpv4(bytes))         // ::ffff:0:a.b.c.d（IPv4 翻译，A2-4）
  }
  if (allZero(bytes, 0, 12)) {
    // ::1 是普通环回，可由 allowPrivateNetworks 显式放行；其它 IPv4 兼容地址继续判内嵌 IPv4。
    if (bytes[15] === 1) return false
    return isAlwaysBlockedIp(embeddedIpv4(bytes))
  }
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && allZero(bytes, 4, 12)) {
    return isAlwaysBlockedIp(embeddedIpv4(bytes))         // well-known NAT64 /96
  }
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b &&
      bytes[4] === 0x00 && bytes[5] === 0x01) return true // local-use NAT64 /48 has operator-defined mapping
  // 6to4 / Teredo 可能封装受保护 IPv4，内网放行时也必须 fail-closed。
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return true // 6to4
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return true // Teredo
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true // fe80::/10
  // fd00:ec2::254（AWS IPv6 IMDS）：按 16 字节精确比较，覆盖所有展开/压缩写法。
  if (
    bytes[0] === 0xfd && bytes[1] === 0x00 && bytes[2] === 0x0e && bytes[3] === 0xc2 &&
    allZero(bytes, 4, 14) && bytes[14] === 0x02 && bytes[15] === 0x54
  ) return true
  // 特殊用途段永不是合法内网服务，allowPrivate 也不放行（A2-4）
  if (isSpecialIpv6Bytes(bytes)) return true
  return false
}

/**
 * 带超时的 DNS 解析。
 *
 * `lookup()` 本身没有超时；弱网或恶意域名可以让请求在 DNS 阶段无限挂起，
 * 此时 fetch 的 AbortSignal 还没开始计时。超时按 fail-closed 处理。
 */
async function lookupWithTimeout(host: string, timeoutMs: number): Promise<Array<{ address: string }>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      lookup(host, { all: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SsrfBlockedError(`DNS 解析超时: ${host}`)), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 解析目标域名并校验全部解析结果：任一地址落入受保护网段即整体拒绝。
 * @param url 目标 URL
 * @param opts 守卫选项（是否放行私网、解析超时）
 * @returns 解析出的全部地址；拦截或解析失败抛 SsrfBlockedError
 */
export async function resolveAndCheckAddresses(url: URL, opts: GuardOptions): Promise<string[]> {
  assertUrlShape(url)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host)) {
    const blocked = opts.allowPrivateNetworks ? isAlwaysBlockedIp(host) : isBlockedIp(host)
    if (blocked) {
      throw new SsrfBlockedError(`目标 IP 位于受保护网段: ${host}`)
    }
    return [host]
  }
  let records: Array<{ address: string }>
  try {
    records = await lookupWithTimeout(host, opts.timeoutMs)
  } catch (err) {
    // DNS 超时是安全拦截，保留原始错误类型；其它解析失败统一收敛
    if (err instanceof SsrfBlockedError) throw err
    throw new SsrfBlockedError(`域名解析失败: ${host}`)
  }
  if (!records.length) throw new SsrfBlockedError(`域名无解析结果: ${host}`)

  // 无论是否放行私网都必须检查全部 DNS 结果；混合结果中有一个不安全就整体拒绝。
  // allowPrivateNetworks 只放宽普通私网，不放行云元数据/链路本地等永久阻断地址。
  for (const record of records) {
    const blocked = opts.allowPrivateNetworks ? isAlwaysBlockedIp(record.address) : isBlockedIp(record.address)
    if (blocked) {
      throw new SsrfBlockedError(`${host} 解析到受保护地址: ${record.address}`)
    }
  }
  return records.map((r) => r.address)
}

/** DNS 解析 + 逐结果 IP 校验（关键：不能只校验 URL 字符串） */
export async function resolveAndCheck(url: URL, opts: GuardOptions): Promise<void> {
  await resolveAndCheckAddresses(url, opts)
}
