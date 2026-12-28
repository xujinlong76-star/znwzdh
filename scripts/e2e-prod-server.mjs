#!/usr/bin/env node
/**
 * E2E 生产模式全栈入口：重置 E2E 库 →（缺构建则先构建）→ 起中枢 API → 起 `next start`。
 *
 * 为什么 E2E 要跑生产构建（2026-12-05，E2E 提速线）：
 * CI 的 test-e2e 此前跑 `next dev`（turbopack 冷编译）：每条路由首访都要
 * 现场编译，1536 条用例里大量时间花在等编译而不是验行为，分片跑满
 * 30 分钟超时被取消（main 近 30 个 run 全 cancelled）。生产构建把编译
 * 前置成一次 ~3 分钟的构建，用例只付页面本身的成本。
 *
 * 与 dev 模式的语义对齐（断言面不变）：
 * - 同一个 E2E 独立库重置（逻辑与 e2e-web-server.mjs 一致：Playwright
 *   先起 webServer 再跑 globalSetup，重置必须发生在 API 打开 SQLite 之前）；
 * - 同一个中枢 API（apps/api `node src/main.ts`，与 dev-all 同一启动方式），
 *   直连 API 的 5 个 spec（first-visit-* / search / videos-smoke）行为不变；
 * - Web 侧 env（BFF 中枢地址、站点 URL）与 dev-all 一致；
 * - 其余 E2E 专用 env（关 embedding、关定时任务、关 Data Cache、限流放宽）
 *   由 playwright.config.ts 的 webServer.env 统一注入，本脚本只透传。
 *
 * 构建复用：dist 目录已有 BUILD_ID 就跳过构建（DIY CI 已有独立 build 步骤，
 * 本地复跑也不重复构建）。CI 全新 checkout 无构建产物，自动先构建一次。
 */
import { existsSync, mkdirSync, openSync, rmSync, writeSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { createConnection } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootDir = resolve(__dirname, '..')
const isWin = process.platform === 'win32'

const API_PORT = Number(process.env.NAVHUB_API_PORT || 8787)
const WEB_PORT = Number(process.env.NAVHUB_WEB_PORT || 3000)
const hubUrl = `http://127.0.0.1:${API_PORT}`
const webUrl = `http://localhost:${WEB_PORT}`
const distDir = process.env.NEXT_DIST_DIR || '.next-e2e'

// 猫挂件夹具媒体（与 e2e-web-server / CI 同一脚本，幂等）
{
  const placed = spawnSync(process.execPath, ['scripts/ensure-cat-media.mjs'], {
    cwd: rootDir,
    stdio: 'inherit',
  })
  if (placed.status !== 0) process.exit(placed.status ?? 1)
}

// 重置 E2E 库（带重试，理由同 e2e-web-server.mjs：上一轮被强杀的 API
// 可能还有几百毫秒的文件句柄未释放，Windows 上 unlink 会 EBUSY）
const dbPath = process.env.NAVHUB_E2E_DB_PATH
  ? resolve(rootDir, process.env.NAVHUB_E2E_DB_PATH)
  : resolve(rootDir, 'data/e2e/navhub-e2e.db')
mkdirSync(dirname(dbPath), { recursive: true })
{
  let lastError = null
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      for (const suffix of ['', '-journal', '-wal', '-shm']) {
        rmSync(`${dbPath}${suffix}`, { force: true })
      }
      lastError = null
      break
    } catch (err) {
      lastError = err
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  if (lastError) {
    console.error(`[e2e-prod] 无法重置 E2E 数据库（可能仍有进程占用）：${dbPath}`)
    console.error(lastError.message)
    console.error(`[e2e-prod] 先确认 E2E API 端口 :${API_PORT} 无残留进程，再重跑。`)
    process.exit(1)
  }
}

// 缺构建产物则先构建（CI 全新 checkout 走这条；DIY CI 已构建则跳过）
const buildIdPath = resolve(rootDir, 'apps/web', distDir, 'BUILD_ID')
if (!existsSync(buildIdPath)) {
  console.log(`[e2e-prod] 未找到 ${distDir}/BUILD_ID，先执行生产构建…`)
  // 构建堆上限单独放宽到 4096：playwright.config.ts 给 webServer 运行时封的
  // --max-old-space-size=2048（防服务端被 OOM killer 选中）会被构建子进程
  // 继承，next build 在 2GB 堆下 Mark-Compact OOM，8 个 E2E 分片全死于
  // webServer 起不来、一条用例没跑（2026-12-29 CI 存量红分诊实锤）。
  // 只替换堆上限、保留其余 NODE_OPTIONS（如 CI 的 --use-env-proxy）；
  // 运行时进程仍走 2048，不动 playwright.config.ts 的封顶口径。
  const buildNodeOptions = `${(process.env.NODE_OPTIONS || '')
    .replace(/--max-old-space-size=\d+/g, '')
    .trim()} --max-old-space-size=4096`.trim()
  const build = spawnSync('pnpm', ['--filter', 'navsphere', 'build'], {
    cwd: rootDir,
    stdio: 'inherit',
    shell: isWin,
    env: { ...process.env, NEXT_DIST_DIR: distDir, NODE_OPTIONS: buildNodeOptions },
  })
  if (build.status !== 0) {
    console.error('[e2e-prod] 生产构建失败，E2E 无法启动')
    process.exit(build.status ?? 1)
  }
}

// 中枢 API（与 dev-all 同一启动方式与 env 语义）
// 看门狗（round10/13 CI 实证）：CI runner 内存压力下 next-server 会被
// 静默杀死（无日志、后续用例 ERR_CONNECTION_REFUSED 连环假红）。子进程
// 异常退出时自动重启（上限 10 次），Playwright 的 webServer 本体保持
// 存活；重启窗口数秒，收敛轮询与用例重试可吸收。只重启本脚本 spawn
// 的进程，不按端口/进程名杀任何东西。
let shuttingDown = false
const MAX_RESTARTS = 10
let apiRestarts = 0
let webRestarts = 0
let apiProc = null
let webProc = null

// 同步写 stderr：管道下 console.error 是异步的，进程随后 exit 时日志会丢
// （round16 实证：重启日志一条未见）。看门狗日志必须同步落盘。
function watchdogLog(msg) {
  try { writeSync(2, `[e2e-prod] ${msg}\n`) } catch { /* stderr 已关 */ }
}

// 重启前等端口真正释放：next start 的 worker 进程可能在主进程死后短暂
// 占着端口，立刻重拉会 EADDRINUSE 秒退、把重启额度烧光。轮询 TCP
// 连接直到被拒（端口空闲）或 20s 超时。
function waitPortFree(port) {
  return new Promise((resolveWait) => {
    const deadline = Date.now() + 20_000
    const probe = () => {
      const socket = createConnection({ host: '127.0.0.1', port })
      socket.once('connect', () => {
        socket.destroy()
        if (Date.now() >= deadline) resolveWait()
        else setTimeout(probe, 500)
      })
      socket.once('error', () => resolveWait())
      socket.setTimeout(1000, () => {
        socket.destroy()
        if (Date.now() >= deadline) resolveWait()
        else setTimeout(probe, 500)
      })
    }
    probe()
  })
}

function startApi() {
  apiProc = spawn(process.execPath, ['src/main.ts'], {
    cwd: resolve(rootDir, 'apps/api'),
    stdio: 'inherit',
    env: {
      ...process.env,
      PORT: String(API_PORT),
      NAVHUB_SQLITE_PATH: process.env.NAVHUB_SQLITE_PATH ?? dbPath,
      NAVHUB_EMBEDDING_CACHE: process.env.NAVHUB_EMBEDDING_CACHE ?? resolve(rootDir, 'data/models'),
    },
  })
  apiProc.on('exit', (code, signal) => {
    if (shuttingDown) return
    if (apiRestarts >= MAX_RESTARTS) {
      watchdogLog(`中枢 API 异常退出（code=${code} signal=${signal}），重启已达上限 ${MAX_RESTARTS}，放弃`)
      killAll()
      process.exit(code ?? 1)
    }
    apiRestarts += 1
    watchdogLog(`中枢 API 异常退出（code=${code} signal=${signal}），第 ${apiRestarts} 次重启…`)
    void waitPortFree(API_PORT).then(() => {
      if (!shuttingDown) startApi()
    })
  })
}
startApi()
function killAll() {
  shuttingDown = true
  try {
    if (isWin) {
      if (apiProc?.pid) spawn('taskkill', ['/pid', String(apiProc.pid), '/T', '/F'])
      if (webProc?.pid) spawn('taskkill', ['/pid', String(webProc.pid), '/T', '/F'])
    } else {
      if (apiProc?.pid) apiProc.kill('SIGTERM')
      if (webProc?.pid) {
        // CI 下 webProc 是 detached 监督进程（自成进程组）：按组发信号，
        // 否则 next-server 孙进程成孤儿继续占着 Playwright 的 stdio 管道，
        // webServer 收尾等不到管道关闭、整作业挂到超时（round26 实证：
        // 14 例全过后挂 20 分钟被取消）。
        try { process.kill(-webProc.pid, 'SIGTERM') } catch { webProc.kill('SIGTERM') }
      }
    }
  } catch {
    // 忽略清理异常
  }
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    killAll()
    // 不立刻 exit：等子进程真正退出（stdio 管道随之关闭，Playwright
    // webServer 收尾才等得到 close）；2s 后 SIGKILL 兜底，3s 强制退出。
    setTimeout(() => {
      try { if (apiProc?.pid) apiProc.kill('SIGKILL') } catch { /* 已退出 */ }
      try { if (webProc?.pid) process.kill(-webProc.pid, 'SIGKILL') } catch { /* 已退出 */ }
    }, 2000)
    setTimeout(() => process.exit(0), 3000)
  })
}
// 等 API 健康后再起 Web（与 dev-all 同一节奏）
{
  const startWait = Date.now()
  let healthy = false
  while (Date.now() - startWait < 60_000) {
    try {
      // SEC-32：单次探活 5 秒超时 + 消费响应体。无信号 fetch 在 API 只建连
      // 不回包时会把循环拖过 60 秒外层墙钟；不消费 body 会挂住 keep-alive 连接。
      const res = await fetch(`${hubUrl}/api/health`, { signal: AbortSignal.timeout(5_000) })
      await res.arrayBuffer().catch(() => {})
      if (res.ok) {
        healthy = true
        break
      }
    } catch {
      // API 尚未就绪，继续探测
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  if (!healthy) {
    console.error('[e2e-prod] 中枢 API 60 秒内未就绪，放弃启动 Web')
    killAll()
    process.exit(1)
  }
}

const nextBin = resolve(rootDir, 'apps/web/node_modules/next/dist/bin/next')
function startWeb() {
  // CI：Web 交独立监督进程（detached 进程组）。round16/17 实证 OOM
  // 会把本父进程与 next-server 一并杀掉，进程内看门狗随之失效；
  // 监督进程独立存活、只负责重拉 next start。本地保持直拉。
  if (process.env.CI) {
    // 监督进程 stdio 落文件、不继承 Playwright 管道：detached 孙进程
    // 若继承管道，webServer 收尾时管道迟迟不关、Playwright 挂到作业
    // 超时（round26/27 实证：用例全过后挂 17–20 分钟）。日志落
    // e2e-web-supervisor.log，排障时随 test-results 一并可查。
    mkdirSync(resolve(rootDir, 'test-results'), { recursive: true })
    const supervisorLogFd = openSync(resolve(rootDir, 'test-results/e2e-web-supervisor.log'), 'a')
    webProc = spawn(process.execPath, [resolve(rootDir, 'scripts/e2e-web-supervisor.mjs')], {
      cwd: rootDir,
      stdio: ['ignore', supervisorLogFd, supervisorLogFd],
      detached: true,
      env: {
        ...process.env,
        NAVHUB_WEB_PORT: String(WEB_PORT),
        NAVHUB_API_PORT: String(API_PORT),
        NEXT_DIST_DIR: distDir,
        NAVHUB_E2E_PROD: '1',
        NAVHUB_ADMIN_IDS: process.env.NAVHUB_ADMIN_IDS ?? 'e2e-admin',
        // 与下方直拉分支同口径：监督进程 env 缺这两项时 Web 回落默认
        // localhost:8787 中枢——CI 默认端口恰好对上才没暴露，换端口
        // （e2e-local 3200/8900 + CI=1）首页恒降级兜底、种子不收敛
        // （2026-12-13 本地实证 display-mode 种子 150s 未生效）。
        NAVHUB_STORAGE_BASE_URL: process.env.NAVHUB_STORAGE_BASE_URL ?? hubUrl,
        NAVHUB_SITE_URL: process.env.NAVHUB_SITE_URL ?? webUrl,
      },
    })
    webProc.unref()
    webProc.on('exit', (code, signal) => {
      if (shuttingDown) return
      watchdogLog(`Web 监督进程退出（code=${code} signal=${signal}），重拉监督进程…`)
      void waitPortFree(WEB_PORT).then(() => {
        if (!shuttingDown) startWeb()
      })
    })
    return
  }
  webProc = spawn(process.execPath, [nextBin, 'start', '-p', String(WEB_PORT), '-H', '127.0.0.1'], {
    cwd: resolve(rootDir, 'apps/web'),
    stdio: 'inherit',
    env: {
      ...process.env,
      PORT: String(WEB_PORT),
      NEXT_DIST_DIR: distDir,
      // 与 CI 监督进程分支同口径：本地 e2e 生产服务器以 localhost 注入
      // SITE_URL，origin.ts 生产非公网守卫只认这个专用标记豁免（CI 不豁免）
      NAVHUB_E2E_PROD: '1',
      NAVHUB_STORAGE_BASE_URL: process.env.NAVHUB_STORAGE_BASE_URL ?? hubUrl,
      NAVHUB_SITE_URL: process.env.NAVHUB_SITE_URL ?? webUrl,
      // 与 CI 分支同口径：本地 e2e 生产服务器以 localhost 注入 SITE_URL，
      // origin.ts 的生产非公网守卫靠此标记豁免
      NAVHUB_E2E_PROD: '1',
    },
  })
  webProc.on('exit', (code, signal) => {
    if (shuttingDown) return
    if (webRestarts >= MAX_RESTARTS) {
      watchdogLog(`Web 前端异常退出（code=${code} signal=${signal}），重启已达上限 ${MAX_RESTARTS}，放弃`)
      killAll()
      process.exit(code ?? 1)
    }
    webRestarts += 1
    watchdogLog(`Web 前端异常退出（code=${code} signal=${signal}），第 ${webRestarts} 次重启…`)
    void waitPortFree(WEB_PORT).then(() => {
      if (!shuttingDown) startWeb()
    })
  })
}
startWeb()
