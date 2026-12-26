#!/usr/bin/env node
/**
 * A4 决策对比台隔离真栈探针脚本（适应回环 TCP 阻断环境）。
 *
 * 架构：
 *   1. 在系统临时目录创建隔离 SQLite 库（runSeed({ withEmbeddings: false }) 播种真实基线站点，
 *      另注入 cat-a4-empty-a/b、cat-a4-broken 与夹具 a4-bare-alpha/beta、a4-broken-demo、
 *      a4-broken-alt-hidden，并为 youtube/cloudflare 写入近 2 天/14 天巡检记录及 flat-shape 平替关系）；
 *   2. 启动同进程真实 Fastify 中枢（NAVHUB_AUTH_REQUIRED=1 生产鉴权模式，runtime 随机密钥），
 *      全局 fetch 仅将 http://127.0.0.1:18871/* 桥接到 apiApp.inject() 并逐条记录状态码；
 *   3. 启动真实 Next.js 生产处理器（nextApp.getRequestHandler()），直出 5 组 SSR 旅程 HTML 与安全头；
 *   4. 启动 Playwright 无头 Chromium（page.route 拦截 http://127.0.0.1:13241/**，静态资源读本地构建产物，
 *      /api/hub/* 还原 /api 前缀注入 apiApp.inject()，外链 abort），覆盖：
 *        - 5 组对比台用例 × 1920×1080 & 390×844（10 次渲染，保存 8 张旅程截图）；
 *        - 客户端检索联动（搜索 cursor -> /api/search 200）；
 *        - /compare 基准载荷；
 *        - /site/chatgpt 详情页「加入对比」最小接入点 × 1920/390（保存 2 张截图，共 10 张）。
 *
 * 用法：
 *   node deliverables/a4-compare-desk-evidence/probe-a4-real-stack.mjs --dist-dir=.next-a4-close-wp
 */
import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { chromium } from '@playwright/test'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..')
const WEB_DIR = resolve(REPO_ROOT, 'apps', 'web')
const API_ORIGIN = 'http://127.0.0.1:18871'
const WEB_ORIGIN = 'http://127.0.0.1:13241'

function getArg(name, fallback) {
  const prefix = `--${name}=`
  const hit = process.argv.find((a) => a.startsWith(prefix))
  return hit ? hit.slice(prefix.length) : fallback
}

const distDir = getArg('dist-dir', process.env.NEXT_DIST_DIR || '.next-a4-close-wp')
const distRoot = resolve(WEB_DIR, distDir)
const outJson = resolve(REPO_ROOT, getArg('out', 'deliverables/a4-compare-desk-evidence/real-stack-report.json'))
const screenshotsDir = resolve(REPO_ROOT, getArg('screenshots', 'deliverables/a4-compare-desk-evidence/screenshots'))
const skipScreenshots = process.argv.includes('--no-screenshots')

if (!existsSync(distRoot)) {
  throw new Error(`找不到 Next 构建目录：${distRoot}（请先以 NEXT_DIST_DIR=${distDir} 运行 next build --webpack）`)
}

const MIME_BY_EXT = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
}

function decodeChunkedBody(buf) {
  const parts = []
  let off = 0
  while (off < buf.length) {
    const crlf = buf.indexOf('\r\n', off)
    if (crlf === -1) break
    const sizeLine = buf.subarray(off, crlf).toString('ascii').split(';')[0].trim()
    const len = Number.parseInt(sizeLine, 16)
    if (!Number.isFinite(len) || len === 0) break
    off = crlf + 2
    parts.push(buf.subarray(off, off + len))
    off += len + 2
  }
  return Buffer.concat(parts)
}

function createFakeSocket() {
  const sock = new PassThrough()
  const rawChunks = []
  sock.on('data', (c) => rawChunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
  return Object.assign(sock, {
    remoteAddress: '127.0.0.1',
    remotePort: 50000,
    localAddress: '127.0.0.1',
    localPort: 13241,
    encrypted: false,
    connecting: false,
    writable: true,
    readable: true,
    _rawChunks: rawChunks,
    setTimeout() { return sock },
    setNoDelay() { return sock },
    setKeepAlive() { return sock },
    ref() { return sock },
    unref() { return sock },
    cork() {},
    uncork() {},
  })
}

function invokeNextRequest({ method, pathWithQuery, headers = {}, body = null }, nextHandler) {
  const sock = createFakeSocket()
  const req = new http.IncomingMessage(sock)
  const lowerHeaders = {}
  for (const [k, v] of Object.entries(headers)) {
    if (v !== undefined) lowerHeaders[k.toLowerCase()] = String(v)
  }
  if (!lowerHeaders.host) lowerHeaders.host = new URL(WEB_ORIGIN).host
  if (!lowerHeaders['x-forwarded-host']) lowerHeaders['x-forwarded-host'] = lowerHeaders.host
  if (!lowerHeaders['x-forwarded-proto']) lowerHeaders['x-forwarded-proto'] = 'http'
  req.method = method
  req.url = pathWithQuery
  req.headers = lowerHeaders
  req.rawHeaders = Object.entries(lowerHeaders).flatMap(([k, v]) => [k, v])
  if (body) req.push(body)
  req.push(null)

  const res = new http.ServerResponse(req)
  res.shouldKeepAlive = false
  res.assignSocket(sock)

  const done = new Promise((resolveDone, rejectDone) => {
    const timer = setTimeout(() => rejectDone(new Error(`Next handler timeout: ${pathWithQuery}`)), 30_000)
    const settle = () => {
      clearTimeout(timer)
      const raw = Buffer.concat(sock._rawChunks)
      const sep = raw.indexOf('\r\n\r\n')
      let bodyBuf = sep >= 0 ? raw.subarray(sep + 4) : raw
      const hdrs = res.getHeaders()
      const te = String(hdrs['transfer-encoding'] ?? '').toLowerCase()
      if (te.includes('chunked') && sep >= 0) {
        bodyBuf = decodeChunkedBody(bodyBuf)
      }
      resolveDone({
        status: res.statusCode,
        headers: hdrs,
        body: bodyBuf,
      })
    }
    res.once('finish', settle)
    res.once('error', (err) => {
      clearTimeout(timer)
      rejectDone(err)
    })
  })

  Promise.resolve()
    .then(() => nextHandler(req, res))
    .catch((err) => {
      if (!res.writableEnded) {
        res.statusCode = 500
        res.end(String(err))
      }
    })
  return done
}

function readFileIfRegular(filePath) {
  let fd
  try {
    fd = openSync(filePath, 'r')
    if (!fstatSync(fd).isFile()) return null
    return readFileSync(fd)
  } catch {
    return null
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // 关闭 fd 失败不影响已读取结果
      }
    }
  }
}

function readStaticAsset(pathname) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (decoded.startsWith('/_next/static/')) {
    const rel = decoded.slice('/_next/static/'.length)
    const full = normalize(join(distRoot, 'static', rel))
    if (full.startsWith(join(distRoot, 'static'))) {
      const buf = readFileIfRegular(full)
      if (buf) return { path: full, buf }
    }
    return null
  }
  if (decoded.startsWith('/') && !decoded.startsWith('/api/')) {
    const rel = decoded.slice(1)
    if (!rel || rel.includes('..')) return null
    const pubRoot = join(WEB_DIR, 'public')
    const full = normalize(join(pubRoot, rel))
    if (full.startsWith(pubRoot)) {
      const buf = readFileIfRegular(full)
      if (buf) return { path: full, buf }
    }
  }
  return null
}

function pickChromeExecutable() {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]
  return candidates.find((p) => existsSync(p))
}

function parseMetaRobots(html) {
  const m = html.match(/<meta[^>]*name=["']robots["'][^>]*content=["']([^"']*)["']/i)
    ?? html.match(/<meta[^>]*content=["']([^"']*)["'][^>]*name=["']robots["']/i)
  return m ? m[1] : ''
}

function parseCanonical(html) {
  const m = html.match(/<link[^>]*rel=["']canonical["'][^>]*href=["']([^"']*)["']/i)
    ?? html.match(/<link[^>]*href=["']([^"']*)["'][^>]*rel=["']canonical["']/i)
  return m ? m[1] : null
}

async function seedFixtures(ctx) {
  const now = Date.now()
  const twoDaysAgo = now - 2 * 86_400_000
  const fourteenDaysAgo = now - 14 * 86_400_000

  for (const cat of [
    { id: 'cat-a4-empty-a', title: 'A4空证据类目A', slug: 'cat-a4-empty-a', sort: 991 },
    { id: 'cat-a4-empty-b', title: 'A4空证据类目B', slug: 'cat-a4-empty-b', sort: 992 },
    { id: 'cat-a4-broken', title: 'A4失效测试类目', slug: 'cat-a4-broken', sort: 993 },
  ]) {
    if (!(await ctx.repo.getCategory(cat.id))) {
      await ctx.repo.createCategory(cat)
    }
  }

  const ensureSite = async (id, input) => {
    const existing = await ctx.repo.getSite(id)
    if (existing) return existing
    return ctx.repo.createSiteWithId({ id, ...input })
  }

  await ensureSite('a4-bare-alpha', {
    slug: 'a4-bare-alpha',
    title: '空证据示例站A',
    url: 'https://a4-bare-alpha.example.invalid/',
    description: null,
    categoryId: 'cat-a4-empty-a',
    tags: [],
    facets: {},
    status: 'active',
  })
  await ensureSite('a4-bare-beta', {
    slug: 'a4-bare-beta',
    title: '空证据示例站B',
    url: 'https://a4-bare-beta.example.invalid/',
    description: null,
    categoryId: 'cat-a4-empty-b',
    tags: [],
    facets: {},
    status: 'active',
  })
  await ensureSite('a4-broken-demo', {
    slug: 'a4-broken-demo',
    title: 'A4失效测试站',
    url: 'https://a4-broken-demo.example.invalid/',
    description: '用于验证失效平替承接的隔离夹具',
    categoryId: 'cat-a4-broken',
    tags: ['a4-fixture'],
    status: 'broken',
  })
  await ensureSite('a4-broken-alt-hidden', {
    slug: 'a4-broken-alt-hidden',
    title: 'A4失效平替目标（应过滤）',
    url: 'https://a4-broken-alt-hidden.example.invalid/',
    description: 'HTTP 500 失效平替目标，应被实时剔除',
    categoryId: 'cat-a4-broken',
    tags: ['a4-fixture'],
    status: 'broken',
  })

  await ctx.repo.updateSiteHealth('a4-broken-demo', {
    httpStatus: 404,
    ok: false,
    latencyMs: 120,
    redirectTo: null,
    error: 'HTTP 404',
    markBroken: true,
    currentStatus: 'broken',
  })
  await ctx.repo.updateSiteHealth('a4-broken-alt-hidden', {
    httpStatus: 500,
    ok: false,
    latencyMs: 250,
    redirectTo: null,
    error: 'HTTP 500',
    markBroken: true,
    currentStatus: 'broken',
  })

  // 将 youtube 设为近 2 天可达，cloudflare 设为 14 天前（过期，存活待核实）
  const lookupBySlug = async (slug) => {
    const rows = await ctx.repo.raw('SELECT id FROM sites WHERE slug = ? LIMIT 1', [slug])
    return rows[0]?.id ? ctx.repo.getSite(String(rows[0].id)) : null
  }
  const yt = await lookupBySlug('youtube')
  const cf = await lookupBySlug('cloudflare')
  const setHealthAt = async (siteId, checkedAt, httpStatus = 200) => {
    await ctx.repo.run(
      'UPDATE sites SET http_status = ?, health_ok = 1, latency_ms = 120, health_error = NULL, last_checked_at = ?, consecutive_failures = 0, status = ? WHERE id = ?',
      [httpStatus, checkedAt, 'active', siteId],
    )
    await ctx.repo.run(
      'INSERT INTO health_checks (site_id, checked_at, ok, http_status, latency_ms, redirect_to, error) VALUES (?,?,?,?,?,?,?)',
      [siteId, checkedAt, 1, httpStatus, 120, null, null],
    )
  }
  if (yt) await setHealthAt(yt.id, twoDaysAgo, 200)
  if (cf) await setHealthAt(cf.id, fourteenDaysAgo, 200)

  const brokenRelations = []
  if (yt) {
    brokenRelations.push({
      targetSiteId: yt.id,
      targetSlug: yt.slug,
      targetTitle: yt.title,
      targetUrl: yt.url,
      relationType: 'alternative',
      note: '近期可达真实平替夹具',
      confidence: 0.9,
    })
  }
  if (cf) {
    brokenRelations.push({
      targetSiteId: cf.id,
      targetSlug: cf.slug,
      targetTitle: cf.title,
      targetUrl: cf.url,
      relationType: 'alternative',
      note: '过期巡检平替夹具',
      confidence: 0.85,
    })
  }
  brokenRelations.push({
    targetSiteId: 'a4-broken-alt-hidden',
    targetSlug: 'a4-broken-alt-hidden',
    targetTitle: 'A4失效平替目标（应过滤）',
    targetUrl: 'https://a4-broken-alt-hidden.example.invalid/',
    relationType: 'alternative',
    note: '应被实时剔除的失效目标',
    confidence: 0.5,
  })
  await ctx.repo.setSiteRelations('a4-broken-demo', brokenRelations)
  return { brokenRelationsCount: brokenRelations.length }
}

const tmpDir = mkdtempSync(join(tmpdir(), 'navhub-a4-probe-'))
const dbPath = join(tmpDir, 'a4-test.db')
const ephemeralIdentitySecret = randomBytes(32).toString('hex')
const ephemeralInternalToken = randomBytes(32).toString('hex')
const ephemeralAuthSecret = randomBytes(32).toString('hex')
const ephemeralSessionSecret = randomBytes(32).toString('hex')
const ephemeralAdminToken = randomBytes(32).toString('hex')

// 配置隔离环境（全程无硬编码秘密，生产鉴权模式开启以覆盖 401 回归）
process.env.NODE_ENV = 'production'
process.env.NAVHUB_MODE = 'lite'
process.env.NAVHUB_SQLITE_PATH = dbPath
process.env.NAVHUB_SEED_EMBEDDINGS = '0'
process.env.NAVHUB_AUTH_REQUIRED = '1'
process.env.NAVHUB_MAIL_LOG_TRANSPORT_OK = '1'
process.env.NAVHUB_PUBLIC_URL = API_ORIGIN
process.env.NAVHUB_ADMIN_TOKEN = ephemeralAdminToken
process.env.NAVHUB_SESSION_SECRET = ephemeralSessionSecret
process.env.NAVHUB_IDENTITY_SECRET = ephemeralIdentitySecret
process.env.NAVHUB_INTERNAL_TOKEN = ephemeralInternalToken
process.env.AUTH_SECRET = ephemeralAuthSecret
process.env.NAVHUB_STORAGE_BASE_URL = API_ORIGIN
process.env.NAVHUB_API_BASE_URL = API_ORIGIN
process.env.NAVHUB_API_URL = API_ORIGIN
process.env.NEXT_PUBLIC_API_URL = API_ORIGIN
process.env.NEXT_DIST_DIR = distDir

const origFetch = globalThis.fetch
let ctx = null
let apiApp = null
let browser = null

try {
  const { runSeed } = await import('../../apps/api/src/seed.ts')
  await runSeed({ withEmbeddings: false })

  const { loadConfig } = await import('../../apps/api/src/config.ts')
  const { createContext } = await import('../../apps/api/src/context.ts')
  const { buildServer } = await import('../../apps/api/src/server.ts')

  const config = loadConfig({ sqlitePath: dbPath, port: 18871, host: '127.0.0.1' })
  ctx = await createContext(config)
  const { brokenRelationsCount } = await seedFixtures(ctx)
  apiApp = await buildServer(ctx)
  await apiApp.ready()

  // API 基线探针
  const probeKeys = [
    'a4-bare-alpha',
    'a4-bare-beta',
    'a4-broken-demo',
    'chatgpt',
    'deepseek',
    'vercel',
    'claude',
    'unsplash',
    'youtube',
    'cloudflare',
  ]
  const apiProbes = {}
  for (const key of probeKeys) {
    const res = await apiApp.inject({ method: 'GET', url: `/api/sites/${encodeURIComponent(key)}` })
    let body = null
    try {
      body = JSON.parse(res.body)
    } catch {}
    apiProbes[key] = {
      httpStatus: res.statusCode,
      id: body?.id ?? null,
      slug: body?.slug ?? null,
      status: body?.status ?? null,
      healthHttp: body?.health?.httpStatus ?? null,
      healthOk: Boolean(body?.health?.ok),
      lastCheckedAt: body?.health?.lastCheckedAt ?? null,
      categoryId: body?.categoryId ?? null,
    }
  }

  // 桥接服务端 fetch（仅拦截 API_ORIGIN，记录调用流水）
  let currentApiCalls = []
  globalThis.fetch = async (input, init) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (urlStr.startsWith(API_ORIGIN)) {
      const parsed = new URL(urlStr)
      const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase()
      const headers = {}
      const rawHdrs = init?.headers ?? (typeof input === 'object' && 'headers' in input ? input.headers : undefined)
      if (rawHdrs) {
        if (rawHdrs instanceof Headers) {
          rawHdrs.forEach((v, k) => {
            headers[k] = v
          })
        } else if (Array.isArray(rawHdrs)) {
          for (const [k, v] of rawHdrs) headers[k] = v
        } else {
          Object.assign(headers, rawHdrs)
        }
      }
      const res = await apiApp.inject({
        method,
        url: `${parsed.pathname}${parsed.search}`,
        headers,
        payload: init?.body,
      })
      currentApiCalls.push(`${method} ${parsed.pathname}${parsed.search} -> ${res.statusCode}`)
      const respHeaders = new Headers()
      for (const [k, v] of Object.entries(res.headers)) {
        if (v === undefined) continue
        if (k.toLowerCase() === 'transfer-encoding' || k.toLowerCase() === 'content-encoding') continue
        if (Array.isArray(v)) {
          for (const item of v) respHeaders.append(k, String(item))
        } else {
          respHeaders.set(k, String(v))
        }
      }
      return new Response(res.rawPayload, { status: res.statusCode, headers: respHeaders })
    }
    return origFetch(input, init)
  }

  // 初始化真实 Next.js 生产处理器
  const requireFromWeb = createRequire(join(WEB_DIR, 'package.json'))
  const nextMod = requireFromWeb('next')
  const createNext = typeof nextMod === 'function' ? nextMod : nextMod.default
  const nextApp = createNext({ dev: false, dir: WEB_DIR, conf: { distDir } })
  await nextApp.prepare()
  const nextHandler = nextApp.getRequestHandler()

  const invokeNext = async (pathWithQuery, reqHeaders = {}) => {
    return invokeNextRequest({ method: 'GET', pathWithQuery, headers: reqHeaders }, nextHandler)
  }

  const chatgptId = apiProbes.chatgpt?.id ?? 'nav-da02af4f6414'
  const CASES = [
    {
      name: 'j1-bare',
      path: '/compare/desk?sites=a4-bare-alpha,a4-bare-beta',
      expectTable: true,
      requiredStrings: ['暂无证据', '空证据示例站A', '空证据示例站B'],
      forbiddenStrings: ['降级提示'],
      shot: true,
    },
    {
      name: 'j1b-real',
      path: '/compare/desk?sites=chatgpt,deepseek',
      expectTable: true,
      requiredStrings: ['ChatGPT', 'DeepSeek'],
      forbiddenStrings: ['降级提示'],
      shot: true,
    },
    {
      name: 'j2-toomany',
      path: '/compare/desk?sites=chatgpt,deepseek,vercel,claude,unsplash',
      expectTable: false,
      requiredStrings: ['超过 4 站上限', 'unsplash'],
      forbiddenStrings: ['降级提示'],
      shot: true,
    },
    {
      name: 'j3-broken',
      path: '/compare/desk?sites=a4-broken-demo,chatgpt',
      expectTable: true,
      requiredStrings: ['A4失效测试站', 'YouTube', 'Cloudflare', '近 7 天可达', '存活待核实'],
      forbiddenStrings: ['降级提示', '种子候选 · 待核验', 'A4失效平替目标（应过滤）'],
      shot: true,
    },
    {
      name: 'j4-dedupe',
      path: `/compare/desk?sites=chatgpt,${chatgptId},deepseek`,
      expectTable: true,
      requiredStrings: ['已合并指向同一站点的重复引用'],
      forbiddenStrings: ['降级提示'],
      shot: false,
    },
  ]

  // 1) SSR 直出验证
  const ssrResults = []
  for (const c of CASES) {
    currentApiCalls = []
    const t0 = Date.now()
    const out = await invokeNext(c.path)
    const ms = Date.now() - t0
    const html = out.body.toString('utf8')
    const hasTable = /<table[\s>]/i.test(html)
    const tableOk = hasTable === c.expectTable
    const robots = parseMetaRobots(html)
    const hasNoindex = /noindex/i.test(robots)
    const canonicalRaw = parseCanonical(html)
    const canonical = canonicalRaw ? canonicalRaw.replace(/^https?:\/\/[^/]+/, '') : null
    const cspPresent = Boolean(out.headers['content-security-policy'] || out.headers['content-security-policy-report-only'])
    const missing = c.requiredStrings.filter((s) => !html.includes(s))
    const forbiddenHits = c.forbiddenStrings.filter((s) => html.includes(s))
    const noEvidenceOccurrencesInHtml = (html.match(/暂无证据/g) ?? []).length
    const pass = out.status === 200 && tableOk && missing.length === 0 && forbiddenHits.length === 0 && hasNoindex
    ssrResults.push({
      name: c.name,
      path: c.path,
      status: out.status,
      ms,
      rawBytes: out.body.length,
      gzBytes: gzipSync(out.body).length,
      hasTable,
      expectTable: c.expectTable,
      tableOk,
      noEvidenceOccurrencesInHtml,
      hasNoindex,
      canonical,
      cspPresent,
      apiCallsCount: currentApiCalls.length,
      apiCalls: [...currentApiCalls],
      missing,
      forbiddenHits,
      pass,
    })
    console.log(
      `[SSR] ${c.name} status=${out.status} ms=${ms} raw=${out.body.length} gz=${gzipSync(out.body).length} table=${hasTable} pass=${pass}` +
        (missing.length ? ` missing=${missing.join('|')}` : '') +
        (forbiddenHits.length ? ` forbidden=${forbiddenHits.join('|')}` : ''),
    )
  }

  // 2) Playwright 真实无头浏览器（拦截 127.0.0.1:13241）
  const execPath = pickChromeExecutable()
  browser = await chromium.launch({
    headless: true,
    ...(execPath ? { executablePath: execPath } : {}),
  })
  if (!skipScreenshots) mkdirSync(screenshotsDir, { recursive: true })

  const VIEWPORTS = [
    { key: '1920', width: 1920, height: 1080 },
    { key: '390', width: 390, height: 844 },
  ]

  async function installBridge(page, tracker) {
    await page.route('**/*', async (route) => {
      const req = route.request()
      const urlStr = req.url()
      if (!urlStr.startsWith(WEB_ORIGIN)) {
        if (urlStr.startsWith('data:') || urlStr.startsWith('blob:')) return route.continue()
        tracker.thirdPartyBlockedCount++
        return route.abort()
      }
      const parsed = new URL(urlStr)
      if (parsed.pathname.startsWith('/api/hub/')) {
        const apiPath = '/api/' + parsed.pathname.slice('/api/hub/'.length) + parsed.search
        const res = await apiApp.inject({
          method: req.method(),
          url: apiPath,
          headers: req.headers(),
          payload: req.postDataBuffer() ?? undefined,
        })
        tracker.hubCalls.push({ url: apiPath, status: res.statusCode, bytes: res.rawPayload.length })
        const headers = {}
        for (const [k, v] of Object.entries(res.headers)) {
          if (v === undefined) continue
          if (k.toLowerCase() === 'transfer-encoding' || k.toLowerCase() === 'content-encoding') continue
          headers[k] = Array.isArray(v) ? v.join(', ') : String(v)
        }
        return route.fulfill({ status: res.statusCode, headers, body: res.rawPayload })
      }
      const staticAsset = readStaticAsset(parsed.pathname)
      if (staticAsset) {
        const { path: staticFile, buf } = staticAsset
        const ct = MIME_BY_EXT[extname(staticFile).toLowerCase()] ?? 'application/octet-stream'
        if (parsed.pathname.endsWith('.js')) {
          tracker.jsFiles.set(parsed.pathname, { path: parsed.pathname, bytes: buf.length, gzBytes: gzipSync(buf).length })
        } else if (parsed.pathname.endsWith('.css')) {
          tracker.cssFiles.set(parsed.pathname, { path: parsed.pathname, bytes: buf.length, gzBytes: gzipSync(buf).length })
        }
        return route.fulfill({ status: 200, headers: { 'content-type': ct }, body: buf })
      }
      const nextOut = await invokeNext(`${parsed.pathname}${parsed.search}`, req.headers())
      if (req.resourceType() === 'document') {
        tracker.docBytes = nextOut.body.length
        tracker.docGzBytes = gzipSync(nextOut.body).length
      }
      const headers = {}
      for (const [k, v] of Object.entries(nextOut.headers)) {
        if (v === undefined) continue
        if (k.toLowerCase() === 'transfer-encoding' || k.toLowerCase() === 'content-encoding') continue
        headers[k] = Array.isArray(v) ? v.join(', ') : String(v)
      }
      return route.fulfill({ status: nextOut.status, headers, body: nextOut.body })
    })
  }

  async function measureDom(page) {
    return page.evaluate(() => {
      const scrollWidth = document.documentElement.scrollWidth
      const clientWidth = document.documentElement.clientWidth
      const imgs = [...document.querySelectorAll('img')]
      const isVisible = (el) => {
        const st = getComputedStyle(el)
        if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      }
      const brokenAll = imgs.filter((img) => !img.complete || img.naturalWidth === 0)
      const brokenVisible = brokenAll.filter((img) => isVisible(img))

      const mainEl = document.querySelector('main')
      const buttonsInMain = mainEl ? [...mainEl.querySelectorAll('a, button')] : []
      const smallButtonsMain = []
      const smallButtonsA4 = []
      for (const el of buttonsInMain) {
        if (!isVisible(el)) continue
        const r = el.getBoundingClientRect()
        if (r.height < 44 && r.width < 200) {
          const inFooter = Boolean(el.closest('footer'))
          const inBreadcrumbs = Boolean(el.closest('nav[aria-label="面包屑"], nav[aria-label="breadcrumb"]'))
          const row = {
            tag: el.tagName,
            text: (el.textContent ?? '').trim().slice(0, 40),
            w: Math.round(r.width),
            h: Math.round(r.height),
            inFooter,
            inBreadcrumbs,
          }
          smallButtonsMain.push(row)
          if (!inFooter && !inBreadcrumbs) smallButtonsA4.push(row)
        }
      }
      const table = document.querySelector('table')
      const tableBodyCells = table ? [...table.querySelectorAll('tbody td')].map((td) => (td.textContent ?? '').trim()) : []
      const noEvidenceCells = tableBodyCells.filter((t) => t.startsWith('暂无证据')).length

      return {
        overflowX: scrollWidth - clientWidth,
        hasOverflow: scrollWidth > clientWidth,
        scrollWidth,
        clientWidth,
        totalImgs: imgs.length,
        brokenImagesAll: brokenAll.length,
        brokenImagesVisible: brokenVisible.length,
        tableBodyCellCount: tableBodyCells.length,
        noEvidenceCells,
        smallButtonsMainCount: smallButtonsMain.length,
        smallButtonsA4Count: smallButtonsA4.length,
        smallButtonsA4Under24Count: smallButtonsA4.filter((b) => b.h < 24).length,
        smallButtonsA4Sample: smallButtonsA4.slice(0, 10),
        bodyText: document.body.innerText ?? '',
      }
    })
  }

  const browserResults = []
  let controlsSearchResult = null

  for (const c of CASES) {
    for (const vp of VIEWPORTS) {
      const ctxBrowser = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
      const page = await ctxBrowser.newPage()
      const tracker = {
        hubCalls: [],
        jsFiles: new Map(),
        cssFiles: new Map(),
        docBytes: 0,
        docGzBytes: 0,
        thirdPartyBlockedCount: 0,
      }
      const consoleErrors = []
      const pageErrors = []
      const sameOriginErrors = []
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text())
      })
      page.on('pageerror', (err) => pageErrors.push(err.message))
      page.on('response', (resp) => {
        if (resp.url().startsWith(WEB_ORIGIN) && resp.status() >= 400) {
          sameOriginErrors.push(`${resp.status()} ${resp.url()}`)
        }
      })

      await installBridge(page, tracker)
      const resp = await page.goto(`${WEB_ORIGIN}${c.path}`, { waitUntil: 'networkidle' })
      await page.waitForTimeout(300)
      const dom = await measureDom(page)
      const missingDom = c.requiredStrings.filter((s) => !dom.bodyText.includes(s))
      const forbiddenDom = c.forbiddenStrings.filter((s) => dom.bodyText.includes(s))

      let screenshotFile = null
      if (c.shot && !skipScreenshots) {
        screenshotFile = `${c.name}-${vp.key}.png`
        await page.screenshot({ path: join(screenshotsDir, screenshotFile), fullPage: true })
      }

      // 仅在 j1-bare@1920 验证一次客户端检索联动
      if (c.name === 'j1-bare' && vp.key === '1920') {
        tracker.hubCalls.length = 0
        const input = page.locator('input[placeholder*="搜站名"]')
        if ((await input.count()) > 0) {
          await input.first().fill('cursor')
          await input.first().press('Enter')
          await page.waitForTimeout(600)
        }
        const searchBody = await page.evaluate(() => document.body.innerText ?? '')
        controlsSearchResult = {
          hubCalls: [...tracker.hubCalls],
          hasResultHeading: searchBody.includes('检索结果'),
          hasCursor: /cursor/i.test(searchBody),
        }
      }

      const jsArr = [...tracker.jsFiles.values()]
      const cssArr = [...tracker.cssFiles.values()]
      browserResults.push({
        name: c.name,
        viewport: `${vp.width}x${vp.height}`,
        httpStatus: resp?.status() ?? 0,
        screenshot: screenshotFile ? `deliverables/a4-compare-desk-evidence/screenshots/${screenshotFile}` : null,
        missingDom,
        forbiddenDom,
        consoleErrorsCount: consoleErrors.length,
        consoleErrorsSample: consoleErrors.slice(0, 5),
        pageErrorsCount: pageErrors.length,
        pageErrorsSample: pageErrors.slice(0, 5),
        sameOriginErrors,
        thirdPartyBlockedCount: tracker.thirdPartyBlockedCount,
        payload: {
          docBytes: tracker.docBytes,
          docGzBytes: tracker.docGzBytes,
          jsBytes: jsArr.reduce((s, x) => s + x.bytes, 0),
          jsGzBytes: jsArr.reduce((s, x) => s + x.gzBytes, 0),
          jsCount: jsArr.length,
          cssBytes: cssArr.reduce((s, x) => s + x.bytes, 0),
          cssGzBytes: cssArr.reduce((s, x) => s + x.gzBytes, 0),
          cssCount: cssArr.length,
        },
        dom: {
          overflowX: dom.overflowX,
          hasOverflow: dom.hasOverflow,
          scrollWidth: dom.scrollWidth,
          clientWidth: dom.clientWidth,
          totalImgs: dom.totalImgs,
          brokenImagesAll: dom.brokenImagesAll,
          brokenImagesVisible: dom.brokenImagesVisible,
          tableBodyCellCount: dom.tableBodyCellCount,
          noEvidenceCells: dom.noEvidenceCells,
          smallButtonsMainCount: dom.smallButtonsMainCount,
          smallButtonsA4Count: dom.smallButtonsA4Count,
          smallButtonsA4Under24Count: dom.smallButtonsA4Under24Count,
          smallButtonsA4Sample: dom.smallButtonsA4Sample,
        },
      })
      console.log(
        `[BROWSER] ${c.name}@${vp.width}x${vp.height} http=${resp?.status()} overflow=${dom.overflowX} brokenVis=${dom.brokenImagesVisible} smallA4=${dom.smallButtonsA4Count} conErr=${consoleErrors.length} pageErr=${pageErrors.length} missing=${missingDom.length} forbidden=${forbiddenDom.length}`,
      )
      await ctxBrowser.close()
    }
  }

  // 3) Bonus：/compare 基准与 /site/chatgpt 详情页「加入对比」按钮核验
  const bonus = { controlsSearch: controlsSearchResult }
  for (const vp of VIEWPORTS) {
    const ctxCompare = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
    const pageCompare = await ctxCompare.newPage()
    const tr = { hubCalls: [], jsFiles: new Map(), cssFiles: new Map(), docBytes: 0, docGzBytes: 0, thirdPartyBlockedCount: 0 }
    await installBridge(pageCompare, tr)
    const r = await pageCompare.goto(`${WEB_ORIGIN}/compare`, { waitUntil: 'networkidle' })
    const jsArr = [...tr.jsFiles.values()]
    const cssArr = [...tr.cssFiles.values()]
    bonus[`compare_${vp.key}`] = {
      status: r?.status() ?? 0,
      payload: {
        docBytes: tr.docBytes,
        docGzBytes: tr.docGzBytes,
        jsBytes: jsArr.reduce((s, x) => s + x.bytes, 0),
        jsGzBytes: jsArr.reduce((s, x) => s + x.gzBytes, 0),
        jsCount: jsArr.length,
        cssBytes: cssArr.reduce((s, x) => s + x.bytes, 0),
        cssGzBytes: cssArr.reduce((s, x) => s + x.gzBytes, 0),
        cssCount: cssArr.length,
      },
    }
    await ctxCompare.close()

    const ctxDetail = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
    const pageDetail = await ctxDetail.newPage()
    const trD = { hubCalls: [], jsFiles: new Map(), cssFiles: new Map(), docBytes: 0, docGzBytes: 0, thirdPartyBlockedCount: 0 }
    const conErrD = []
    const sameErrD = []
    pageDetail.on('console', (msg) => {
      if (msg.type() === 'error') conErrD.push(msg.text())
    })
    pageDetail.on('response', (resp) => {
      if (resp.url().startsWith(WEB_ORIGIN) && resp.status() >= 400) sameErrD.push(`${resp.status()} ${resp.url()}`)
    })
    await installBridge(pageDetail, trD)
    const rD = await pageDetail.goto(`${WEB_ORIGIN}/site/chatgpt`, { waitUntil: 'networkidle' })
    await pageDetail.waitForTimeout(300)
    const addBtn = pageDetail.getByRole('button', { name: /加入对比/ })
    const visible = (await addBtn.count()) > 0 && (await addBtn.first().isVisible())
    let rect = null
    let goToDeskHref = null
    if (visible) {
      const box = await addBtn.first().boundingBox()
      if (box) rect = { w: Math.round(box.width), h: Math.round(box.height) }
      await addBtn.first().click()
      await pageDetail.waitForTimeout(200)
      const goLink = pageDetail.getByRole('link', { name: '去对比台' })
      if ((await goLink.count()) > 0) goToDeskHref = await goLink.first().getAttribute('href')
    }
    if (!skipScreenshots) {
      await pageDetail.screenshot({ path: join(screenshotsDir, `detail-btn-${vp.key}.png`), fullPage: false })
    }
    bonus[`detail_${vp.key}`] = {
      status: rD?.status() ?? 0,
      addButtonVisible: visible,
      addButtonRect: rect,
      goToDeskHref,
      consoleErrorsCount: conErrD.length,
      consoleErrorsSample: conErrD.slice(0, 5),
      sameOriginErrors: sameErrD,
    }
    console.log(`[DETAIL] @${vp.width}x${vp.height} status=${rD?.status()} visible=${visible} rect=${JSON.stringify(rect)} href=${goToDeskHref}`)
    await ctxDetail.close()
  }

  const report = {
    timestamp: new Date().toISOString(),
    mode: 'in-process-inject+webpack-build',
    distDir,
    apiProbes,
    brokenRelationsCount,
    ssr: ssrResults,
    browser: browserResults,
    bonus,
  }
  mkdirSync(dirname(outJson), { recursive: true })
  writeFileSync(outJson, JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.log(`[probe-a4-real-stack] wrote ${outJson}`)

  const failedSsr = ssrResults.filter((r) => !r.pass)
  const failedBrowser = browserResults.filter(
    (b) =>
      b.httpStatus !== 200 ||
      b.missingDom.length > 0 ||
      b.forbiddenDom.length > 0 ||
      b.dom.hasOverflow ||
      b.dom.brokenImagesVisible > 0 ||
      b.pageErrorsCount > 0 ||
      b.sameOriginErrors.length > 0,
  )
  if (failedSsr.length > 0 || failedBrowser.length > 0) {
    console.error(`[probe-a4-real-stack] FAIL: ssrFailed=${failedSsr.length} browserFailed=${failedBrowser.length}`)
    process.exitCode = 1
  }
} finally {
  globalThis.fetch = origFetch
  await browser?.close().catch(() => {})
  await apiApp?.close().catch(() => {})
  await ctx?.close().catch(() => {})
  rmSync(tmpDir, { recursive: true, force: true })
}
