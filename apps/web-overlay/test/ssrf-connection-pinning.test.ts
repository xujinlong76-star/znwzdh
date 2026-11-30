import http from 'node:http'
import https from 'node:https'
import { generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { brotliCompressSync, deflateSync, gzipSync, zstdCompressSync } from 'node:zlib'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_GUARD,
  guardedFetch,
  isAlwaysBlockedIp,
  pinnedLookup,
  resolveAndCheck,
  safeFetch,
  SsrfBlockedError,
} from '../src/lib/ssrf-guard'

const dns = vi.hoisted(() => ({
  byHost: new Map<string, Array<{ address: string; family: number }>>(),
  rebindCalls: 0,
}))

/* ------------------------------------------------------------------ */
/* 自签测试证书：运行时现生现用（S-06）。                               */
/*                                                                     */
/* 旧实现把 RSA-2048 CA 私钥 + 自签证书以 PEM 常量写进仓库。虽然只是   */
/* 测试夹具、也只用于本地回环，但 CA:TRUE 的私钥进了 git 历史就洗不掉， */
/* 任何拿到它的人都能签发一张受害方信任的 localhost 证书。现在每次运行 */
/* 都用纯 node:crypto 现场生成：generateKeyPairSync 产密钥对，再手写  */
/* 最小 DER 编码拼一枚自签 X.509（CN=localhost、SAN 覆盖测试域名、     */
/* basicConstraints CA:TRUE、keyUsage 含 keyCertSign、10 年有效期），   */
/* 私钥只存在内存，从不落盘、不进仓库。                                */
/* 不调 openssl：CI 与部分开发机没有 openssl 二进制，旧的               */
/* execFile('openssl', ...) 方案曾把 TLS 用例直接变成 skipped。        */
/* ------------------------------------------------------------------ */

function derLength(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n])
  const bytes: number[] = []
  let v = n
  while (v > 0) {
    bytes.unshift(v & 0xff)
    v >>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content])
}

function derOid(oid: string): Buffer {
  const arcs = oid.split('.').map(Number)
  const first = Buffer.from([40 * (arcs[0] ?? 0) + (arcs[1] ?? 0)])
  const rest: number[] = []
  for (const arc of arcs.slice(2)) {
    const chunks: number[] = [arc & 0x7f]
    let v = arc >> 7
    while (v > 0) {
      chunks.unshift((v & 0x7f) | 0x80)
      v >>= 7
    }
    rest.push(...chunks)
  }
  return derTlv(0x06, Buffer.concat([first, Buffer.from(rest)]))
}

function derUtf8String(value: string): Buffer {
  return derTlv(0x0c, Buffer.from(value, 'utf8'))
}

function derUtcTime(date: Date): Buffer {
  const p = (n: number) => String(n).padStart(2, '0')
  const text =
    `${String(date.getUTCFullYear()).slice(2)}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}` +
    `${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`
  return derTlv(0x17, Buffer.from(text, 'ascii'))
}

function derName(commonName: string): Buffer {
  return derTlv(
    0x30,
    derTlv(
      0x31,
      derTlv(0x30, Buffer.concat([derOid('2.5.4.3'), derUtf8String(commonName)])),
    ),
  )
}

function derPem(label: string, der: Buffer): string {
  const b64 = der.toString('base64')
  const lines = b64.match(/.{1,64}/g) ?? []
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`
}

/**
 * 生成一枚自签测试证书（CN=localhost）及配套私钥。
 * dnsNames/ipAddresses 进 SAN；返回 PEM 字符串，仅供本次测试进程使用。
 */
function generateLocalhostTestCert(
  dnsNames: string[],
  ipAddresses: string[],
): { key: string; cert: string } {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' })
  const signatureAlgorithm = derTlv(
    0x30,
    Buffer.concat([derOid('1.2.840.113549.1.1.11'), derTlv(0x05, Buffer.alloc(0))]),
  )
  const serialBytes = randomBytes(8)
  const serial = derTlv(
    0x02,
    (serialBytes[0] ?? 0) >= 0x80
      ? Buffer.concat([Buffer.from([0]), serialBytes])
      : serialBytes,
  )
  const now = new Date()
  const notAfter = new Date(now.getTime() + 10 * 365 * 24 * 60 * 60 * 1000)
  const validity = derTlv(
    0x30,
    Buffer.concat([
      derUtcTime(new Date(now.getTime() - 24 * 60 * 60 * 1000)),
      derUtcTime(notAfter),
    ]),
  )
  const sanEntries: Buffer[] = []
  for (const name of dnsNames) sanEntries.push(derTlv(0x82, Buffer.from(name, 'ascii')))
  for (const ip of ipAddresses) {
    sanEntries.push(derTlv(0x87, Buffer.from(ip.split('.').map(Number))))
  }
  const extensions = derTlv(
    0x30,
    Buffer.concat([
      derTlv(
        0x30,
        Buffer.concat([
          derOid('2.5.29.19'),
          derTlv(0x01, Buffer.from([0xff])),
          derTlv(0x04, derTlv(0x30, derTlv(0x01, Buffer.from([0xff])))),
        ]),
      ),
      derTlv(
        0x30,
        Buffer.concat([
          derOid('2.5.29.15'),
          derTlv(0x01, Buffer.from([0xff])),
          derTlv(0x04, derTlv(0x03, Buffer.from([0x02, 0xa4]))),
        ]),
      ),
      derTlv(
        0x30,
        Buffer.concat([
          derOid('2.5.29.17'),
          derTlv(0x04, derTlv(0x30, Buffer.concat(sanEntries))),
        ]),
      ),
    ]),
  )
  const tbs = derTlv(
    0x30,
    Buffer.concat([
      derTlv(0xa0, derTlv(0x02, Buffer.from([2]))),
      serial,
      signatureAlgorithm,
      derName('localhost'),
      validity,
      derName('localhost'),
      spkiDer,
      derTlv(0xa3, extensions),
    ]),
  )
  const signature = sign('sha256', tbs, privateKey)
  const certDer = derTlv(
    0x30,
    Buffer.concat([
      tbs,
      signatureAlgorithm,
      derTlv(0x03, Buffer.concat([Buffer.from([0]), signature])),
    ]),
  )
  return { key: keyPem, cert: derPem('CERTIFICATE', certDer) }
}

// 每次运行现生现用：私钥只存在内存，不落盘、不进仓库。
const { key: TLS_TEST_KEY, cert: TLS_TEST_CERT } = generateLocalhostTestCert(
  ['localhost', 'rebind.local.test'],
  ['127.0.0.1'],
)

vi.mock('node:dns/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:dns/promises')>()
  return {
    ...actual,
    lookup: async (hostname: string, options?: unknown) => {
      const fixed = dns.byHost.get(hostname)
      if (fixed) return fixed
      if (hostname === 'rebind.local.test') {
        dns.rebindCalls++
        // 第一次校验得到环回测试服务器；若旧 HTTPS 实现复查 DNS，第二次会变成元数据地址。
        return dns.rebindCalls === 1
          ? [{ address: '127.0.0.1', family: 4 }]
          : [{ address: '169.254.169.254', family: 4 }]
      }
      return actual.lookup(hostname, options as never)
    },
  }
})

const RESOLVE_OPTS = { ...DEFAULT_GUARD, timeoutMs: 1_000 }

beforeEach(() => {
  dns.byHost.clear()
  dns.rebindCalls = 0
  dns.byHost.set('localhost', [
    { address: '127.0.0.1', family: 4 },
    { address: '::1', family: 6 },
  ])
})

afterEach(() => {
  vi.restoreAllMocks()
})

afterAll(() => {
  dns.byHost.clear()
  vi.resetModules()
})

async function listen(server: http.Server | https.Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return (server.address() as AddressInfo).port
}

async function closeServer(server: http.Server | https.Server): Promise<void> {
  if (!server.listening) return
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
    server.closeAllConnections()
  })
}

function echoRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
  const chunks: Buffer[] = []
  req.on('data', (chunk: Buffer) => chunks.push(chunk))
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      method: req.method,
      body: Buffer.concat(chunks).toString('utf8'),
      host: req.headers.host,
      authorization: req.headers.authorization ?? null,
      cookie: req.headers.cookie ?? null,
      proxyAuthorization: req.headers['proxy-authorization'] ?? null,
      remoteAddress: req.socket.remoteAddress,
      remotePort: req.socket.remotePort,
      url: req.url,
    }))
  })
}

describe('overlay SSRF 连接级 pinning', () => {
  it('pinnedLookup 同时兼容单地址和 Node 24 all:true 回调', () => {
    const lookup = pinnedLookup({ address: '127.0.0.1', family: 4 })
    let single: unknown
    let singleFamily: number | undefined
    lookup('ignored.example', {}, (error, address, family) => {
      expect(error).toBeNull()
      single = address
      singleFamily = family
    })
    expect(single).toBe('127.0.0.1')
    expect(singleFamily).toBe(4)

    let all: unknown
    lookup('ignored.example', { all: true, autoSelectFamily: true } as never, (error, address, family) => {
      expect(error).toBeNull()
      all = address
      expect(family).toBeUndefined()
    })
    expect(all).toEqual([{ address: '127.0.0.1', family: 4 }])
  })

  it.each(['safeFetch', 'guardedFetch'] as const)('%s 用真实 node:http 固定 IP、保留 Host 并返回 Response 兼容结构', async (kind) => {
    const server = http.createServer(echoRequest)
    const port = await listen(server)
    const originalRequest = http.request
    let seenOptions: http.RequestOptions | undefined
    vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions, callback?: (res: http.IncomingMessage) => void) => {
      seenOptions = options
      return originalRequest(options, callback)
    }) as typeof http.request)

    try {
      const url = `http://localhost:${port}/echo?x=1`
      if (kind === 'safeFetch') {
        const result = await safeFetch(url, {
          allowPrivateNetworks: true,
          allowedPorts: [port],
          timeoutMs: 2_000,
        })
        const echo = JSON.parse(new TextDecoder().decode(result.body))
        expect(result.status).toBe(200)
        expect(result.pinnedIp).toBe('127.0.0.1')
        expect(echo).toMatchObject({ host: `localhost:${port}`, remoteAddress: '127.0.0.1', url: '/echo?x=1' })
      } else {
        const result = await guardedFetch(url, { allowPrivateNetworks: true, timeoutMs: 2_000 })
        const echo = await result.response.json()
        expect(result.response).toBeInstanceOf(Response)
        expect(result.response.url).toBe(url)
        expect(result.finalUrl).toBe(url)
        expect(echo).toMatchObject({ host: `localhost:${port}`, remoteAddress: '127.0.0.1', url: '/echo?x=1' })
      }
      expect(seenOptions).toMatchObject({ hostname: 'localhost', port, agent: false })
      expect(typeof seenOptions?.lookup).toBe('function')
    } finally {
      await closeServer(server)
    }
  })

  it.each(['safeFetch', 'guardedFetch'] as const)('%s 连续请求不复用 socket', async (kind) => {
    const sockets = new Set<number>()
    const server = http.createServer((req, res) => {
      sockets.add(req.socket.remotePort ?? -1)
      res.end('ok')
    })
    const port = await listen(server)
    try {
      for (let i = 0; i < 2; i++) {
        if (kind === 'safeFetch') {
          await safeFetch(`http://127.0.0.1:${port}/${i}`, {
            allowPrivateNetworks: true,
            allowedPorts: [port],
            timeoutMs: 2_000,
          })
        } else {
          const { response } = await guardedFetch(`http://127.0.0.1:${port}/${i}`, {
            allowPrivateNetworks: true,
            timeoutMs: 2_000,
          })
          await response.text()
        }
      }
      expect(sockets.size).toBe(2)
    } finally {
      await closeServer(server)
    }
  })

  it.each(['safeFetch', 'guardedFetch'] as const)('%s 只解析一次，DNS 重绑定不会改变实际连接目标', async (kind) => {
    const server = http.createServer((_req, res) => res.end('pinned-ok'))
    const port = await listen(server)
    try {
      const result = kind === 'safeFetch'
        ? await safeFetch(`http://rebind.local.test:${port}/`, {
            allowPrivateNetworks: true,
            allowedPorts: [port],
            timeoutMs: 2_000,
          })
        : await guardedFetch(`http://rebind.local.test:${port}/`, {
            allowPrivateNetworks: true,
            timeoutMs: 2_000,
          })
      const status = 'status' in result ? result.status : result.response.status
      expect(status).toBe(200)
      expect(dns.rebindCalls).toBe(1)
    } finally {
      await closeServer(server)
    }
  })
})

describe('overlay SSRF 私网与永久阻断地址', () => {
  it('allowPrivateNetworks=true 仍解析并放行普通私网 DNS', async () => {
    dns.byHost.set('private.local.test', [{ address: '127.0.0.1', family: 4 }])
    await expect(resolveAndCheck(new URL('http://private.local.test/'), {
      ...RESOLVE_OPTS,
      allowPrivateNetworks: true,
    })).resolves.toBeUndefined()
    await expect(resolveAndCheck(new URL('http://private.local.test/'), RESOLVE_OPTS)).rejects.toThrow(/受保护/)
  })

  it('allowPrivateNetworks=true 对混合 DNS 结果 fail-closed', async () => {
    dns.byHost.set('mixed.local.test', [
      { address: '127.0.0.1', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ])
    await expect(resolveAndCheck(new URL('http://mixed.local.test/'), {
      ...RESOLVE_OPTS,
      allowPrivateNetworks: true,
    })).rejects.toThrow(/受保护/)
  })

  it.each([
    '169.254.169.254',
    '100.100.100.200',
    'fd00:ec2::254',
    'fd00:0ec2:0000:0000:0000:0000:0000:0254',
    '::ffff:169.254.169.254',
    '64:ff9b::a9fe:a9fe',
    'fe80::1',
  ])('永久阻断 %s，即使显式放行私网', async (address) => {
    expect(isAlwaysBlockedIp(address)).toBe(true)
    const host = address.includes(':') ? `[${address}]` : address
    await expect(resolveAndCheck(new URL(`http://${host}/`), {
      ...RESOLVE_OPTS,
      allowPrivateNetworks: true,
    })).rejects.toBeInstanceOf(SsrfBlockedError)
  })

  it('域名解析到 IPv6 云元数据时也拒绝', async () => {
    dns.byHost.set('metadata.local.test', [{ address: 'fd00:ec2::254', family: 6 }])
    await expect(resolveAndCheck(new URL('http://metadata.local.test/'), {
      ...RESOLVE_OPTS,
      allowPrivateNetworks: true,
    })).rejects.toThrow(/受保护/)
  })
})

describe('overlay SSRF 手动重定向', () => {
  it.each(['safeFetch', 'guardedFetch'] as const)('%s 同源 307 保留方法/body/敏感头，跨源 302 剥离并降级为 GET', async (kind) => {
    const second = http.createServer(echoRequest)
    const secondPort = await listen(second)
    const first = http.createServer((req, res) => {
      if (req.url === '/same-307') {
        res.writeHead(307, { location: '/echo' })
        res.end()
        return
      }
      if (req.url === '/cross-302') {
        res.writeHead(302, { location: `http://localhost:${secondPort}/echo` })
        res.end()
        return
      }
      echoRequest(req, res)
    })
    const firstPort = await listen(first)
    const headers = {
      authorization: 'Bearer secret',
      cookie: 'session=secret',
      'proxy-authorization': 'Basic secret',
      'content-type': 'text/plain',
    }

    try {
      const sameUrl = `http://localhost:${firstPort}/same-307`
      const same = kind === 'safeFetch'
        ? await (async () => {
            const result = await safeFetch(sameUrl, {
              method: 'POST', body: 'payload', headers,
              allowPrivateNetworks: true, allowedPorts: [firstPort], timeoutMs: 2_000,
            })
            return { data: JSON.parse(new TextDecoder().decode(result.body)), finalUrl: result.finalUrl, redirects: result.redirects }
          })()
        : await (async () => {
            const result = await guardedFetch(sameUrl, { allowPrivateNetworks: true, timeoutMs: 2_000 }, {
              method: 'POST', body: 'payload', headers,
            })
            return { data: await result.response.json(), finalUrl: result.finalUrl, redirects: [] }
          })()
      expect(same.data).toMatchObject({
        method: 'POST', body: 'payload', authorization: 'Bearer secret',
        cookie: 'session=secret', proxyAuthorization: 'Basic secret',
      })
      expect(same.finalUrl).toBe(`http://localhost:${firstPort}/echo`)
      if (kind === 'safeFetch') expect(same.redirects).toEqual([sameUrl])

      const crossUrl = `http://localhost:${firstPort}/cross-302`
      const cross = kind === 'safeFetch'
        ? await (async () => {
            const result = await safeFetch(crossUrl, {
              method: 'POST', body: 'payload', headers,
              allowPrivateNetworks: true, allowedPorts: [firstPort, secondPort], timeoutMs: 2_000,
            })
            return { data: JSON.parse(new TextDecoder().decode(result.body)), finalUrl: result.finalUrl }
          })()
        : await (async () => {
            const result = await guardedFetch(crossUrl, { allowPrivateNetworks: true, timeoutMs: 2_000 }, {
              method: 'POST', body: 'payload', headers,
            })
            return { data: await result.response.json(), finalUrl: result.finalUrl }
          })()
      expect(cross.data).toMatchObject({
        method: 'GET', body: '', authorization: null, cookie: null, proxyAuthorization: null,
      })
      expect(cross.finalUrl).toBe(`http://localhost:${secondPort}/echo`)
    } finally {
      await closeServer(first)
      await closeServer(second)
    }
  })

  it('safeFetch 每跳重验域名白名单、协议、端口与 DNS', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(302, { location: 'file:///etc/passwd' })
      res.end()
    })
    const port = await listen(server)
    try {
      await expect(safeFetch(`http://localhost:${port}/`, {
        allowPrivateNetworks: true, allowedPorts: [port], allowedHosts: ['localhost'],
      })).rejects.toThrow(/协议不允许/)

      server.removeAllListeners('request')
      server.on('request', (_req, res) => {
        res.writeHead(302, { location: 'http://localhost:22/' })
        res.end()
      })
      await expect(safeFetch(`http://localhost:${port}/`, {
        allowPrivateNetworks: true, allowedPorts: [port], allowedHosts: ['localhost'],
      })).rejects.toThrow(/端口/)

      server.removeAllListeners('request')
      server.on('request', (_req, res) => {
        res.writeHead(302, { location: 'http://other.local.test/' })
        res.end()
      })
      await expect(safeFetch(`http://localhost:${port}/`, {
        allowPrivateNetworks: true, allowedPorts: [port, 80], allowedHosts: ['localhost'],
      })).rejects.toThrow(/白名单/)

      dns.byHost.set('metadata.local.test', [{ address: '169.254.169.254', family: 4 }])
      server.removeAllListeners('request')
      server.on('request', (_req, res) => {
        res.writeHead(302, { location: 'http://metadata.local.test/' })
        res.end()
      })
      await expect(safeFetch(`http://localhost:${port}/`, {
        allowPrivateNetworks: true, allowedPorts: [port, 80], timeoutMs: 2_000,
      })).rejects.toThrow(/受保护/)
    } finally {
      await closeServer(server)
    }
  })

  it('guardedFetch 每跳重验协议/端口，并限制重定向次数', async () => {
    const server = http.createServer((req, res) => {
      if (req.url === '/protocol') {
        res.writeHead(302, { location: 'file:///etc/passwd' })
      } else if (req.url === '/port') {
        res.writeHead(302, { location: 'http://localhost:22/' })
      } else {
        res.writeHead(302, { location: '/loop' })
      }
      res.end()
    })
    const port = await listen(server)
    try {
      await expect(guardedFetch(`http://localhost:${port}/protocol`, { allowPrivateNetworks: true })).rejects.toThrow(/协议不允许/)
      await expect(guardedFetch(`http://localhost:${port}/port`, { allowPrivateNetworks: true })).rejects.toThrow(/端口/)
      await expect(guardedFetch(`http://localhost:${port}/loop`, {
        allowPrivateNetworks: true, maxRedirects: 1,
      })).rejects.toThrow(/重定向次数/)
    } finally {
      await closeServer(server)
    }
  })
})

describe('overlay SSRF 响应限制与超时', () => {
  it('safeFetch 与 guardedFetch 都拒绝 chunked 超限', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain', 'transfer-encoding': 'chunked' })
      res.end('x'.repeat(100))
    })
    const port = await listen(server)
    try {
      await expect(safeFetch(`http://127.0.0.1:${port}/`, {
        allowPrivateNetworks: true, allowedPorts: [port], maxBytes: 10,
      })).rejects.toThrow(/响应体过大/)
      const { response } = await guardedFetch(`http://127.0.0.1:${port}/`, {
        allowPrivateNetworks: true, maxBytes: 10,
      })
      await expect(response.text()).rejects.toThrow(/响应体过大/)
    } finally {
      await closeServer(server)
    }
  })

  it.each([
    ['gzip', gzipSync],
    ['deflate', deflateSync],
    ['br', brotliCompressSync],
    ['zstd', zstdCompressSync],
  ] as const)('safeFetch 与 guardedFetch 都解压 %s 响应并移除实体编码头', async (encoding, compress) => {
    const server = http.createServer((_req, res) => {
      const body = compress(Buffer.from('compressed-ok'))
      res.writeHead(200, {
        'content-type': 'text/plain',
        'content-encoding': encoding,
        'content-length': String(body.byteLength),
      })
      res.end(body)
    })
    const port = await listen(server)
    try {
      const safe = await safeFetch(`http://127.0.0.1:${port}/`, {
        allowPrivateNetworks: true, allowedPorts: [port], maxBytes: 1024,
      })
      expect(new TextDecoder().decode(safe.body)).toBe('compressed-ok')
      expect(safe.headers.get('content-encoding')).toBeNull()
      expect(safe.headers.get('content-length')).toBeNull()

      const { response } = await guardedFetch(`http://127.0.0.1:${port}/`, {
        allowPrivateNetworks: true, maxBytes: 1024,
      })
      expect(await response.text()).toBe('compressed-ok')
      expect(response.headers.get('content-encoding')).toBeNull()
      expect(response.headers.get('content-length')).toBeNull()
    } finally {
      await closeServer(server)
    }
  })

  it('多 Content-Encoding 按相反顺序解码', async () => {
    const server = http.createServer((_req, res) => {
      const body = brotliCompressSync(gzipSync(Buffer.from('stacked-ok')))
      res.writeHead(200, { 'content-encoding': 'gzip, br', 'content-length': String(body.byteLength) })
      res.end(body)
    })
    const port = await listen(server)
    try {
      const safe = await safeFetch(`http://127.0.0.1:${port}/`, {
        allowPrivateNetworks: true, allowedPorts: [port], maxBytes: 1024,
      })
      expect(new TextDecoder().decode(safe.body)).toBe('stacked-ok')
      const { response } = await guardedFetch(`http://127.0.0.1:${port}/`, {
        allowPrivateNetworks: true, maxBytes: 1024,
      })
      expect(await response.text()).toBe('stacked-ok')
    } finally {
      await closeServer(server)
    }
  })

  it('未知 Content-Encoding 保留原始字节和响应头', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-encoding': 'future-codec', 'content-length': '6' })
      res.end('opaque')
    })
    const port = await listen(server)
    try {
      const safe = await safeFetch(`http://127.0.0.1:${port}/`, {
        allowPrivateNetworks: true, allowedPorts: [port], maxBytes: 1024,
      })
      expect(new TextDecoder().decode(safe.body)).toBe('opaque')
      expect(safe.headers.get('content-encoding')).toBe('future-codec')
      const { response } = await guardedFetch(`http://127.0.0.1:${port}/`, {
        allowPrivateNetworks: true, maxBytes: 1024,
      })
      expect(await response.text()).toBe('opaque')
      expect(response.headers.get('content-encoding')).toBe('future-codec')
    } finally {
      await closeServer(server)
    }
  })

  it('压缩响应按解压后字节执行上限，挡住压缩炸弹', async () => {
    const server = http.createServer((_req, res) => {
      const body = gzipSync(Buffer.from('x'.repeat(100)))
      res.writeHead(200, { 'content-encoding': 'gzip', 'content-length': String(body.byteLength) })
      res.end(body)
    })
    const port = await listen(server)
    try {
      await expect(safeFetch(`http://127.0.0.1:${port}/`, {
        allowPrivateNetworks: true, allowedPorts: [port], maxBytes: 50,
      })).rejects.toThrow(/响应体过大/)
      const { response } = await guardedFetch(`http://127.0.0.1:${port}/`, {
        allowPrivateNetworks: true, maxBytes: 50,
      })
      await expect(response.text()).rejects.toThrow(/响应体过大/)
    } finally {
      await closeServer(server)
    }
  })

  it('Content-Length 超限在读取前拒绝', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-length': '100' })
      res.end('x'.repeat(100))
    })
    const port = await listen(server)
    try {
      await expect(safeFetch(`http://127.0.0.1:${port}/`, {
        allowPrivateNetworks: true, allowedPorts: [port], maxBytes: 10,
      })).rejects.toThrow(/响应体过大/)
      await expect(guardedFetch(`http://127.0.0.1:${port}/`, {
        allowPrivateNetworks: true, maxBytes: 10,
      })).rejects.toThrow(/响应体过大/)
    } finally {
      await closeServer(server)
    }
  })

  it.each(['safeFetch', 'guardedFetch'] as const)('%s 的总超时不会被持续分包重置', async (kind) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.write('x')
      const interval = setInterval(() => res.write('x'), 20)
      res.once('close', () => clearInterval(interval))
    })
    const port = await listen(server)
    try {
      const started = Date.now()
      const pending = kind === 'safeFetch'
        ? safeFetch(`http://127.0.0.1:${port}/`, {
            allowPrivateNetworks: true, allowedPorts: [port], timeoutMs: 120, maxBytes: 1_024,
          })
        : guardedFetch(`http://127.0.0.1:${port}/`, {
            allowPrivateNetworks: true, timeoutMs: 120, maxBytes: 1_024,
          }).then(({ response }) => response.text())
      await expect(pending).rejects.toMatchObject({ name: 'TimeoutError' })
      expect(Date.now() - started).toBeLessThan(1_500)
    } finally {
      await closeServer(server)
    }
  })
})

describe('overlay SSRF 真实 HTTPS', () => {
  const key = TLS_TEST_KEY
  const cert = Buffer.from(TLS_TEST_CERT, 'utf8')

  it.each(['safeFetch', 'guardedFetch'] as const)('%s 固定首次校验 IP、保留 SNI，且不放宽证书校验', async (kind) => {
    let servername: string | undefined
    const server = https.createServer({ key, cert }, (_req, res) => {
      res.end('tls-ok')
    })
    server.on('secureConnection', (socket) => { servername = socket.servername || undefined })
    const port = await listen(server)
    const originalRequest = https.request
    let seenOptions: https.RequestOptions | undefined
    const caSpy = vi.spyOn(https, 'request').mockImplementation(((options: https.RequestOptions, callback?: (res: http.IncomingMessage) => void) => {
      seenOptions = options
      return originalRequest({ ...options, ca: cert }, callback)
    }) as typeof https.request)

    const fetchLocal = () => kind === 'safeFetch'
      ? safeFetch(`https://rebind.local.test:${port}/`, {
          allowPrivateNetworks: true, allowedPorts: [port], timeoutMs: 2_000,
        })
      : guardedFetch(`https://rebind.local.test:${port}/`, {
          allowPrivateNetworks: true, timeoutMs: 2_000,
        })

    try {
      dns.rebindCalls = 0
      const result = await fetchLocal()
      const status = 'status' in result ? result.status : result.response.status
      expect(status).toBe(200)
      expect(dns.rebindCalls).toBe(1)
      expect(servername).toBe('rebind.local.test')
      expect(seenOptions).toMatchObject({ hostname: 'rebind.local.test', servername: 'rebind.local.test', agent: false })
      expect(typeof seenOptions?.lookup).toBe('function')

      // 撤掉仅用于测试的受信 CA 后，真实 node:https 必须因自签名证书失败。
      caSpy.mockRestore()
      dns.rebindCalls = 0
      await expect(fetchLocal()).rejects.toThrow(/certificate/i)
    } finally {
      await closeServer(server)
    }
  })
})
