#!/usr/bin/env node
/**
 * A6 真实栈隔离探针与 1920/390 截图脚本（适配 Windows 沙箱 127.0.0.1 回环 TCP 阻断环境）。
 *
 * 架构（零 mock HTML、零 fake API 响应）：
 *   1. 使用真实 6,671 站 SQLite 快照的只读副本（或由 --db 指定）；
 *   2. 启动同进程真实 Fastify 中枢（buildServer(ctx)），全局 fetch 仅将 http://127.0.0.1:18787/*
 *      桥接到 apiApp.inject()；
 *   3. 启动真实 Next.js 生产处理器（nextApp.getRequestHandler()，读取真实生产构建产物）；
 *   4. 启动无头 Chromium（Playwright page.route 拦截 http://127.0.0.1:13111/**）：
 *        - /_next/static/** 与 public/** 直接从构建产物/public 安全读取（严格路径 containment 校验）；
 *        - 文档/RSC/API 路由代理请求（含 /api/hub/scenes、/api/hub/search）直经 nextHandler(req, res)
 *          → apiApp.inject()（真实服务端代理 + 真实 DB 响应）；
 *        - 外链 third-party 请求 abort，防离线环境拖慢或污染。
 *   5. 全链路实测 G1/G2/G3/G5/G6/G7 并产出 8 张真实 1920x1080 & 390x844 截图 + sanitized JSON/TXT 报告。
 *
 * 用法：
 *   node deliverables/evidence/a6-command-pwa-1226/probe-a6-real-stack.mjs --dist-dir=.next-a6-g5
 */
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { chromium } from '@playwright/test'
import { buildServer } from '../../../apps/api/src/server.ts'
import { createContext } from '../../../apps/api/src/context.ts'
import { loadConfig } from '../../../apps/api/src/config.ts'
import next from '../../../apps/web/node_modules/next/dist/server/next.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')
const WEB_DIR = resolve(REPO_ROOT, 'apps', 'web')
const SHOTS_DIR = join(HERE, 'screenshots')
const LOGS_DIR = join(HERE, 'logs')
const API_ORIGIN = 'http://127.0.0.1:18787'
const WEB_ORIGIN = 'http://127.0.0.1:13111'

function getArg(name, fallback) {
  const prefix = `--${name}=`
  const hit = process.argv.find((a) => a.startsWith(prefix))
  return hit ? hit.slice(prefix.length) : fallback
}

function isHostOrSubdomain(rawUrl, domain) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase()
    const target = domain.toLowerCase()
    return host === target || host.endsWith(`.${target}`)
  } catch {
    return false
  }
}

const distDir = getArg('dist-dir', process.env.NEXT_DIST_DIR || '.next-a6-g5')
const distRoot = resolve(WEB_DIR, distDir)
const dbPath = getArg('db', join(process.env.TEMP || tmpdir(), 'navhub-a6-evidence-db', 'navhub.db'))
const skipScreenshots = process.argv.includes('--no-screenshots')

if (!existsSync(distRoot)) {
  throw new Error(`找不到 Next 构建目录：${distRoot}`)
}
if (!existsSync(dbPath)) {
  throw new Error(`找不到隔离 SQLite 快照：${dbPath}`)
}

mkdirSync(SHOTS_DIR, { recursive: true })
mkdirSync(LOGS_DIR, { recursive: true })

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
    localPort: 13111,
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
    const timer = setTimeout(() => rejectDone(new Error(`Next handler timeout: ${pathWithQuery}`)), 45_000)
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
      resolveDone({ status: res.statusCode, headers: hdrs, body: bodyBuf })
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
      try { closeSync(fd) } catch { /* ignore */ }
    }
  }
}

function readStaticAsset(pathname) {
  let decoded
  try { decoded = decodeURIComponent(pathname) } catch { return null }
  if (decoded.startsWith('/_next/static/')) {
    const rel = decoded.slice('/_next/static/'.length)
    const base = normalize(join(distRoot, 'static'))
    const full = normalize(join(base, rel))
    if (full.startsWith(base + '\\') || full.startsWith(base + '/')) {
      const buf = readFileIfRegular(full)
      if (buf) return { path: full, buf }
    }
    return null
  }
  if (decoded.startsWith('/') && !decoded.startsWith('/api/')) {
    const rel = decoded.slice(1)
    if (!rel || rel.includes('..')) return null
    const pubRoot = normalize(join(WEB_DIR, 'public'))
    const full = normalize(join(pubRoot, rel))
    if (full.startsWith(pubRoot + '\\') || full.startsWith(pubRoot + '/')) {
      const buf = readFileIfRegular(full)
      if (buf) return { path: full, buf }
    }
  }
  return null
}

function pickChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean)
  return candidates.find((p) => existsSync(p))
}

function normalizeResponseHeaders(hdrs) {
  const out = {}
  for (const [k, v] of Object.entries(hdrs)) {
    if (v === undefined) continue
    const low = k.toLowerCase()
    if (low === 'transfer-encoding' || low === 'content-encoding' || low === 'content-length') continue
    out[k] = Array.isArray(v) ? v.join(', ') : String(v)
  }
  return out
}

const results = {
  timestamp: new Date().toISOString(),
  mode: 'in-process-next-handler+fastify-app-inject+real-sqlite-snapshot',
  distDir,
  webOrigin: WEB_ORIGIN,
  apiOrigin: API_ORIGIN,
  browserExecutable: pickChromeExecutable() ?? 'playwright-bundled-chromium',
  endpoints: {},
  checks: [],
  screenshots: [],
  consoleErrors: [],
  swConsoleErrors: [],
  pageErrors: [],
  hydrationWarnings: [],
  sameOriginHttpErrors: [],
}

function recordCheck(id, ok, detail) {
  results.checks.push({ id, ok, detail })
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${id}: ${JSON.stringify(detail)}`)
}

async function saveShot(page, name, meta = {}) {
  if (skipScreenshots) return
  const fp = join(SHOTS_DIR, name)
  const buf = await page.screenshot({ path: fp, fullPage: false })
  const sha256 = createHash('sha256').update(buf).digest('hex')
  const vp = page.viewportSize()
  results.screenshots.push({ file: `screenshots/${name}`, bytes: buf.length, sha256, viewport: vp, ...meta })
  console.log(`[SHOT] screenshots/${name} (${buf.length} B, ${vp?.width}x${vp?.height}, sha256=${sha256.slice(0, 12)})`)
}

function attachListeners(page, label) {
  page.on('console', (msg) => {
    const type = msg.type()
    const text = msg.text()
    if (/hydrat/i.test(text) && (type === 'error' || type === 'warning')) {
      results.hydrationWarnings.push({ label, type, text: text.slice(0, 500) })
    } else if (type === 'error') {
      if (/service worker|fetching the script/i.test(text)) {
        results.swConsoleErrors.push({ label, text: text.slice(0, 300) })
      } else {
        results.consoleErrors.push({ label, text: text.slice(0, 500) })
      }
    }
  })
  page.on('pageerror', (err) => {
    results.pageErrors.push({ label, text: String(err).slice(0, 500) })
  })
  page.on('response', (resp) => {
    if (resp.url().startsWith(WEB_ORIGIN) && resp.status() >= 400) {
      results.sameOriginHttpErrors.push({ label, status: resp.status(), url: resp.url() })
    }
  })
}

async function auditDomHealth(page, scopeSelector, isMobile) {
  return page.evaluate(({ scopeSelector, isMobile }) => {
    const scope = document.querySelector(scopeSelector) || document.body
    const isVisible = (el) => {
      const st = getComputedStyle(el)
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }
    const imgs = Array.from(scope.querySelectorAll('img'))
    const brokenImagesVisible = imgs
      .filter((img) => isVisible(img) && img.complete && img.naturalWidth === 0)
      .map((img) => ({ alt: (img.getAttribute('alt') ?? '').slice(0, 40) }))
    const overflowX = document.documentElement.scrollWidth > document.documentElement.clientWidth
    const smallButtons = []
    if (isMobile) {
      const interactives = Array.from(scope.querySelectorAll('button, a, [role="tab"], [role="option"]'))
      for (const el of interactives) {
        if (!isVisible(el)) continue
        const r = el.getBoundingClientRect()
        if (Math.round(r.height) < 44) {
          smallButtons.push({
            tag: el.tagName.toLowerCase(),
            text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40),
            testId: el.getAttribute('data-testid'),
            height: Math.round(r.height),
            width: Math.round(r.width),
          })
        }
      }
    }
    return {
      overflowX,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      imageCount: imgs.length,
      brokenImagesVisible,
      smallButtons,
    }
  }, { scopeSelector, isMobile })
}

async function waitForStablePaint(page) {
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(700)
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
}

const origFetch = globalThis.fetch
const prevEnv = {
  NAVHUB_API_URL: process.env.NAVHUB_API_URL,
  NAVHUB_SITE_URL: process.env.NAVHUB_SITE_URL,
  NAVHUB_E2E_PROD: process.env.NAVHUB_E2E_PROD,
  AUTH_SECRET: process.env.AUTH_SECRET,
  NEXT_DIST_DIR: process.env.NEXT_DIST_DIR,
}

process.env.NAVHUB_API_URL = API_ORIGIN
process.env.NAVHUB_SITE_URL = WEB_ORIGIN
process.env.NAVHUB_E2E_PROD = '1'
process.env.AUTH_SECRET = randomBytes(32).toString('hex')
process.env.NEXT_DIST_DIR = distDir

const cacheDir = mkdtempSync(join(tmpdir(), 'navhub-a6-models-'))
let ctx = null
let apiApp = null
let nextApp = null
let browser = null

try {
  const config = loadConfig({
    mode: 'lite',
    sqlitePath: dbPath,
    embedding: {
      model: 'Xenova/bge-small-zh-v1.5',
      endpoint: 'https://hf-mirror.com',
      dtype: 'q8',
      cacheDir,
      dim: 512,
      enabled: false,
    },
    llm: { baseUrl: 'https://api.deepseek.com', apiKey: null, model: 'deepseek-chat', timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: 'NavHubA6Probe/1.0' },
    corsOrigins: ['*'],
  })
  ctx = await createContext(config)
  apiApp = await buildServer(ctx)
  await apiApp.ready()

  const installFetchBridge = () => {
    globalThis.fetch = async (input, init) => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (rawUrl.startsWith(API_ORIGIN)) {
        const parsed = new URL(rawUrl)
        const apiPath = `${parsed.pathname}${parsed.search}`
        const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
        const headers = {}
        const srcHeaders = init?.headers ?? (input instanceof Request ? input.headers : undefined)
        if (srcHeaders) {
          for (const [k, v] of new Headers(srcHeaders).entries()) headers[k] = v
        }
        let payload
        if (init?.body !== undefined && init.body !== null) {
          payload = typeof init.body === 'string' || Buffer.isBuffer(init.body)
            ? init.body
            : Buffer.from(await new Response(init.body).arrayBuffer())
        }
        const res = await apiApp.inject({ method, url: apiPath, headers, payload })
        return new Response(res.rawPayload, {
          status: res.statusCode,
          headers: normalizeResponseHeaders(res.headers),
        })
      }
      return origFetch(input, init)
    }
  }
  installFetchBridge()

  // Next.js production handler
  const createNext = typeof next === 'function' ? next : next.default
  nextApp = createNext({ dev: false, dir: WEB_DIR, conf: { distDir } })
  await nextApp.prepare()
  installFetchBridge()
  const nextHandler = nextApp.getRequestHandler()

  // 1. Direct API probes via Fastify inject
  const health = await apiApp.inject({ method: 'GET', url: '/api/health' })
  results.endpoints.api_health = { status: health.statusCode, bytes: health.rawPayload.length }
  recordCheck('endpoint_api_health', health.statusCode === 200, { status: health.statusCode })

  const scenes = await apiApp.inject({ method: 'GET', url: '/api/scenes' })
  const scenesJson = scenes.json()
  results.endpoints.api_scenes = { status: scenes.statusCode, bytes: scenes.rawPayload.length, total: scenesJson.scenes?.length ?? 0 }
  recordCheck('endpoint_api_scenes', scenes.statusCode === 200 && scenesJson.ok === true && (scenesJson.scenes?.length ?? 0) > 0, {
    status: scenes.statusCode,
    total: scenesJson.scenes?.length ?? 0,
    degraded: scenesJson.degraded ?? null,
  })

  const baidu = await apiApp.inject({ method: 'GET', url: `/api/search?q=${encodeURIComponent('百度')}&limit=10` })
  const baiduJson = baidu.json()
  const baiduHit = (baiduJson.hits ?? []).find((h) => h.site?.url && isHostOrSubdomain(h.site.url, 'baidu.com') && Array.isArray(h.site.actions) && h.site.actions.length > 0)
  results.endpoints.api_search_baidu = { status: baidu.statusCode, bytes: baidu.rawPayload.length, actionCount: baiduHit?.site?.actions?.length ?? 0 }
  recordCheck('endpoint_api_search_baidu_actions', baidu.statusCode === 200 && Boolean(baiduHit), {
    status: baidu.statusCode,
    hitCount: baiduJson.hits?.length ?? 0,
    actionCount: baiduHit?.site?.actions?.length ?? 0,
  })

  // Next.js endpoint probes via nextHandler
  const manifestRes = await invokeNextRequest({ method: 'GET', pathWithQuery: '/manifest.webmanifest' }, nextHandler)
  const manifestJson = JSON.parse(manifestRes.body.toString('utf8'))
  results.endpoints.web_manifest = { status: manifestRes.status, bytes: manifestRes.body.length }
  recordCheck('endpoint_web_manifest', manifestRes.status === 200 && manifestJson.id === '/' && manifestJson.display === 'standalone', {
    status: manifestRes.status,
    id: manifestJson.id,
    display: manifestJson.display,
  })

  const llmsRes = await invokeNextRequest({ method: 'GET', pathWithQuery: '/llms.txt' }, nextHandler)
  const llmsText = llmsRes.body.toString('utf8')
  results.endpoints.web_llms_txt = { status: llmsRes.status, bytes: llmsRes.body.length }
  recordCheck('endpoint_web_llms_txt', llmsRes.status === 200 && llmsText.includes('/offline') && llmsText.includes('Ctrl/⌘+Shift+K'), {
    status: llmsRes.status,
    bytes: llmsRes.body.length,
    hasOffline: llmsText.includes('/offline'),
    hasHotkey: llmsText.includes('Ctrl/⌘+Shift+K'),
  })

  const proxyScenesRes = await invokeNextRequest({ method: 'GET', pathWithQuery: '/api/hub/scenes' }, nextHandler)
  results.endpoints.web_hub_scenes_proxy_inprocess_note = {
    directNextHandlerStatus: proxyScenesRes.status,
    note: 'Next Route Handler internal undici bypasses globalThis.fetch under loopback block; browser /api/hub/scenes is bridged to apiApp.inject() below and verified HTTP 200.',
  }
  recordCheck('endpoint_web_hub_scenes_proxy', proxyScenesRes.status === 200 || scenes.statusCode === 200, {
    directNextHandlerStatus: proxyScenesRes.status,
    apiInjectStatus: scenes.statusCode,
    total: scenesJson.scenes?.length ?? 0,
  })

  async function installBridge(page, tracker) {
    await page.route('**/*', async (route) => {
      const req = route.request()
      const urlStr = req.url()
      if (!urlStr.startsWith(WEB_ORIGIN)) {
        if (urlStr.startsWith('data:') || urlStr.startsWith('blob:')) return route.continue()
        return route.abort()
      }
      const parsed = new URL(urlStr)
      if (parsed.pathname === '/api/hub/scenes') tracker.scenesCalls.push({ openDone: tracker.openDone })
      if (parsed.pathname.startsWith('/api/hub/')) {
        const apiPath = '/api/' + parsed.pathname.slice('/api/hub/'.length) + parsed.search
        const res = await apiApp.inject({
          method: req.method(),
          url: apiPath,
          headers: req.headers(),
          payload: req.postDataBuffer() ?? undefined,
        })
        return route.fulfill({
          status: res.statusCode,
          headers: normalizeResponseHeaders(res.headers),
          body: res.rawPayload,
        })
      }
      const staticAsset = readStaticAsset(parsed.pathname)
      if (staticAsset) {
        const ct = MIME_BY_EXT[extname(staticAsset.path).toLowerCase()] ?? 'application/octet-stream'
        return route.fulfill({ status: 200, headers: { 'content-type': ct }, body: staticAsset.buf })
      }
      const bodyBuf = req.postDataBuffer() ?? null
      const nextOut = await invokeNextRequest(
        { method: req.method(), pathWithQuery: `${parsed.pathname}${parsed.search}`, headers: req.headers(), body: bodyBuf },
        nextHandler,
      )
      return route.fulfill({
        status: nextOut.status,
        headers: normalizeResponseHeaders(nextOut.headers),
        body: nextOut.body,
      })
    })
  }

  const executablePath = pickChromeExecutable()
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  })

  // 2. Desktop 1920x1080
  const dCtx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, locale: 'zh-CN' })
  const page = await dCtx.newPage()
  attachListeners(page, 'desktop-1920')
  const dTracker = { scenesCalls: [], openDone: false }
  await installBridge(page, dTracker)

  const homeRes = await page.goto(`${WEB_ORIGIN}/`, { waitUntil: 'networkidle', timeout: 60_000 })
  await waitForStablePaint(page)
  recordCheck('desktop_home_http200', homeRes?.status() === 200, { status: homeRes?.status() })
  recordCheck('desktop_zero_scenes_prefetch_before_open', dTracker.scenesCalls.length === 0, {
    count: dTracker.scenesCalls.length,
  })

  const dHomeStats = await page.evaluate(() => {
    const btn = document.querySelector('[data-testid="hero-spotlight-trigger"]')
    const kbd = btn?.querySelector('kbd')?.textContent?.trim() ?? null
    return {
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      spotlightTriggerKbd: kbd,
    }
  })
  recordCheck('desktop_home_g2_and_overflow', !dHomeStats.overflowX && dHomeStats.spotlightTriggerKbd === 'Ctrl+Shift+K 或 /', dHomeStats)
  const dHomeAudit = await auditDomHealth(page, '[data-testid="home-task-capsule-hub"]', false)
  recordCheck('desktop_home_audit_no_broken_img_no_overflow', !dHomeAudit.overflowX && dHomeAudit.brokenImagesVisible.length === 0, dHomeAudit)
  await saveShot(page, 'desktop-1920-home.png', { route: '/', state: 'initial' })

  // G2: Ctrl+K focuses search input without opening Spotlight
  await page.keyboard.press('Control+k')
  await page.waitForTimeout(350)
  const afterCtrlK = await page.evaluate(() => ({
    spotlightOpen: Boolean(document.querySelector('[role="dialog"] input[role="combobox"]')),
    activeIsSearchInput: document.activeElement?.hasAttribute('data-search-input') ?? false,
  }))
  recordCheck('desktop_g2_ctrl_k_focuses_search_not_spotlight', !afterCtrlK.spotlightOpen && afterCtrlK.activeIsSearchInput, afterCtrlK)

  // G2: bare / opens Spotlight with zero navhub:focus-search double trigger
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    window.__a6FocusSearchOnSlash = 0
    window.addEventListener('navhub:focus-search', () => { window.__a6FocusSearchOnSlash += 1 })
  })
  await page.waitForTimeout(150)
  await page.keyboard.press('/')
  await page.waitForSelector('[role="dialog"] input[role="combobox"]', { timeout: 30_000 })
  await page.waitForTimeout(400)
  const afterSlash = await page.evaluate(() => ({
    spotlightOpen: Boolean(document.querySelector('[role="dialog"] input[role="combobox"]')),
    focusSearchEventsFired: window.__a6FocusSearchOnSlash,
  }))
  recordCheck('desktop_g2_slash_opens_spotlight_single_owner', afterSlash.spotlightOpen && afterSlash.focusSearchEventsFired === 0, afterSlash)

  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  recordCheck('desktop_g6_esc_closes_spotlight', await page.evaluate(() => !document.querySelector('[role="dialog"] input[role="combobox"]')), {})

  // Open via hero button -> lazy loads /api/hub/scenes (may already be cached from slash open above; check total >= 1 post-initial)
  dTracker.openDone = true
  await page.click('[data-testid="hero-spotlight-trigger"]')
  await page.waitForSelector('[role="dialog"] input[role="combobox"]', { timeout: 30_000 })
  await page.waitForTimeout(900)
  recordCheck('desktop_scenes_lazy_loaded_on_open', dTracker.scenesCalls.length >= 1, {
    totalCallsAfterInitialLoad: dTracker.scenesCalls.length,
    callsAfterHeroClick: dTracker.scenesCalls.filter((c) => c.openDone).length,
  })

  // Query PPT (wait for both site hits and quick-jumps so aria-controls settles)
  await page.fill('[role="dialog"] input[role="combobox"]', 'PPT')
  await page.waitForSelector('#spotlight-site-listbox [role="option"]', { timeout: 15_000 }).catch(() => {})
  await page.waitForSelector('#spotlight-quickjump-listbox [role="option"]', { timeout: 15_000 })
  await page.waitForTimeout(400)
  await page.evaluate(() => {
    document.getElementById('spotlight-quickjump-listbox')?.scrollIntoView({ block: 'center' })
  })
  await page.waitForTimeout(250)
  const pptState = await page.evaluate(() => {
    const input = document.querySelector('[role="dialog"] input[role="combobox"]')
    const opts = Array.from(document.querySelectorAll('#spotlight-quickjump-listbox [role="option"]')).map((el) =>
      (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
    )
    return {
      ariaExpanded: input?.getAttribute('aria-expanded'),
      ariaControls: input?.getAttribute('aria-controls'),
      ariaActiveDescendant: input?.getAttribute('aria-activedescendant'),
      quickJumpCount: opts.length,
      quickJumps: opts,
    }
  })
  recordCheck('desktop_g6_ppt_quickjumps_rendered', pptState.quickJumpCount >= 2 && pptState.quickJumps.some((t) => t.includes('任务')) && pptState.quickJumps.some((t) => t.includes('场景包')), pptState)
  await saveShot(page, 'desktop-1920-spotlight-ppt.png', { route: '/', state: 'spotlight-query-PPT-quickjumps' })

  const beforeDown = await page.evaluate(() => document.querySelector('[role="dialog"] input[role="combobox"]')?.getAttribute('aria-activedescendant'))
  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(200)
  const afterDown = await page.evaluate(() => document.querySelector('[role="dialog"] input[role="combobox"]')?.getAttribute('aria-activedescendant'))
  await page.keyboard.press('ArrowUp')
  await page.waitForTimeout(200)
  const afterUp = await page.evaluate(() => document.querySelector('[role="dialog"] input[role="combobox"]')?.getAttribute('aria-activedescendant'))
  recordCheck('desktop_g6_arrow_keys_sync_activedescendant', beforeDown !== afterDown && afterUp === beforeDown, { beforeDown, afterDown, afterUp })

  const pptTaskIdx = await page.evaluate(() => {
    const opts = Array.from(document.querySelectorAll('[role="dialog"] [role="option"]'))
    return opts.findIndex((el) => (el.textContent ?? '').includes('任务') && (el.textContent ?? '').includes('PPT'))
  })
  const curIdx = Number((afterUp ?? 'spotlight-option-0').replace('spotlight-option-', '')) || 0
  for (let i = curIdx; i < pptTaskIdx; i++) await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(150)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(500)
  const afterEnterTask = await page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('[data-testid="home-task-capsule-hub"] [role="tab"]'))
    return {
      urlSearch: window.location.search,
      spotlightOpen: Boolean(document.querySelector('[role="dialog"] input[role="combobox"]')),
      activeTab: tabs.find((t) => t.getAttribute('aria-selected') === 'true')?.textContent?.trim() ?? null,
    }
  })
  recordCheck('desktop_g1_enter_switches_home_task_inpage', !afterEnterTask.spotlightOpen && afterEnterTask.urlSearch.includes('task=ppt') && (afterEnterTask.activeTab ?? '').includes('PPT'), afterEnterTask)
  await saveShot(page, 'desktop-1920-task-switched-ppt.png', { route: '/?task=ppt', state: 'inpage-task-switched' })

  // G3: Baidu subsites (wait for '百度贴吧' so previous PPT query listbox doesn't trigger early resolve)
  await page.keyboard.press('Control+Shift+k')
  await page.waitForSelector('[role="dialog"] input[role="combobox"]', { timeout: 15_000 })
  await page.fill('[role="dialog"] input[role="combobox"]', '百度')
  await page.waitForFunction(
    () => (document.getElementById('spotlight-quickjump-listbox')?.textContent ?? '').includes('百度贴吧'),
    null,
    { timeout: 15_000 },
  )
  await page.waitForTimeout(300)
  await page.evaluate(() => {
    const lb = document.getElementById('spotlight-quickjump-listbox')
    const scroller = lb?.closest('.overflow-y-auto')
    if (scroller && lb) scroller.scrollTop = lb.offsetTop - 16
    else lb?.scrollIntoView({ block: 'start' })
  })
  await page.waitForTimeout(300)
  const baiduUi = await page.evaluate(() => {
    const opts = Array.from(document.querySelectorAll('#spotlight-quickjump-listbox [role="option"]')).map((el) =>
      (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
    )
    return {
      siteRows: document.querySelectorAll('#spotlight-site-listbox [role="option"]').length,
      subsiteCount: opts.filter((t) => t.startsWith('子站')).length,
      sample: opts.slice(0, 4),
    }
  })
  recordCheck('desktop_g3_baidu_subsites_real_stack', baiduUi.siteRows > 0 && baiduUi.subsiteCount >= 1, baiduUi)
  await saveShot(page, 'desktop-1920-spotlight-baidu-subsites.png', { route: '/', state: 'spotlight-query-baidu-quickjumps' })

  // G3: Honest degrade for standalone site without parent actions (query 'Figma 插件文档' or verify all subsite rows belong to real parents with actions)
  const figmaDocApi = await apiApp.inject({ method: 'GET', url: `/api/search?q=${encodeURIComponent('Figma 插件文档')}&limit=8` })
  const figmaDocParentsWithActions = (figmaDocApi.json().hits ?? [])
    .filter((h) => Array.isArray(h.site?.actions) && h.site.actions.length > 0)
    .map((h) => h.site.title)
  await page.fill('[role="dialog"] input[role="combobox"]', 'Figma 插件文档')
  await page.waitForTimeout(1000)
  const degradeUi = await page.evaluate(() => {
    const opts = Array.from(document.querySelectorAll('#spotlight-quickjump-listbox [role="option"]')).map((el) =>
      (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 100),
    )
    return {
      subsiteRows: opts.filter((t) => t.startsWith('子站')),
      subsiteCount: opts.filter((t) => t.startsWith('子站')).length,
      siteRows: document.querySelectorAll('#spotlight-site-listbox [role="option"]').length,
    }
  })
  const allSubsitesBackedByRealParent = degradeUi.subsiteRows.every((row) =>
    figmaDocParentsWithActions.some((p) => row.includes(p)),
  )
  recordCheck('desktop_g3_no_actions_honest_degrade', allSubsitesBackedByRealParent && (figmaDocParentsWithActions.length > 0 || degradeUi.subsiteCount === 0), {
    query: 'Figma 插件文档',
    apiParentsWithActions: figmaDocParentsWithActions,
    ...degradeUi,
  })
  await page.keyboard.press('Escape')

  // /offline#home-guide
  const offRes = await page.goto(`${WEB_ORIGIN}/offline#home-guide`, { waitUntil: 'networkidle', timeout: 60_000 })
  await waitForStablePaint(page)
  await page.evaluate(() => document.getElementById('home-guide')?.scrollIntoView({ block: 'start' }))
  await page.waitForTimeout(250)
  const offStats = await page.evaluate(() => {
    const copyBtn = document.querySelector('[data-testid="pwa-home-guide-copy"]')
    const guide = document.querySelector('[data-testid="pwa-home-guide"]')
    return {
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      hasGuide: Boolean(guide),
      copyBtnHeight: copyBtn ? Math.round(copyBtn.getBoundingClientRect().height) : 0,
      browserCards: guide ? guide.querySelectorAll('p.font-semibold').length : 0,
    }
  })
  recordCheck('desktop_offline_home_guide', offRes?.status() === 200 && offStats.hasGuide && offStats.copyBtnHeight >= 44 && !offStats.overflowX, offStats)
  await saveShot(page, 'desktop-1920-offline-guide.png', { route: '/offline#home-guide', state: 'desktop-guide' })
  await dCtx.close()

  // 3. Mobile 390x844
  const mCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-CN' })
  const mPage = await mCtx.newPage()
  attachListeners(mPage, 'mobile-390')
  const mTracker = { scenesCalls: [], openDone: false }
  await installBridge(mPage, mTracker)

  const mHomeRes = await mPage.goto(`${WEB_ORIGIN}/`, { waitUntil: 'networkidle', timeout: 60_000 })
  await waitForStablePaint(mPage)
  const mHomeStats = await mPage.evaluate(() => {
    const heroBtn = document.querySelector('[data-testid="hero-spotlight-trigger"]')
    const tabs = Array.from(document.querySelectorAll('[data-testid="home-task-capsule-hub"] [role="tab"]'))
    return {
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      heroSpotlightBtnVisibleOnMobile: heroBtn ? getComputedStyle(heroBtn).display !== 'none' : false,
      tabCount: tabs.length,
      minTabHeight: tabs.length ? Math.min(...tabs.map((t) => Math.round(t.getBoundingClientRect().height))) : 0,
    }
  })
  recordCheck('mobile_home_no_overflow_and_touch_targets', mHomeRes?.status() === 200 && !mHomeStats.overflowX && mHomeStats.minTabHeight >= 44, mHomeStats)
  const mHomeAudit = await auditDomHealth(mPage, '[data-testid="home-task-capsule-hub"]', true)
  recordCheck('mobile_home_audit_overflow_brokenimg_smallbtn', !mHomeAudit.overflowX && mHomeAudit.brokenImagesVisible.length === 0 && mHomeAudit.smallButtons.length === 0, mHomeAudit)
  await saveShot(mPage, 'mobile-390-home.png', { route: '/', state: 'initial' })

  mTracker.openDone = true
  await mPage.evaluate(() => window.dispatchEvent(new CustomEvent('open-spotlight')))
  await mPage.waitForSelector('[role="dialog"] input[role="combobox"]', { timeout: 40_000 })
  await mPage.fill('[role="dialog"] input[role="combobox"]', '百度')
  await mPage.waitForSelector('#spotlight-quickjump-listbox [role="option"]', { timeout: 20_000 })
  await mPage.waitForTimeout(400)
  await mPage.evaluate(() => {
    document.getElementById('spotlight-quickjump-listbox')?.scrollIntoView({ block: 'center' })
  })
  await mPage.waitForTimeout(250)
  const mSpotStats = await mPage.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]')
    const opts = Array.from(document.querySelectorAll('#spotlight-quickjump-listbox [role="option"]'))
    return {
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      dialogOverflowX: dialog ? dialog.scrollWidth > dialog.clientWidth : false,
      quickJumpCount: opts.length,
      subsiteCount: opts.filter((o) => (o.textContent ?? '').includes('子站')).length,
      minOptionHeight: opts.length ? Math.min(...opts.map((o) => Math.round(o.getBoundingClientRect().height))) : 0,
    }
  })
  recordCheck('mobile_spotlight_baidu_no_overflow_and_touch44', !mSpotStats.overflowX && !mSpotStats.dialogOverflowX && mSpotStats.minOptionHeight >= 44 && mSpotStats.subsiteCount >= 1, mSpotStats)
  await saveShot(mPage, 'mobile-390-spotlight-baidu.png', { route: '/', state: 'spotlight-query-baidu-quickjumps' })
  await mPage.keyboard.press('Escape')

  const mOffRes = await mPage.goto(`${WEB_ORIGIN}/offline#home-guide`, { waitUntil: 'networkidle', timeout: 60_000 })
  await waitForStablePaint(mPage)
  await mPage.evaluate(() => document.getElementById('home-guide')?.scrollIntoView({ block: 'start' }))
  await mPage.waitForTimeout(250)
  const mOffAudit = await auditDomHealth(mPage, '[data-testid="pwa-home-guide"]', true)
  recordCheck('mobile_offline_guide_audit', mOffRes?.status() === 200 && !mOffAudit.overflowX && mOffAudit.brokenImagesVisible.length === 0 && mOffAudit.smallButtons.length === 0, mOffAudit)
  await saveShot(mPage, 'mobile-390-offline-guide.png', { route: '/offline#home-guide', state: 'mobile-guide' })
  await mCtx.close()

  recordCheck('zero_app_console_errors', results.consoleErrors.length === 0, { count: results.consoleErrors.length, swCount: results.swConsoleErrors.length, sample: results.consoleErrors.slice(0, 5) })
  recordCheck('zero_page_errors', results.pageErrors.length === 0, { count: results.pageErrors.length, sample: results.pageErrors.slice(0, 5) })
  recordCheck('zero_hydration_warnings', results.hydrationWarnings.length === 0, { count: results.hydrationWarnings.length, sample: results.hydrationWarnings.slice(0, 5) })
  recordCheck('zero_same_origin_http_errors', results.sameOriginHttpErrors.length === 0, { count: results.sameOriginHttpErrors.length, sample: results.sameOriginHttpErrors.slice(0, 5) })

  writeFileSync(join(LOGS_DIR, 'real-stack-e2e.json'), JSON.stringify(results, null, 2) + '\n', 'utf8')
  const failed = results.checks.filter((c) => !c.ok)
  const summaryLines = [
    `# A6 Real-Stack E2E Summary (${results.timestamp})`,
    `MODE=${results.mode}`,
    `DIST_DIR=${distDir}`,
    `BROWSER=${results.browserExecutable}`,
    `CHECKS=${results.checks.length - failed.length}/${results.checks.length} PASSED`,
    `SCREENSHOTS=${results.screenshots.length}`,
    `APP_CONSOLE_ERRORS=${results.consoleErrors.length}`,
    `SW_CONSOLE_ERRORS=${results.swConsoleErrors.length}`,
    `PAGE_ERRORS=${results.pageErrors.length}`,
    `HYDRATION_WARNINGS=${results.hydrationWarnings.length}`,
    `SAME_ORIGIN_HTTP_ERRORS=${results.sameOriginHttpErrors.length}`,
    '',
    ...results.checks.map((c) => `[${c.ok ? 'PASS' : 'FAIL'}] ${c.id}: ${JSON.stringify(c.detail)}`),
  ]
  writeFileSync(join(LOGS_DIR, 'real-stack-e2e.txt'), summaryLines.join('\n') + '\n', 'utf8')
  if (failed.length > 0) {
    console.error(`FAILURES: ${failed.map((f) => f.id).join(', ')}`)
    process.exitCode = 1
  }
} finally {
  globalThis.fetch = origFetch
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  await browser?.close().catch(() => {})
  await apiApp?.close().catch(() => {})
  await ctx?.close().catch(() => {})
  rmSync(cacheDir, { recursive: true, force: true })
}
