#!/usr/bin/env node
/**
 * 本地跑 E2E 的入口：自动挑一对空闲端口，再交给 Playwright。
 *
 * 为什么需要它：`playwright.config.ts` 默认用 3000/8787，而这两台开发机上的
 * 常驻 `dev:all` 正好占着它们；配置要求 `reuseExistingServer: false`（否则用例
 * 会写回开发库），于是本地跑 E2E 的第一步永远是
 *
 *     Error: http://localhost:3000 is already used ...
 *
 * 手动换端口（`NAVHUB_WEB_PORT=3100`）也不行——3100 常常也被第二套 dev 栈占着。
 * 每次试错都要等 Playwright 启动一遍才能看到结果，成本很高。
 *
 * 本脚本做三件事：
 *   1. 从 3200 / 8900 起扫一对**都空闲**的端口（Web 与 API 必须同时可用）；
 *   2. 打印选中的端口，便于排查；
 *   3. 以该端口启动 Playwright，参数原样转发（`node scripts/e2e-local.mjs -g 关键词`）。
 *
 * 刻意**不做**的：不自动杀进程。占用端口的可能是同事正在跑的开发栈，
 * 按端口猜测并 kill 的代价太高；检测到长期占用时只报出端口，由人决定。
 */
import { createConnection } from 'node:net'
import { spawn } from 'node:child_process'

/**
 * 端口是否空闲（连接检测：连得上说明有人监听=被占，连不上/拒绝=空闲）。
 *
 * 为什么不用 bind 检测：Windows 上 SO_REUSEADDR 让 bind 对已监听端口也报
 * 成功，旧实现会把别的开发栈占着的 3200/8900 误判为空闲，Playwright 起栈
 * 随即报端口冲突。连接检测直接问「有人在听吗」，不受此影响；超时 1 秒
 * 兜底，避免半开连接挂住扫描。
 */
function isFree(port) {
  return new Promise((resolve) => {
    let done = false
    const finish = (free) => {
      if (done) return
      done = true
      socket.destroy()
      resolve(free)
    }
    const socket = createConnection({ host: '127.0.0.1', port })
    socket.unref()
    socket.once('connect', () => finish(false))
    socket.once('error', () => finish(true))
    socket.setTimeout(1000, () => finish(true))
  })
}

/**
 * 找一对空闲端口。
 *
 * Web 与 API 的起始点刻意错开：两者都要连不上才算这一对可用，
 * 避免「Web 端口空着但 API 端口被占」导致 Playwright 起来后才失败。
 * 扫描上限 200 个，够避开常见的开发栈与代理端口。
 */
async function findPortPair(webStart = 3200, apiStart = 8900, span = 200) {
  for (let i = 0; i < span; i++) {
    const web = webStart + i
    const api = apiStart + i
    if ((await isFree(web)) && (await isFree(api))) return { web, api }
  }
  return null
}

const pair = await findPortPair()
if (!pair) {
  console.error('[e2e-local] 找不到可用的端口对（已扫 3200-3399 / 8900-9099）')
  process.exit(1)
}

console.log(`[e2e-local] 使用端口：Web ${pair.web} / API ${pair.api}`)
console.log(`[e2e-local] PLAYWRIGHT_BASE_URL=http://127.0.0.1:${pair.web}`)
console.log('[e2e-local] 若上一个 E2E 被强杀，data/e2e/navhub-e2e.db 可能仍被占用；')
console.log('[e2e-local] 那时 e2e-web-server 会重试 20 次后报错，请按提示清理残留进程。')

const args = process.argv.slice(2)
const playwrightArgs = args.length > 0 ? ['test', ...args] : ['test']

const child = spawn(process.execPath, ['node_modules/@playwright/test/cli.js', ...playwrightArgs], {
  cwd: process.cwd(),
  stdio: 'inherit',
  env: {
    ...process.env,
    NAVHUB_WEB_PORT: String(pair.web),
    NAVHUB_API_PORT: String(pair.api),
    PLAYWRIGHT_TEST_BASE_URL: '',
    // DIY 等 spec 用自己的 BASE_URL 常量读 PLAYWRIGHT_BASE_URL（不读配置的 baseURL），
    // 不设它就会连默认的 :3000——即使 Web 实际起在别的端口。两处口径一致，
    // 都指向本次启动的 Web 进程；同时覆盖掉外部传入的旧值，避免对着别人的服务器跑用例。
    PLAYWRIGHT_BASE_URL: `http://127.0.0.1:${pair.web}`,
    PLAYWRIGHT_TEST_BASE_URL: `http://127.0.0.1:${pair.web}`,
    // 120 秒；CI 上不会走到这里（它直接用 `playwright test`）。可用同名环境变量覆盖。
    NAVHUB_E2E_SERVER_TIMEOUT: process.env.NAVHUB_E2E_SERVER_TIMEOUT || '300000',
    // 独立输出目录：Next 16 按输出目录加单实例锁，与别的会话共用 .next-e2e 时
    // 会报「Another next dev server is already running」（而不是端口冲突，很难猜）。
    // 固定后缀让本机多次运行能复用编译缓存。
    NAVHUB_E2E_DIST_DIR: process.env.NAVHUB_E2E_DIST_DIR || '.next-e2e-local',
    // 独立库文件：与输出目录同理。默认库是所有 E2E 进程共用的，两个会话同时跑时
    // 后启动的那个会删掉先启动那个正在用的库（表现为「API 异常退出、用例成片红」，
    // 报错看不到真正的冲突方）。端口和输出目录都隔离了，库不隔离等于白做。
    NAVHUB_E2E_DB_PATH: process.env.NAVHUB_E2E_DB_PATH || 'data/e2e/navhub-e2e-local.db',
  },
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal))
}

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 1)
})
