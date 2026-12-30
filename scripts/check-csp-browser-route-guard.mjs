#!/usr/bin/env node
/**
 * 零回环浏览器 CSP 响应头守卫（替代依赖 127.0.0.1 的截图探针）。
 *
 * 通过 Playwright `page.route('https://www.58q8.com/', ...)` 在进程内直接下发
 * 真实 HTTP `Content-Security-Policy` hash 档响应头与测试 HTML（零 TCP 监听），
 * 在真实 Chromium 中核验 1920x1080 与 390x844 两个视口：
 *   - 与响应头 sha256 匹配的内联脚本正常执行；
 *   - 未授权内联脚本被真实浏览器 CSP 拦截并触发 securitypolicyviolation；
 *   - 无横向溢出（scrollWidth <= innerWidth）。
 *
 * 说明：本脚本证明的是「浏览器对 hash 档 HTTP CSP 响应头的真实强制执行」，
 * 不等同于完整 next start 生产构建首页截图（后者需可回环环境或 CI Linux runner）。
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const require = createRequire(resolve(ROOT, 'package.json'))
const { chromium } = require('@playwright/test')

function findExecutablePath() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean)
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  return undefined
}

const allowedScript = 'window.__csp_hash_allowed = 1;'
const blockedScript = 'window.__csp_hash_blocked = 1;'
const allowedHash = `sha256-${createHash('sha256').update(allowedScript, 'utf8').digest('base64')}`
const cspHeader = [
  "default-src 'self'",
  `script-src 'self' '${allowedHash}'`,
  "style-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ')

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>CSP Hash Zero-Loopback Guard</title>
  <style>html,body{margin:0;padding:0;max-width:100%;overflow-x:hidden;font-family:sans-serif}main{padding:16px}</style>
  <script>${allowedScript}</script>
  <script>${blockedScript}</script>
</head>
<body><main id="main-content"><h1>CSP Hash Browser Enforcement Guard</h1></main></body>
</html>`

const executablePath = findExecutablePath()
const browser = await chromium.launch({
  ...(executablePath ? { executablePath } : {}),
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
})

const viewports = [
  { name: '1920', width: 1920, height: 1080 },
  { name: '390', width: 390, height: 844 },
]

const report = {
  mode: 'zero-loopback-route-intercept (NOT a live next start screenshot)',
  cspHeader,
  viewports: {},
}
const failures = []

try {
  for (const vp of viewports) {
    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } })
    const page = await context.newPage()
    const consoleErrors = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    await page.route('https://www.58q8.com/', async (route) => {
      await route.fulfill({
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'private, no-store, max-age=0, must-revalidate',
          vary: 'Cookie, Authorization, RSC, Next-Router-State-Tree, Accept-Language',
          'content-security-policy': cspHeader,
          'x-home-cache': 'HIT',
          'x-home-cache-query': 'canonical',
          'x-home-cache-circuit': 'closed',
        },
        body: html,
      })
    })
    const resp = await page.goto('https://www.58q8.com/', { waitUntil: 'load', timeout: 20_000 })
    const result = await page.evaluate(() => ({
      allowed: window.__csp_hash_allowed ?? null,
      blocked: window.__csp_hash_blocked ?? null,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    }))
    const headers = resp ? resp.headers() : {}
    const cspErrorSeen = consoleErrors.some((e) => /Content Security Policy|Refused to execute inline script/i.test(e))
    report.viewports[vp.name] = {
      status: resp?.status() ?? null,
      xHomeCache: headers['x-home-cache'] ?? null,
      cacheControl: headers['cache-control'] ?? null,
      ...result,
      cspErrorSeen,
      consoleErrorCount: consoleErrors.length,
    }
    if (result.allowed !== 1) failures.push(`${vp.name}: hashed inline script failed to execute`)
    if (result.blocked !== null) failures.push(`${vp.name}: unhashed inline script was NOT blocked`)
    if (!cspErrorSeen) failures.push(`${vp.name}: expected browser CSP block console error`)
    if (result.overflow) failures.push(`${vp.name}: horizontal overflow detected`)
    await context.close()
  }
} finally {
  await browser.close()
}

report.status = failures.length === 0 ? 'PASS' : 'FAIL'
report.failures = failures
console.log(JSON.stringify(report, null, 2))
process.exit(failures.length === 0 ? 0 : 1)
