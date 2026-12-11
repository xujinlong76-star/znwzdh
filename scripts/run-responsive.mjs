#!/usr/bin/env zx
/**
 * 响应式验收的分层运行包装（2026-11-22；2026-12-10 由 zx 迁移：spawn → $）。
 *
 * 为什么要包装而不是 `cross-env RESPONSIVE_TIER=pr playwright test`：
 * 仓库没装 cross-env，而 `VAR=x cmd` 语法在 Windows 的 cmd/PowerShell 里
 * 不生效——本地开发机跑 pnpm 脚本会静默变成"没设置变量 → 跑全量"，
 * 既不报错也不达预期，是最难查的那种坑。
 *
 * 用法：
 *   node scripts/run-responsive.mjs pr        # PR 门禁：390 + 1366
 *   node scripts/run-responsive.mjs nightly   # 夜间全量：6 档
 *   node scripts/run-responsive.mjs           # 不传 = 全量
 * 额外参数原样透传给 playwright：
 *   node scripts/run-responsive.mjs pr -g hot
 *
 * ## zx 迁移说明
 *
 * - `spawn('npx', args, { shell: win32 })` 改为 `$`（本身走 shell，
 *   `npx.cmd` 分支不再需要）；环境变量整份显式传入，与原来
 *   `{ ...process.env, RESPONSIVE_TIER }` 同值。
 * - 退出码与原来一致：子进程退出码透传，信号终止时 exitCode 为 null → 1。
 */
import { $ } from 'zx'

const VALID = new Set(['pr', 'nightly'])
const first = process.argv[2]
const tier = VALID.has(first) ? first : ''
const rest = tier ? process.argv.slice(3) : process.argv.slice(2)

const env = { ...process.env }
if (tier) env.RESPONSIVE_TIER = tier

console.log(
  '[responsive] tier=' + (tier || 'all') +
  ' | 目标视口=' + (tier === 'pr' ? '390x844 + 1366x768' : '6 档全量'),
)

const r = await $({ stdio: 'inherit', env })`npx playwright test e2e/responsive-matrix.spec.ts ${rest}`.nothrow()
process.exit(r.exitCode ?? 1)
