#!/usr/bin/env node
/**
 * W270 · 搜索卡截图链无人值守入口（一条命令从零出三张图）。
 *
 * 为什么需要：W235 截图脚本依赖「dev server 已起」，本机常驻服务/端口冲突让
 * 设计复核必须靠人肉代跑。本 runner 自包含：
 *   1. 扫一个高位空闲端口（避开 3000/3005/8787 与常见 dev 端口）；
 *   2. 用已有生产构建 `apps/web/.next` 起 `next start`（独立端口 + 独立 dist）；
 *   3. HTTP 轮询等 ready；
 *   4. 以 BASE=该端口调 W235 截图脚本出三张 PNG；
 *   5. finally 只杀**自己 spawn 的那个 PID**（Windows 用 taskkill /T /PID 精确杀
 *      该进程树；POSIX 用 child.kill），绝不扫描/匹配/杀系统既有服务进程。
 *
 * 用法：node deliverables/evidence/search-card-screenshot-runner.mjs
 * 产出：deliverables/evidence/search-card-favorite-btn.png
 *       deliverables/evidence/search-palette-full.png
 *       deliverables/evidence/search-card-touch.png
 */
import { spawn, spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import { existsSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..') // evidence -> deliverables -> repo root
const WEB_DIR = resolve(ROOT, 'apps', 'web')
const NEXT_BIN = resolve(WEB_DIR, 'node_modules', 'next', 'dist', 'bin', 'next')
const SHOT_SCRIPT = resolve(HERE, 'search-card-screenshot-2026-12-01.mjs')
const AVOID = new Set([3000, 3005, 8787, 3200, 3100, 8900])
const START_PORT = 3847

function portFree(port) {
  return new Promise((res) => {
    const s = createServer()
    s.unref()
    s.on('error', () => res(false))
    s.listen(port, '127.0.0.1', () => s.close(() => res(true)))
  })
}
async function pickPort() {
  for (let p = START_PORT; p < START_PORT + 120; p++) {
    if (!AVOID.has(p) && await portFree(p)) return p
  }
  throw new Error('找不到空闲端口')
}
async function ready(base) {
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    try {
      const r = await fetch(base + '/', { signal: AbortSignal.timeout(2000) })
      if (r.ok || r.status === 404) return true // 404 也算 server 已监听
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 800))
  }
  throw new Error('server 90s 内未 ready: ' + base)
}
function killOnly(child) {
  if (!child || child.exitCode !== null) return
  if (process.platform === 'win32') {
    // /T 杀这个 PID 拉起的子树；/F 强制。PID 是本 runner 刚 spawn 的，精确可控。
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    child.kill('SIGTERM')
  }
}

if (!existsSync(NEXT_BIN)) throw new Error('缺少 next: ' + NEXT_BIN)
if (!existsSync(resolve(WEB_DIR, '.next', 'BUILD_ID'))) throw new Error('缺少生产构建 apps/web/.next')

const port = await pickPort()
const base = `http://localhost:${port}`
console.log(`[runner] 端口 ${port} (避开 3000/3005/8787)，base=${base}`)

const child = spawn(process.execPath, [NEXT_BIN, 'start', '-p', String(port), '-H', '127.0.0.1'], {
  cwd: WEB_DIR,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port) },
})
let serverLog = ''
child.stdout?.on('data', (d) => { serverLog += d.toString(); })
child.stderr?.on('data', (d) => { serverLog += d.toString(); })

try {
  await ready(base)
  console.log('[runner] server ready')
  const shot = spawnSync(process.execPath, [SHOT_SCRIPT], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, BASE: base }, // 截图脚本读 BASE 环境变量
  })
  if (shot.status !== 0) throw new Error('截图脚本失败 exit=' + shot.status)
  const outs = [
    'search-card-favorite-btn.png',
    'search-palette-full.png',
    'search-card-touch.png',
  ].map((n) => resolve(HERE, n))
  for (const p of outs) {
    if (!existsSync(p)) throw new Error('缺少产出 PNG: ' + p)
    console.log(`[runner] ${p}  ${statSync(p).size} bytes`)
  }
  console.log('[runner] OK 三张图已产出')
} catch (err) {
  console.error('[runner] FAIL ' + err.message)
  console.error('[runner] server log tail:\n' + serverLog.slice(-1200))
  process.exitCode = 1
} finally {
  killOnly(child) // 只杀自己起的，绝不碰既有 3005/8787 服务
  console.log('[runner] 已终止自起 server pid=' + child.pid)
}
