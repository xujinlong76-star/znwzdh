// E2E Web 监督进程（CI 专用，由 e2e-prod-server 以 detached 方式拉起）
//
// 背景（round16/17 CI 实证）：runner 内存压力下 OOM 杀手会把
// e2e-prod-server 父进程与 next-server 一并杀掉，父进程内的看门狗
// 随之失效，后续用例 ERR_CONNECTION_REFUSED 连环假红。本监督进程
// 独立进程组、RSS 极小：只做一件事——`next start` 异常退出就等
// 端口释放后重拉（上限 50 次）。父进程存活与否不影响它；CI job
// 结束时 runner 整机回收，不留孤儿（本地不走此路径）。
import { spawn } from 'node:child_process'
import { writeSync } from 'node:fs'
import { createConnection } from 'node:net'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const WEB_PORT = Number(process.env.NAVHUB_WEB_PORT ?? 3005)
const MAX_RESTARTS = 50
let restarts = 0
let child = null
let stopping = false
let childStartedAt = 0
let healthFailures = 0

function log(msg) {
  try { writeSync(2, `[e2e-web-supervisor] ${msg}\n`) } catch { /* stderr 已关 */ }
}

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

function start() {
  childStartedAt = Date.now()
  healthFailures = 0
  child = spawn(
    process.execPath,
    [
      resolve(rootDir, 'apps/web/node_modules/next/dist/bin/next'),
      'start',
      '-p',
      String(WEB_PORT),
      '-H',
      '127.0.0.1',
    ],
    {
      cwd: resolve(rootDir, 'apps/web'),
      stdio: 'inherit',
      env: process.env,
    },
  )
  child.on('exit', (code, signal) => {
    if (stopping) return
    if (restarts >= MAX_RESTARTS) {
      log(`Web 前端异常退出（code=${code} signal=${signal}），重启已达上限 ${MAX_RESTARTS}，放弃`)
      process.exit(code ?? 1)
    }
    restarts += 1
    log(`Web 前端异常退出（code=${code} signal=${signal}），第 ${restarts} 次重启…`)
    void waitPortFree(WEB_PORT).then(() => {
      if (!stopping) start()
    })
  })
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopping = true
    try { child?.kill('SIGTERM') } catch { /* 忽略 */ }
    process.exit(0)
  })
}

// 健康探针：next-server 主进程存活但 worker 死亡/假死时 exit 事件不
// 触发，端口却不再服务（round29 分片 2/4 REFUSED 连环且无重启日志）。
// 子进程启动 60s 后每 10s 探一次端口，连续 3 次连不上就杀掉子进程
// 走 exit 重拉路径。
setInterval(() => {
  if (stopping || !child || Date.now() - childStartedAt < 60_000) return
  const socket = createConnection({ host: '127.0.0.1', port: WEB_PORT })
  socket.once('connect', () => {
    healthFailures = 0
    socket.destroy()
  })
  const onProbeFailure = () => {
    healthFailures += 1
    if (healthFailures >= 3) {
      log(`健康探针连续 ${healthFailures} 次连不上 :${WEB_PORT}，杀掉假死子进程重拉`)
      healthFailures = 0
      try { child?.kill('SIGKILL') } catch { /* 已退出 */ }
    }
  }
  socket.once('error', onProbeFailure)
  // 连接超时（backlog 满时 SYN 无回应）同样算探针失败：只 destroy 不计数
  // 会让假死在高压下永远凑不满 3 次（2026-12-09 main CI 分片 4/4 实证）。
  socket.setTimeout(2000, () => {
    socket.destroy()
    onProbeFailure()
  })
}, 10_000)

start()
