/**
 * sitemap index 展开守卫（2026-12-23）：
 * /videos/sitemap.xml 改为 sitemapindex 后，IndexNow 与百度推送脚本
 * 必须把子片里的**页面 URL** 收集出来提交，而不是把分片 XML 文件本身
 * 当成页面 URL 推给搜索引擎（那会让视频详情页全部丢失收录）。
 *
 * 桩 HTTP 服务起在**独立子进程**（不在 vitest worker 里 listen），
 * 推送脚本再以子进程 dry-run 打到它上面：全程无真实外部请求。
 *
 * 主机选择：优先 127.0.0.1；部分沙箱环境禁回环 TCP（connect ETIMEDOUT），
 * 此时退到可达的局域网 IPv4——用真实 TCP 探测挑第一个连得上的，
 * 不写死某个网卡地址（CI/本地环境都能跑）。
 */
import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'
import {
  isSitemapIndexXml,
  parseSitemapIndexChildUrls,
} from './lib/indexnow-submit.mjs'

const INDEXNOW_SCRIPT = fileURLToPath(new URL('./indexnow-submit.mjs', import.meta.url))
const BAIDU_SCRIPT = fileURLToPath(new URL('./baidu-push.mjs', import.meta.url))
const KEY = 'testkey1234567890'

const STUB_SRC = `
import { createServer } from 'node:http'
const server = createServer((req, res) => {
  const port = server.address().port
  const origin = 'http://' + (req.headers.host || '127.0.0.1:' + port)
  const page = (u) => '<url><loc>' + origin + u + '</loc></url>'
  if (req.url === '/videos/sitemap.xml') {
    res.writeHead(200, { 'content-type': 'application/xml' })
    res.end('<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      '<sitemap><loc>' + origin + '/videos/sitemap/1.xml</loc></sitemap>' +
      '<sitemap><loc>' + origin + '/videos/sitemap/2.xml</loc></sitemap></sitemapindex>')
    return
  }
  if (req.url === '/videos/sitemap/1.xml') {
    res.writeHead(200, { 'content-type': 'application/xml' })
    res.end('<?xml version="1.0"?><urlset>' + page('/videos/v/v1') + page('/videos/v/v2') + '</urlset>')
    return
  }
  if (req.url === '/videos/sitemap/2.xml') {
    res.writeHead(200, { 'content-type': 'application/xml' })
    res.end('<?xml version="1.0"?><urlset>' + page('/videos/v/v3') + '</urlset>')
    return
  }
  res.writeHead(200, { 'content-type': 'application/xml' })
  res.end('<?xml version="1.0"?><urlset>' + page('/') + page('/marketplace') + '</urlset>')
})
server.listen(0, '0.0.0.0', () => {
  process.stdout.write(String(server.address().port) + '\\n')
})
`

function tcpReachable(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    const done = (ok) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.on('connect', () => done(true))
    socket.on('error', () => done(false))
  })
}

async function pickReachableHost(port) {
  const lan = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address)
  const candidates = ['127.0.0.1', ...lan]
  for (const host of candidates) {
    if (await tcpReachable(host, port)) return host
  }
  throw new Error(`桩服务端口 ${port} 上没有任何可达主机（候选：${candidates.join(', ')}）`)
}

async function startStub() {
  const dir = mkdtempSync(join(tmpdir(), 'navhub-sitemap-stub-'))
  const file = join(dir, 'stub.mjs')
  writeFileSync(file, STUB_SRC, 'utf8')
  const child = spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'pipe'] })
  const port = await new Promise((resolve, reject) => {
    let buf = ''
    const timer = setTimeout(() => reject(new Error('桩服务启动超时')), 15_000)
    child.stdout.on('data', (d) => {
      buf += d.toString()
      const line = buf.split('\n')[0].trim()
      if (line) {
        clearTimeout(timer)
        resolve(Number(line))
      }
    })
    child.on('error', reject)
  })
  const host = await pickReachableHost(port)
  return {
    origin: `http://${host}:${port}`,
    stop: () => {
      child.kill()
    },
  }
}

function runDry(script, origin, extraArgs = [], extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...extraArgs], {
      env: { ...process.env, NAVHUB_SITE_URL: origin, NAVHUB_INDEXNOW_KEY: KEY, ...extraEnv },
    })
    let out = ''
    let err = ''
    child.stdout.on('data', (d) => { out += d.toString() })
    child.stderr.on('data', (d) => { err += d.toString() })
    const timer = setTimeout(() => child.kill(), 20_000)
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, out, err })
    })
  })
}

describe('isSitemapIndexXml 纯函数', () => {
  it('只把 <sitemapindex> 根元素判为 index，不误判 <urlset>', () => {
    expect(isSitemapIndexXml('<urlset><url><loc>https://a/x</loc></url></urlset>')).toBe(false)
    expect(isSitemapIndexXml('<?xml version="1.0"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')).toBe(true)
  })
})

describe('parseSitemapIndexChildUrls 纯函数', () => {
  it('只留同 host 的子 sitemap，异 host/非法计数不静默吞', () => {
    const xml = `<sitemapindex>
      <sitemap><loc>https://www.58q8.com/videos/sitemap/1.xml</loc></sitemap>
      <sitemap><loc>https://www.58q8.com/videos/sitemap/1.xml</loc></sitemap>
      <sitemap><loc>https://evil.example.com/x.xml</loc></sitemap>
      <sitemap><loc>not-a-url</loc></sitemap>
    </sitemapindex>`
    const r = parseSitemapIndexChildUrls(xml, 'https://www.58q8.com')
    expect(r.urls).toEqual(['https://www.58q8.com/videos/sitemap/1.xml'])
    expect(r.droppedForeign).toBe(1)
    expect(r.droppedInvalid).toBe(1)
  })
})

describe('推送脚本对 sitemap index 的行为（独立桩进程 dry-run）', () => {
  it('IndexNow：展开子片页面 URL，不把分片 XML 本身当页面提交', async () => {
    const stub = await startStub()
    try {
      const r = await runDry(INDEXNOW_SCRIPT, stub.origin, ['--dry-run'])
      expect(r.code, r.err || r.out).toBe(0)
      // 主站 2 个页面 + 视频子片 3 个页面 = 5；绝不是把 2 个 sitemap XML 算进去
      expect(r.out).toContain('sitemap 共 5 条 URL')
      expect(r.out).not.toContain('/videos/sitemap/1.xml')
    } finally {
      stub.stop()
    }
  })

  it('百度推送：dry-run 同样展开子片页面 URL', async () => {
    const stub = await startStub()
    try {
      const r = await runDry(BAIDU_SCRIPT, stub.origin)
      expect(r.code, r.err || r.out).toBe(0)
      expect(r.out).toContain('待推 5 条')
      expect(r.out).not.toContain('/videos/sitemap/1.xml')
    } finally {
      stub.stop()
    }
  })
})
