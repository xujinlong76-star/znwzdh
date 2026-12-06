import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { E2E_ADMIN_EMAIL, E2E_ADMIN_ID, E2E_ADMIN_PASSWORD } from './admin-credentials'

/**
 * E2E 专属数据库路径（与开发库 data/navhub.db 物理隔离）。
 *
 * 为什么需要它：插件市场等用例会通过导入/发布通道往库里写入测试插件，
 * 此前 Playwright 的 webServer 直接启动 scripts/dev-all.mjs（写死开发库），
 * 导致开发库被 e2e-* 残留污染、真实种子插件反而进不去。
 */
/**
 * 默认路径不变（CI 与 `playwright test` 都用它）。
 * 可用 `NAVHUB_E2E_DB_PATH` 覆盖——本机多会话并行时，两个 E2E 进程会同时
 * 重置同一个库：先启动的那个跑到一半，后启动的把库删了重来，表现为
 * 「API 异常退出 / 用例成片失败」，而报错完全不指向真正的冲突方。
 * `scripts/e2e-local.mjs` 用它指向独立库，与独立输出目录同理。
 */
export const E2E_DB_PATH = process.env.NAVHUB_E2E_DB_PATH
  ? resolve(process.cwd(), process.env.NAVHUB_E2E_DB_PATH)
  : resolve(process.cwd(), 'data/e2e/navhub-e2e.db')

/**
 * 每轮 E2E 都从空库开始（与 CI 行为一致：CI 的 test-e2e 作业同样不播种业务数据）。
 *
 * 注意：**删库不在这里做**。Playwright 先启动 webServer、再跑 globalSetup，
 * 等这里执行时中枢 API 已经打开了 SQLite 文件；Linux 可以 unlink 打开中的文件，
 * Windows 会 EBUSY（本地 E2E 因此一直起不来）。重置已挪到
 * `scripts/e2e-web-server.mjs`（启动 dev-all 之前，带重试）。
 *
 * 但管理员账号必须在这里补（2026-12-05）：better-auth 的 emailAndPassword 要求
 * 库里存在真实 user + account 行，而重置把库清空了；不播这一条，admin-* 会在登录页
 * 空转两次点击后抛「登录旁路两次点击后仍未离开登录页」，12 个实例 × 3 次尝试
 * ≈ 576s 全是等待成本。播种脚本必须放在 apps/api 下——严格 pnpm 布局下只有那里
 * 能解析到 better-auth（root node_modules 没有它）。
 */
export default function globalSetup() {
  mkdirSync(dirname(E2E_DB_PATH), { recursive: true })

  const seeder = resolve(process.cwd(), 'apps/api/scripts/e2e-seed-admin.mjs')
  const r = spawnSync(process.execPath, [seeder], {
    env: {
      ...process.env,
      NAVHUB_E2E_DB_PATH: E2E_DB_PATH,
      E2E_ADMIN_ID,
      E2E_ADMIN_EMAIL,
      E2E_ADMIN_PASSWORD,
    },
    encoding: 'utf8',
  })
  if (r.status !== 0) {
    throw new Error(
      `[e2e] 管理员播种失败（exit=${r.status}）：${(r.stderr || '').trim() || (r.stdout || '').trim()}`,
    )
  }
  const line = (r.stdout || '').trim().split(/\r?\n/).pop() ?? ''
  if (line) console.log(line)
}
