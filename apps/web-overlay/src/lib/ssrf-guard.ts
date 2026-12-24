import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { PassThrough, pipeline, Readable, Transform } from 'node:stream'
import { createBrotliDecompress, createGunzip, createInflate, createZstdDecompress } from 'node:zlib'

/**
 * SSRF 防护（前端 apps/web 侧独立副本）。
 *
 * apps/web 不依赖 workspace 包，无法直接复用 packages/ai/src/ssrf.ts；
 * 这里是与其同源的独立实现（三层防护口径一致），后续若前端接入内部包再统一。
 *
 * 适用面：任何「用户可控输入 -> 服务端发起请求」的路由（website-metadata 等）。
 * 三层防护：
 *   1. 协议与形态白名单：只允许 http/https，禁止 URL 内嵌凭据与危险内网端口
 *   2. 解析后校验：先 DNS 解析再逐个检查 IP，挡 127.0.0.1.nip.io 指向内网的情况
 *   3. 重定向逐跳校验与 DNS 重绑定防护：手动跟随跳转，每一跳重新做 DNS + IP 校验，
 *      并用 node:http/https 的 lookup 回调把已校验 IP 固定到 socket；HTTPS 仍以
 *      原 hostname 做 SNI 与证书校验。外部路径 agent:false 禁止跨策略复用连接；
 *      唯一例外是 hubGuardOptions 钉死的中枢 host 走 keep-alive 连接池（见
 *      hubKeepAlivePool），池只由中枢路填充、外部路永不入池也永不取池。
 * 另加超时、响应体大小与跳数上限，避免被慢速/超大响应拖死。
 */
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


/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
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
async function resolveAndCheckAddresses(url: URL, opts: GuardOptions): Promise<string[]> {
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

export interface GuardedFetchResult {
  response: Response
  finalUrl: string
}

export interface PinnedAddress {
  address: string
  family: number
}

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | PinnedAddress[],
  family?: number,
) => void

/**
 * node:http/https 的连接级 lookup：只返回本次已校验的 IP，不再触发 DNS。
 * Node 24 的 autoSelectFamily 默认传 all:true，必须回地址数组；旧形态回单地址。
 */
export function pinnedLookup(pinned: PinnedAddress): LookupFunction {
  const family = pinned.family === 6 ? 6 : 4
  return ((_hostname: string, options: { all?: boolean }, callback: LookupCallback) => {
    if (options.all === true) {
      callback(null, [{ address: pinned.address, family }])
      return
    }
    callback(null, pinned.address, family)
  }) as LookupFunction
}

/**
 * 延迟一拍的钉扎 lookup（建连路径专用，与 packages/ai/src/ssrf.ts 同口径）：
 * 同步回调会在 tls.connect 内部立即触发 connect，连接同步失败
 * （如 IPv6 ENETUNREACH）时 error 发在 TLSSocket 上而 req 的
 * socket 监听尚未挂上，会以 unhandled 'error' 打崩进程（CI 实锤）。
 * 延迟到 nextTick 后 socket 先分配、监听先挂上，失败走正常 fail。
 */
function deferredPinnedLookup(pinned: PinnedAddress): LookupFunction {
  const lookup = pinnedLookup(pinned)
  return ((_hostname: string, options: { all?: boolean }, callback: LookupCallback) => {
    process.nextTick(() => (lookup as (h: string, o: { all?: boolean }, cb: LookupCallback) => void)(_hostname, options, callback))
  }) as LookupFunction
}

const SENSITIVE_REDIRECT_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization', 'x-api-key', 'api-key'])
const NO_RESPONSE_BODY_STATUS = new Set([204, 205, 304])

/**
 * 允许跟随的重定向状态码（2026-12-05 R73，与 packages/ai/src/ssrf.ts 同口径）。
 * 只有这五个是“去另一个 URL 取资源”的语义；304（未修改）、305（用代理）、
 * 300/306 等不是重定向，按终态返回，不跟随。
 */
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** 幂等方法：池中 stale socket 被掐时可安全换新连接重发（见 guardedFetch） */
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD', 'PUT', 'DELETE', 'OPTIONS'])

interface PreparedBody {
  data: string | Uint8Array | undefined
  contentType: string | undefined
}

// 请求头里是否已有指定头（大小写不敏感）
function hasHeader(headers: Record<string, string>, name: string): boolean {
  return Object.keys(headers).some((key) => key.toLowerCase() === name)
}

// 从请求头对象里删掉指定头（大小写不敏感，全删）
function deleteHeader(headers: Record<string, string>, name: string): void {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === name) delete headers[key]
  }
}

// 规范化请求头：统一转小写键对象，缺 User-Agent 时补默认 UA
function normalizeHeaders(input: HeadersInit | undefined, userAgent: string): Record<string, string> {
  const normalized = new Headers(input)
  if (!normalized.has('user-agent')) normalized.set('user-agent', userAgent)
  const headers: Record<string, string> = {}
  normalized.forEach((value, key) => { setOwnRecordValue(headers, key, value) })
  return headers
}

/**
 * 把请求体预处理为字节与 Content-Type：字符串/表单/ArrayBuffer/Blob/FormData 均支持，流式体直接拒掉。
 * @param input 请求体
 * @returns 预处理后的请求体数据与 Content-Type
 */
async function prepareBody(input: BodyInit | null | undefined): Promise<PreparedBody> {
  if (input === undefined || input === null) return { data: undefined, contentType: undefined }
  if (typeof input === 'string') return { data: input, contentType: 'text/plain;charset=UTF-8' }
  if (input instanceof URLSearchParams) {
    return { data: input.toString(), contentType: 'application/x-www-form-urlencoded;charset=UTF-8' }
  }
  if (input instanceof ArrayBuffer) return { data: new Uint8Array(input), contentType: undefined }
  if (ArrayBuffer.isView(input)) {
    return { data: new Uint8Array(input.buffer, input.byteOffset, input.byteLength), contentType: undefined }
  }
  if (typeof Blob !== 'undefined' && input instanceof Blob) {
    return { data: new Uint8Array(await input.arrayBuffer()), contentType: input.type || undefined }
  }
  if (typeof FormData !== 'undefined' && input instanceof FormData) {
    const encoded = new Response(input)
    return {
      data: new Uint8Array(await encoded.arrayBuffer()),
      contentType: encoded.headers.get('content-type') ?? undefined,
    }
  }
  throw new TypeError('SSRF 守卫不支持流式请求体；请先缓冲为字符串或字节')
}

// 把成对的原始响应头数组转成 Headers 对象
function incomingHeaders(rawHeaders: string[]): Headers {
  const headers = new Headers()
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) headers.append(rawHeaders[i]!, rawHeaders[i + 1]!)
  return headers
}

// 按 Content-Encoding 反向拼解码器链（gzip/deflate/br/zstd）；遇不支持的编码或
// 层数超过 3 层（A2-2，与 packages/ai 同口径）返回 null，整条链不解码、保留原始字节
function contentDecoders(headers: Headers): Transform[] | null {
  const encodings = (headers.get('content-encoding') ?? '')
    .split(',')
    .map((encoding) => encoding.trim().toLowerCase())
    .filter(Boolean)
  if (encodings.length > 3) return null
  const decoders: Transform[] = []
  // Content-Encoding 按列出顺序编码，必须按相反顺序解码。
  for (const encoding of encodings.reverse()) {
    switch (encoding) {
      case 'identity':
        break
      case 'gzip':
      case 'x-gzip':
        decoders.push(createGunzip())
        break
      case 'deflate':
        decoders.push(createInflate())
        break
      case 'br':
        decoders.push(createBrotliDecompress())
        break
      case 'zstd':
        decoders.push(createZstdDecompress())
        break
      default:
        return null
    }
  }
  return decoders
}

// 建一个超限即报错的响应体限流 Transform（累计超 maxBytes 时抛错）
function createLimitTransform(maxBytes: number): Transform {
  let total = 0
  return new Transform({
    // 限流 Transform 的写入回调：累计字节数，超限回调传错、否则放行数据块
    transform(chunk: Buffer, _encoding, callback) {
      total += chunk.byteLength
      if (total > maxBytes) {
        callback(new SsrfBlockedError(`响应体过大: 超过 ${maxBytes} 字节`))
        return
      }
      callback(null, chunk)
    },
  })
}

/**
 * 拼响应处理管道：限流 + 内容解码串联进 PassThrough，解码时去掉 content-encoding/content-length 头。
 * @param incoming 上游响应流
 * @param headers 响应头
 * @param maxBytes 响应体上限字节数
 * @param onError 管道出错回调
 * @returns 目的地流与处理后的响应头
 */
function createResponsePipeline(
  incoming: http.IncomingMessage,
  headers: Headers,
  maxBytes: number,
  onError: (error: Error) => void,
): { stream: Readable; headers: Headers } {
  const decoders = contentDecoders(headers)
  const responseHeaders = new Headers(headers)
  if (decoders && decoders.length > 0) {
    responseHeaders.delete('content-encoding')
    responseHeaders.delete('content-length')
  }
  const transforms: Transform[] = [createLimitTransform(maxBytes), ...(decoders ?? [])]
  if (decoders && decoders.length > 0) transforms.push(createLimitTransform(maxBytes))
  const destination = new PassThrough()
  pipeline([incoming, ...transforms, destination], (error) => {
    if (error) onError(error)
  })
  return { stream: destination, headers: responseHeaders }
}

// 把响应流读完并拼成一个 Uint8Array（缓冲模式收响应体用）
async function collectResponseBody(stream: Readable): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []
  let total = 0
  for await (const value of stream) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array)
    chunks.push(chunk)
    total += chunk.byteLength
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return merged
}

// 信号已取消时抛错：优先用 signal 自带原因，否则抛标准 AbortError
function throwIfAborted(signal: AbortSignal | null | undefined): void {
  if (!signal?.aborted) return
  if (signal.reason instanceof Error) throw signal.reason
  throw new DOMException('The operation was aborted.', 'AbortError')
}

type RawResponse =
  | { kind: 'buffered'; status: number; headers: Headers; body: Uint8Array }
  | { kind: 'streaming'; status: number; headers: Headers; response: Response }

/**
 * 中枢 keep-alive 连接池（模块单例，http/https 各一份）。
 * maxSockets 32 封顶并发连接（治慢小步 4：此前 agent:false 每请求新建 TCP，
 * TIME_WAIT 与建连成本全压在 2 核与 api 的 accept 上）；maxFreeSockets 同为
 * 32，空闲 socket 不无界滞留。空闲回收靠上游 keepAliveTimeout 关连接后
 * Agent 自动摘除；stale socket 被掐的重试口径见 guardedFetch。
 */
const hubHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 32, maxFreeSockets: 32 })
const hubHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 32, maxFreeSockets: 32 })

/**
 * 中枢流式长连接池（SSE，2026-12-24 返修 ISSUE-2）：与普通池分开封顶。
 * 每条 SSE 全程占 1 个 socket 推流数分钟，共池时 32 条长流即可占满普通池、
 * 其余中枢请求排队至超时。流式池 maxSockets 同为 32（超出的 SSE 排队等
 * 响应头，受 headerTimeoutOnly 的头超时有界约束），maxFreeSockets 8——
 * 长流结束回池的空闲连接留少量复用即可。两池合计最坏 64 条到中枢的连接，
 * 2 核小机可承受；普通池口径不变。
 */
const hubStreamingHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 32, maxFreeSockets: 8 })
const hubStreamingHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 32, maxFreeSockets: 8 })

/**
 * 本跳是否走中枢连接池：须 hubKeepAlivePool 标记 + allowedHosts 精确命中
 * 本跳 host（通配 *. 不算）。不满足一律 false（agent:false 老口径）。
 * 满足时 hubStreamingPool 只决定进流式池还是普通池，不放宽入池条件。
 */
function hubPoolAgent(
  url: URL,
  hopHost: string,
  opts: GuardOptions,
): http.Agent | https.Agent | false {
  if (!opts.hubKeepAlivePool || !opts.allowedHosts) return false
  const exact = opts.allowedHosts.some(
    (h) => h.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '') === hopHost.toLowerCase(),
  )
  if (!exact) return false
  if (opts.hubStreamingPool) {
    return url.protocol === 'https:' ? hubStreamingHttpsAgent : hubStreamingHttpAgent
  }
  return url.protocol === 'https:' ? hubHttpsAgent : hubHttpAgent
}

/** 连接失败错误上携带的复用标记：true = 死在池中复用的 stale socket 上 */
type ConnectionFailureError = Error & { reusedSocket?: boolean }

/**
 * 唯一真正发出网络包的地方。HTTP/HTTPS 都把已校验 IP 交给 lookup 固定到 socket；
 * HTTPS 的 hostname/servername 保留原域名，证书校验仍由 node:https 完成。
 */
function requestOnce(args: {
  url: URL
  hostname: string
  pinnedIp: string
  method: string
  headers: Record<string, string>
  body: string | Uint8Array | undefined
  timeoutMs: number
  maxBytes: number
  signal?: AbortSignal | null
  bufferBody: boolean
  /**
   * true = 超时只覆盖响应头等待（2026-12-05 R68，视频流代理用）：
   * 头到位后清除计时器，不再设总超时，改由调用方的空闲看门狗接管。
   * false（默认）= 总超时贯穿全程，慢速分包也不能绕过 timeoutMs。
   */
  headerTimeoutOnly?: boolean
  /**
   * 连接池 Agent（仅中枢路由 hubPoolAgent 给出）；缺省 false = 每请求新建
   * 连接，外部 SSRF 路径与 safeFetch 恒走此口径。Agent 建新连接时 lookup
   * 钉 IP 照常透传生效（实测 Node 24），复用 socket 不重解析。
   */
  agent?: http.Agent | https.Agent | false
}): Promise<RawResponse> {
  const { url, hostname, pinnedIp, method, headers, body, timeoutMs, maxBytes, signal, bufferBody, headerTimeoutOnly, agent } = args
  const isHttps = url.protocol === 'https:'

  return new Promise<RawResponse>((resolvePromise, rejectPromise) => {
    const reqRef: { current?: http.ClientRequest } = {}
    const timerRef: { current?: ReturnType<typeof setTimeout> } = {}
    let incoming: http.IncomingMessage | undefined
    let attachedSocket: NodeJS.EventEmitter | undefined
    let cleanedUp = false
    let settled = false

    // socket 级 error 监听必须在连接归还 keep-alive 池前摘除，否则复用第 11 次即触发
    // MaxListenersExceededWarning，且闭包会持续驻留 incoming/req/headers 造成堆增长。
    const onSocketError = (error: Error) => {
      if (incoming) incoming.destroy(error)
      else fail(error)
    }
    const onSocket = (socket: NodeJS.EventEmitter) => {
      if (cleanedUp || attachedSocket === socket) return
      if (attachedSocket) attachedSocket.removeListener('error', onSocketError)
      attachedSocket = socket
      socket.on('error', onSocketError)
    }
    // 清理本次请求的定时器与全部监听（幂等）
    const cleanup = () => {
      if (cleanedUp) return
      cleanedUp = true
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = undefined
      }
      signal?.removeEventListener('abort', onAbort)
      reqRef.current?.removeListener('socket', onSocket)
      if (attachedSocket) {
        attachedSocket.removeListener('error', onSocketError)
        attachedSocket = undefined
      }
      if (incoming) {
        incoming.removeListener('end', cleanup)
        incoming.removeListener('close', cleanup)
        incoming.removeListener('error', cleanup)
      }
    }
    // 终结请求：只结算一次，标记后再销毁请求与响应流
    const terminate = (error: Error) => {
      const sock = attachedSocket
      const reqToDestroy = reqRef.current
      const incomingToDestroy = incoming
      cleanup()
      reqRef.current = undefined
      incoming = undefined
      // 先标记 settled，再 destroy；否则同步触发的 aborted/error 会覆盖原始超时或体积错误。
      if (!settled) {
        settled = true
        rejectPromise(error)
      }
      // 摘除 onSocketError 后随即 destroy(error) 时，socket 可能暂时无 error 监听而触发
      // 未捕获异常；仅在未关闭的 socket 上挂一次性吞错并在 close/error 先到者处双摘。
      if (sock && !(sock as { closed?: boolean }).closed) {
        let detached = false
        const detachIgnore = () => {
          if (detached) return
          detached = true
          sock.removeListener('error', ignoreDestroyError)
          sock.removeListener('close', detachIgnore)
        }
        const ignoreDestroyError = () => {
          detachIgnore()
        }
        sock.once('error', ignoreDestroyError)
        sock.once('close', detachIgnore)
        reqToDestroy?.destroy(error)
        incomingToDestroy?.destroy(error)
        return
      }
      reqToDestroy?.destroy(error)
      incomingToDestroy?.destroy(error)
    }
    // 取消信号触发时按信号原因终结请求
    const onAbort = () => {
      const reason = signal?.reason
      terminate(reason instanceof Error ? reason : new DOMException('The operation was aborted.', 'AbortError'))
    }
    // 请求失败入口：已结算则忽略，否则终结请求
    const fail = (error: Error) => {
      if (settled) return
      // 标记是否死在池中复用的 stale socket 上：guardedFetch 据此决定
      // 幂等方法换新连接重试、非幂等绝不重发（请求可能已被上游处理）。
      if (reqRef.current?.reusedSocket) {
        ;(error as ConnectionFailureError).reusedSocket = true
      }
      terminate(error)
    }
    // 缓冲模式收尾：响应体读完后结算为 buffered 结果
    const finishBuffered = (res: http.IncomingMessage, headers: Headers, body: Uint8Array) => {
      if (settled) return
      settled = true
      cleanup()
      reqRef.current = undefined
      incoming = undefined
      resolvePromise({
        kind: 'buffered',
        status: res.statusCode ?? 500,
        headers,
        body,
      })
    }

    const requestHeaders = { ...headers }
    // 每跳按真实 body 重算长度，避免重定向后残留旧 Content-Length/Transfer-Encoding。
    deleteHeader(requestHeaders, 'content-length')
    deleteHeader(requestHeaders, 'transfer-encoding')
    if (body !== undefined) {
      requestHeaders['content-length'] = String(typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength)
    }

    const requestOptions: https.RequestOptions = {
      hostname,
      port: url.port ? Number(url.port) : (isHttps ? 443 : 80),
      path: url.pathname + url.search,
      method,
      headers: requestHeaders,
      agent: agent ?? false,
      lookup: deferredPinnedLookup({ address: pinnedIp, family: isIP(pinnedIp) }),
      ...(isHttps && isIP(hostname) === 0 ? { servername: hostname } : {}),
    }
    // 钉扎只有一个已校验地址，关 Happy Eyeballs 多路建连（其失败路径会把
    // error 发在 socket 上不转发 req）。web 侧 @types/node 的 RequestOptions
    // 未声明该 net 连接项，故以索引赋值绕过字面量检查（运行时 Node 24 支持）。
    ;(requestOptions as Record<string, unknown>).autoSelectFamily = false

    // 收到响应后分流：无体响应直接放行，流式返回 Response，缓冲模式收完体再结算；声明超限直接拦截
    const onResponse = (res: http.IncomingMessage) => {
      incoming = res
      const status = res.statusCode ?? 500
      const hasNoBody = method === 'HEAD' || NO_RESPONSE_BODY_STATUS.has(status)
      const declared = Number(res.headers['content-length'] || '0')
      if (!hasNoBody && declared > maxBytes) {
        fail(new SsrfBlockedError(`响应体过大: ${declared} 字节`))
        return
      }

      try {
        const rawHeaders = incomingHeaders(res.rawHeaders)
        if (hasNoBody) res.resume()
        const { stream: bodyStream, headers: responseHeaders } = hasNoBody
          ? { stream: null, headers: rawHeaders }
          : createResponsePipeline(res, rawHeaders, maxBytes, (error) => {
              cleanup()
              fail(error)
            })

        if (!bufferBody) {
          const response = new Response(bodyStream ? Readable.toWeb(bodyStream) as unknown as ReadableStream<Uint8Array> : null, {
            status,
            statusText: res.statusMessage ?? '',
            headers: responseHeaders,
          })
          Object.defineProperty(response, 'url', { value: url.toString(), configurable: true })
          settled = true
          // headerTimeoutOnly 时头到位即停表：只清计时器，不解除 abort 监听——
          // 客户端断开仍要能掐断上游；超时责任交给调用方的空闲看门狗。
          // 默认（总超时）则继续计时，直到 body 读完/取消，慢速分包不能绕过总超时。
          if (headerTimeoutOnly) {
            if (timerRef.current) clearTimeout(timerRef.current)
          }
          res.once('end', cleanup)
          res.once('close', cleanup)
          res.once('error', cleanup)
          resolvePromise({ kind: 'streaming', status, headers: responseHeaders, response })
          return
        }

        void (bodyStream ? collectResponseBody(bodyStream) : Promise.resolve(new Uint8Array(0))).then((body) => {
          finishBuffered(res, responseHeaders, body)
        }, (error: unknown) => {
          fail(error instanceof Error ? error : new Error(String(error)))
        })
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)))
      }
    }

    reqRef.current = isHttps ? https.request(requestOptions, onResponse) : http.request(requestOptions, onResponse)
    const req = reqRef.current
    // socket 级 error 必须有监听：连接失败可能只发在 socket 上不转发 req，
    // 无监听会以 unhandled 'error' 打崩进程（与权威层同口径）；归还池前由 cleanup 摘除。
    req.on('socket', onSocket)
    req.on('error', (error) => {
      if (incoming) incoming.destroy(error)
      else fail(error)
    })
    timerRef.current = setTimeout(() => {
      terminate(new DOMException(`请求超时（${timeoutMs}ms）`, 'TimeoutError'))
    }, timeoutMs)

    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (body !== undefined) req.write(body)
    req.end()
  })
}

/**
 * 连接建立阶段的失败（可换下一个已校验 IP 重试）。
 *
 * 2026-11-27：架构重写把 guardedFetch 改成只钉 resolvedIps[0]，丢掉了 29da48a8
 * 的「多候选失败换下一个」防线——localhost 解析 ::1 在前、服务只绑 127.0.0.1
 * 时直接 ECONNREFUSED（CI 2026-11-25 ISR 阶段 502×60 的根因）。这里只把连接
 * 类错误列入可重试；SsrfBlockedError（安全拦截）、超时与调用方 abort 绝不重试。
 */
function isConnectionFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const code = (error as NodeJS.ErrnoException).code
  return (
    code === 'ECONNREFUSED' ||
    code === 'ECONNRESET' ||
    code === 'ENETUNREACH' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETDOWN' ||
    code === 'EADDRNOTAVAIL' ||
    code === 'ETIMEDOUT'
  )
}

// 算重定向后的方法：303 与 301/302 的 POST 一律转 GET，其余保持原方法
function redirectedMethod(method: string, status: number): string {
  if (status === 303 && method !== 'GET' && method !== 'HEAD') return 'GET'
  if ((status === 301 || status === 302) && method === 'POST') return 'GET'
  return method
}

// 重定向时剥掉敏感头（Authorization/Cookie 等），防止凭据跟到第三方
function stripSensitiveHeaders(headers: Record<string, string>): void {
  for (const key of Object.keys(headers)) {
    if (SENSITIVE_REDIRECT_HEADERS.has(key.toLowerCase())) delete headers[key]
  }
}

/**
 * 带 SSRF 防护的 fetch：手动跟随重定向，每一跳重新校验并固定 IP。
 * 返回结构与之前一致；自动解压响应，调用方仍可按解压后字节边读边截断。
 * @throws SsrfBlockedError 被防护拦截（调用方应转为 400 而非回源）
 */
export async function guardedFetch(
  rawUrl: string,
  options: Partial<GuardOptions> = {},
  init: RequestInit = {}
): Promise<GuardedFetchResult> {
  const opts = { ...DEFAULT_GUARD, ...options }
  // 取消信号两处入口都收：新架构的 init.signal（RequestInit）与历史 options.signal
  //（hub 代理等调用方按 HEAD 契约传在第二参）——漏掉任一路，客户端「停止」就穿透不到上游。
  const callSignal = opts.signal && init.signal
    ? AbortSignal.any([opts.signal, init.signal])
    : (opts.signal ?? init.signal ?? null)
  let current = new URL(rawUrl)
  assertUrlShape(current)
  const carriedHeaders = normalizeHeaders(init.headers, opts.userAgent)
  let method = (init.method ?? 'GET').toUpperCase()
  const prepared = await prepareBody(init.body)
  let body = prepared.data
  if (body !== undefined && (method === 'GET' || method === 'HEAD')) {
    throw new TypeError('Request with GET/HEAD method cannot have body.')
  }
  if (prepared.contentType && !hasHeader(carriedHeaders, 'content-type')) {
    carriedHeaders['content-type'] = prepared.contentType
  }

  for (let hop = 0; hop <= opts.maxRedirects; hop++) {
    throwIfAborted(callSignal)
    // 逐跳 host/端口钉死（SSRF 2026-11-25）：只在调用方给了白名单时才收紧，
    // 未给的调用方（favicon/rss 等）行为与历史逐字一致。
    const hopHost = current.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
    if (!isHostAllowed(hopHost, opts.allowedHosts)) {
      throw new SsrfBlockedError(`主机 ${hopHost} 不在域名白名单内`)
    }
    const hopPort = current.port ? Number(current.port) : current.protocol === 'https:' ? 443 : 80
    if (opts.allowedPorts && !opts.allowedPorts.includes(hopPort)) {
      throw new SsrfBlockedError(`端口 ${hopPort} 不在允许范围内`)
    }
    const resolvedIps = await resolveAndCheckAddresses(current, opts)
    const pinned = resolvedIps[0]
    if (!pinned) throw new SsrfBlockedError(`域名无可用地址: ${current.hostname}`)
    throwIfAborted(callSignal)

    const rawHost = current.hostname.replace(/^\[|\]$/g, '')
    const headers = { ...carriedHeaders, host: current.host }
    // 多候选连接失败换下一个已校验 IP（见 isConnectionFailure 注释）。
    // 仅在尚未收到任何响应字节时可重试：一旦拿到 result，响应体可能已被消费，
    // 此时再重试会重复副作用；安全拦截/超时/abort 一律不重试。
    // 中枢连接池 stale socket（上游已关空闲连接、复用时被掐）同理：
    // 幂等方法循环重试——api 重启/容器重建后池中可同时有多条 stale，
    // 只重试一次仍会抽到第二条而失败（2026-12-24 返修 ISSUE-1，探针实证）。
    // 每轮重试必销毁一条 distinct stale socket（Agent 已摘除），池中空闲
    // 上限 maxFreeSockets 32 天然有界；再加显式上限 32 兜底防病态上游。
    // 非幂等方法绝不重发——请求可能已被上游处理，重发即重复副作用，
    // 宁可把失败抛给调用方。新建连接上的连接失败维持既有换候选口径。
    let result: RawResponse | undefined
    let lastError: unknown
    let staleRetries = 0
    for (let i = 0; i < resolvedIps.length; i++) {
      const candidate = resolvedIps[i]!
      try {
        result = await requestOnce({
          url: current,
          hostname: rawHost,
          pinnedIp: candidate,
          method,
          headers,
          body: method === 'GET' || method === 'HEAD' ? undefined : body,
          timeoutMs: opts.timeoutMs,
          maxBytes: opts.maxBytes,
          signal: callSignal,
          bufferBody: false,
          // 流式长连接（视频流）可把超时收敛到响应头阶段，见 GuardOptions.headerTimeoutOnly
          headerTimeoutOnly: opts.headerTimeoutOnly ?? false,
          agent: hubPoolAgent(current, hopHost, opts),
        })
        break
      } catch (err) {
        if (!isConnectionFailure(err) || err === lastError) throw err
        const reusedSocket = (err as ConnectionFailureError).reusedSocket === true
        if (reusedSocket && !IDEMPOTENT_METHODS.has(method)) throw err
        lastError = err
        if (reusedSocket && staleRetries < 32) {
          staleRetries++
          i-- // 同一候选 IP 重试：下一轮或抽下一条 stale（再销毁）或走新连接
        }
        continue
      }
    }
    if (!result) throw lastError ?? new SsrfBlockedError(`域名无可用地址: ${current.hostname}`)
    if (result.kind !== 'streaming') throw new Error('SSRF 请求层返回了意外响应')
    const { response } = result

    // 2026-12-05 R73：只有 301/302/303/307/308 才跟随；其余 3xx 按终态返回。
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location')
      if (!location) return { response, finalUrl: current.toString() }
      await response.body?.cancel().catch(() => { /* 连接已断开时忽略 */ })
      if (hop >= opts.maxRedirects) throw new SsrfBlockedError(`重定向次数超过上限 (${opts.maxRedirects})`)
      const next = new URL(location, current)
      assertUrlShape(next)
      if (next.origin !== current.origin) stripSensitiveHeaders(carriedHeaders)
      const nextMethod = redirectedMethod(method, response.status)
      if (nextMethod === 'GET' && method !== 'GET') {
        body = undefined
        deleteHeader(carriedHeaders, 'content-type')
      }
      method = nextMethod
      current = next
      continue
    }
    return { response, finalUrl: current.toString() }
  }
  throw new SsrfBlockedError(`重定向次数超过上限 (${opts.maxRedirects})`)
}

/** 轻量预检（只做协议与字符串层判断，适合在发起请求前快速拒绝） */
export function isProbablySafeUrl(input: string): boolean {
  try {
    const u = new URL(input)
    assertUrlShape(u)
    const host = u.hostname.replace(/^\[|\]$/g, '')
    if (isIP(host) !== 0 && isBlockedIp(host)) return false
    return true
  } catch {
    return false
  }
}

/**
 * 边读边计数地读取响应体，超过上限立即中断。
 *
 * 为什么不能只信 Content-Length：分块传输（chunked）可以完全不发这个头，
 * 或者发一个远小于实际体量的假值。只做头部校验等于给攻击者留了一条
 * 「让服务端把 2GB 读进内存」的路 —— 必须按实际字节数截断。
 */
export async function readBodyLimited(response: Response, maxBytes: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const body = response.body
  if (!body) return { bytes: new Uint8Array(0), truncated: false }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        chunks.push(value.subarray(0, Math.max(0, value.byteLength - (total - maxBytes))))
        truncated = true
        break
      }
      chunks.push(value)
    }
  } finally {
    if (truncated) await reader.cancel().catch(() => { /* 截断后取消底层流，网络已中断时忽略残留异常 */ })
  }
  const merged = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0))
  let offset = 0
  for (const c of chunks) {
    merged.set(c, offset)
    offset += c.byteLength
  }
  return { bytes: merged, truncated }
}

/** 同 readBodyLimited，但按 UTF-8 解码为文本（用于 HTML 元数据抽取） */
export async function readTextLimited(response: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const { bytes, truncated } = await readBodyLimited(response, maxBytes)
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(bytes), truncated }
}

/* ==========================================================================
 * safeFetch：统一对外出口（2026-11-21 CodeQL 收敛点）
 * ========================================================================== */

/**
 * 严格域名白名单判断。
 *
 * 只支持精确域名与 *.example.com 子域通配；比较前统一小写并去掉端口与 IPv6 方括号，口径与 packages/ai/src/ssrf.ts 对齐。
 * 用严格比对而非 includes——`https://evil.com/?github.com` 这类 URL 的
 * query 里含目标域名，子串匹配会误放行。
 */
export function isHostAllowed(host: string, allowedHosts: readonly string[] | undefined): boolean {
  if (!allowedHosts || allowedHosts.length === 0) return true
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/:\d+$/, '')
  if (!h) return false
  for (const raw of allowedHosts) {
    const pattern = String(raw || '').toLowerCase().trim()
    if (!pattern) continue
    if (pattern === h) return true
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(2)
      if (h.endsWith('.' + suffix)) return true
    }
  }
  return false
}

export interface SafeFetchOptions extends Partial<GuardOptions> {
  method?: string
  headers?: Record<string, string>
  body?: string | URLSearchParams | undefined
}

export interface SafeFetchResult {
  ok: boolean
  status: number
  headers: Headers
  body: Uint8Array
  finalUrl: string
  pinnedIp: string | null
  redirects: string[]
}

/**
 * 统一的对外 HTTP 出口。
 *
 * 本实现与 packages/ai/src/ssrf.ts 的 safeFetch 行为同源，由
 * apps/web/test/ssrf-parity.test.ts 守两侧口径；但**不 import** workspace 包
 * ——overlay 是独立可部署的 vendored 底座，依赖边界禁止 @navhub/*。
 *
 * 五道防线：协议/凭据/端口白名单 → DNS 后 IP 黑名单 → lookup 连接级 IP 钉扎
 * （HTTPS 保留原 hostname 的 SNI/证书校验）→ 手动重定向逐跳校验 →
 * 硬超时 + 响应体积上限。
 */
export async function safeFetch(rawUrl: string, options: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const opts = { ...DEFAULT_GUARD, ...options }
  const allowedPorts = options.allowedPorts ?? [80, 443]
  let current = new URL(rawUrl)
  assertUrlShape(current)
  const redirects: string[] = []
  let method = (options.method ?? 'GET').toUpperCase()
  const prepared = await prepareBody(options.body)
  let body = prepared.data
  if (body !== undefined && (method === 'GET' || method === 'HEAD')) {
    throw new TypeError('Request with GET/HEAD method cannot have body.')
  }
  const carriedHeaders = normalizeHeaders(options.headers, opts.userAgent)
  if (prepared.contentType && !hasHeader(carriedHeaders, 'content-type')) {
    carriedHeaders['content-type'] = prepared.contentType
  }

  for (let hop = 0; hop <= opts.maxRedirects; hop++) {
    assertUrlShape(current)
    const port = current.port ? Number(current.port) : current.protocol === 'https:' ? 443 : 80
    if (!allowedPorts.includes(port)) throw new SsrfBlockedError(`端口 ${port} 不在允许范围内`)

    const rawHost = current.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
    if (!isHostAllowed(rawHost, options.allowedHosts)) {
      throw new SsrfBlockedError(`主机 ${rawHost} 不在域名白名单内`)
    }
    const resolvedIps = await resolveAndCheckAddresses(current, opts)
    const pinned = resolvedIps[0] ?? (isIP(rawHost) ? rawHost : null)
    if (!pinned) throw new SsrfBlockedError(`域名无可用地址: ${current.hostname}`)

    const hostname = current.hostname.replace(/^\[|\]$/g, '')
    const headers = { ...carriedHeaders, host: current.host }
    const result = await requestOnce({
      url: current,
      hostname,
      pinnedIp: pinned,
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
      timeoutMs: opts.timeoutMs,
      maxBytes: opts.maxBytes,
      signal: opts.signal ?? null,
      bufferBody: true,
      // 不传 agent：safeFetch 恒 agent:false，即使调用方 spread 了 hubGuardOptions
      // 也不入中枢池（对外出口不跨策略复用连接）。
    })
    if (result.kind !== 'buffered') throw new Error('SSRF 请求层返回了意外响应')

    // 2026-12-05 R73：只有 301/302/303/307/308 才跟随；其余 3xx 按终态返回。
    if (REDIRECT_STATUSES.has(result.status)) {
      const location = result.headers.get('location')
      if (!location) return finishSafe(result, current.toString(), pinned, redirects)
      if (redirects.length >= opts.maxRedirects) {
        throw new SsrfBlockedError(`重定向次数超过上限 (${opts.maxRedirects})`)
      }
      const next = new URL(location, current)
      assertUrlShape(next)
      redirects.push(current.toString())
      if (next.origin !== current.origin) stripSensitiveHeaders(carriedHeaders)
      const nextMethod = redirectedMethod(method, result.status)
      if (nextMethod === 'GET' && method !== 'GET') {
        body = undefined
        deleteHeader(carriedHeaders, 'content-type')
      }
      method = nextMethod
      current = next
      continue
    }
    return finishSafe(result, current.toString(), pinned, redirects)
  }
  throw new SsrfBlockedError(`重定向次数超过上限 (${opts.maxRedirects})`)
}

// 把已校验的响应拼成统一的安全取数结果（ok 按 2xx 判定）
function finishSafe(
  response: { status: number; headers: Headers; body: Uint8Array },
  finalUrl: string,
  pinnedIp: string | null,
  redirects: string[],
): SafeFetchResult {
  return {
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
    headers: response.headers,
    body: response.body,
    finalUrl,
    pinnedIp,
    redirects,
  }
}

/* ==========================================================================
 * 中枢代理专用：host 钉死（SSRF 2026-11-25）
 * ========================================================================== */

/**
 * 中枢代理的守卫配置：把出站 host 钉死到 HUB_BASE 的 hostname、端口钉死到
 * HUB_BASE 的端口（另放行 80/443，容纳同 host 的 http↔https 跳转）。
 *
 * 为什么 allowPrivateNetworks: true 在这里是安全的：
 * 中枢本就是 localhost:8787 / docker 内网主机名，默认的私网拦截会自断代理。
 * host 来自服务端 env（不是用户输入），用户只能改路径与查询串；host 被
 * allowedHosts 钉死后，解析目标只能是该 hostname 自己的地址——攻击者无法
 * 借此让服务端去解析/连接任意内网地址（含 169.254.169.254 云元数据）。
 * 注意：allowPrivateNetworks 会连带放行云元数据段（2026-11-21 发现），
 * 所以本配置**只许**与 allowedHosts 联用，绝不单独传给用户可控 host 的调用。
 */
export function hubGuardOptions(base: string): Partial<GuardOptions> {
  const u = new URL(base)
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80
  return {
    allowPrivateNetworks: true,
    allowedHosts: [u.hostname],
    allowedPorts: [...new Set([port, 80, 443])],
    // 中枢是固定内网 host、高频 BFF 代理：走 keep-alive 连接池（治慢小步 4）。
    // 入池仍须本跳 host 精确命中 allowedHosts，见 hubPoolAgent。
    hubKeepAlivePool: true,
  }
}

/** 路径段校验：拒绝空段、'.'/'..'、反斜杠与 '?/#'（编进段里会改写 URL 结构）。 */
function assertHubPathSegment(seg: string): void {
  if (
    !seg ||
    seg === '.' ||
    seg === '..' ||
    seg.includes('\\') ||
    seg.includes('?') ||
    seg.includes('#')
  ) {
    throw new SsrfBlockedError(`非法路径段: ${seg}`)
  }
}

/**
 * 把用户可控路径段拼进中枢 URL（host 钉死版）。
 *
 * 每段单独 encodeURIComponent 后再拼——段里的 '/'、'%'、'?'、'#' 都失去结构意义；
 * '.'/'..' 段在编码前就拒绝（URL 解析器会把 %2E 也当成 dot 段规范化，单靠
 * 编码拦不住穿越）。拼完断言 hostname 仍等于 base 的 hostname。
 * search 只能是查询串（可带或不带前导 '?'），含 '#' 即拒。
 */
export function buildPinnedHubUrl(base: string, segments: readonly string[], search = ''): URL {
  const baseUrl = new URL(base)
  for (const seg of segments) assertHubPathSegment(seg)
  if (search.includes('#')) {
    throw new SsrfBlockedError('查询串含非法字符')
  }
  const url = new URL('/api/' + segments.map((s) => encodeURIComponent(s)).join('/'), baseUrl)
  if (url.hostname.toLowerCase() !== baseUrl.hostname.toLowerCase()) {
    throw new SsrfBlockedError('目标主机不在允许范围内')
  }
  if (search) url.search = search.startsWith('?') ? search.slice(1) : search
  return url
}

/**
 * 校验 hubGet/hubGetProbe 的 path（调用方传入，至少一处带用户污点）并拼成 URL。
 *
 * 必须以单个 '/' 开头：'//evil.com/x' 会被 URL 解析成跨 host，绝对 URL 与
 * 反斜杠（http(s) 下解析器把 '\' 当 '/'）同理拒绝；'.'/'..' 段在解码后逐段
 * 检查（'%2e%2e' 也算穿越）；拼完断言 hostname 未变。
 * 抛 SsrfBlockedError，由 hubGet/hubGetProbe 的既有 catch 收敛为 null/failed。
 */
export function buildHubUrl(base: string, path: string): URL {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.includes('#')) {
    throw new SsrfBlockedError('非法中枢路径')
  }
  const rawPath = path.split('?')[0] ?? ''
  for (const seg of rawPath.split('/')) {
    let decoded = seg
    try {
      decoded = decodeURIComponent(seg)
    } catch {
      throw new SsrfBlockedError('非法中枢路径')
    }
    if (decoded === '.' || decoded === '..') {
      throw new SsrfBlockedError('非法中枢路径')
    }
  }
  const baseUrl = new URL(base)
  const url = new URL(path, baseUrl)
  if (url.hostname.toLowerCase() !== baseUrl.hostname.toLowerCase()) {
    throw new SsrfBlockedError('目标主机不在允许范围内')
  }
  return url
}
