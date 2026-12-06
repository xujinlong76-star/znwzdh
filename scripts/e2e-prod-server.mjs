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
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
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
  const build = spawnSync('pnpm', ['--filter', 'navsphere', 'build'], {
    cwd: rootDir,
    stdio: 'inherit',
    shell: isWin,
    env: { ...process.env, NEXT_DIST_DIR: distDir },
  })
  if (build.status !== 0) {
    console.error('[e2e-prod] 生产构建失败，E2E 无法启动')
    process.exit(build.status ?? 1)
  }
}

// 中枢 API（与 dev-all 同一启动方式与 env 语义）
const apiProc = spawn(process.execPath, ['src/main.ts'], {
  cwd: resolve(rootDir, 'apps/api'),
  stdio: 'inherit',
  env: {
    ...process.env,
    PORT: String(API_PORT),
    NAVHUB_SQLITE_PATH: process.env.NAVHUB_SQLITE_PATH ?? dbPath,
    NAVHUB_EMBEDDING_CACHE: process.env.NAVHUB_EMBEDDING_CACHE ?? resolve(rootDir, 'data/models'),
  },
})

let webProc = null
function killAll() {
  try {
    if (isWin) {
      if (apiProc?.pid) spawn('taskkill', ['/pid', String(apiProc.pid), '/T', '/F'])
      if (webProc?.pid) spawn('taskkill', ['/pid', String(webProc.pid), '/T', '/F'])
    } else {
      if (apiProc?.pid) apiProc.kill('SIGTERM')
      if (webProc?.pid) webProc.kill('SIGTERM')
    }
  } catch {
    // 忽略清理异常
  }
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    killAll()
    process.exit(0)
  })
}
apiProc.on('exit', (code) => {
  if (code && code !== 0) {
    console.error(`[e2e-prod] 中枢 API 异常退出，退出码: ${code}`)
    killAll()
    process.exit(code)
  }
})

// 等 API 健康后再起 Web（与 dev-all 同一节奏）
{
  // 60s 在 CI 够用，但在本机压着别的栈时不够：API 首启要跑迁移 + 装配检索，
  // 实测 26–40s，叠加 pnpm/next 抢 CPU 会越过 60s，然后报「中枢 API 60 秒内未就绪」
  // ——这条错误完全指不到真正的原因（只是慢）。允许按环境放宽，默认值不变。
  const API_WAIT_MS = Number(process.env.NAVHUB_E2E_API_WAIT_MS || 60_000)
  const startWait = Date.now()
  let healthy = false
  while (Date.now() - startWait < API_WAIT_MS) {
    try {
      const res = await fetch(`${hubUrl}/api/health`)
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
    console.error(`[e2e-prod] 中枢 API ${Math.round(API_WAIT_MS / 1000)} 秒内未就绪，放弃启动 Web（可用 NAVHUB_E2E_API_WAIT_MS 放宽）`)
    killAll()
    process.exit(1)
  }
}

const nextBin = resolve(rootDir, 'apps/web/node_modules/next/dist/bin/next')
webProc = spawn(process.execPath, [nextBin, 'start', '-p', String(WEB_PORT), '-H', '127.0.0.1'], {
  cwd: resolve(rootDir, 'apps/web'),
  stdio: 'inherit',
  env: {
    ...process.env,
    PORT: String(WEB_PORT),
    NEXT_DIST_DIR: distDir,
    NAVHUB_STORAGE_BASE_URL: process.env.NAVHUB_STORAGE_BASE_URL ?? hubUrl,
    NAVHUB_SITE_URL: process.env.NAVHUB_SITE_URL ?? webUrl,
  },
})
webProc.on('exit', (code) => {
  if (code && code !== 0) {
    console.error(`[e2e-prod] Web 前端异常退出，退出码: ${code}`)
    killAll()
    process.exit(code)
  }
})
