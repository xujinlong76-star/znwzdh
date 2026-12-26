#!/usr/bin/env node
/**
 * 零回环 CSP 微缓存 CI 守卫运行器（纯 Node 24 ESM，不监听任何 127.0.0.1 端口）。
 *
 * 将原本依赖回环 TCP 的验证拆成 CI 无条件可跑的确定性组合：
 *   1. Vitest 进程内直调守卫（apps/web/test/csp-microcache-inprocess-guard.test.ts）
 *   2. 探针脚本无网络自检（scripts/probe-home-microcache.mjs --self-test）
 *   3. CSP 双档位头契约校验（scripts/check-csp-headers.mjs）
 *   4. 可选 --browser：零回环 Playwright page.route() 真实浏览器 CSP 响应头拦截校验
 *
 * 用法：
 *   node scripts/check-csp-microcache-inprocess.mjs
 *   node scripts/check-csp-microcache-inprocess.mjs --json --out evidence.json
 *   node scripts/check-csp-microcache-inprocess.mjs --browser
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

function parseArgs(argv) {
  let json = false
  let withBrowser = false
  let out = ''
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--json') json = true
    else if (a === '--browser') withBrowser = true
    else if (a === '--out' && argv[i + 1]) out = argv[++i]
    else if (a.startsWith('--out=')) out = a.slice('--out='.length)
  }
  return { json, withBrowser, out }
}

function runStep(name, cmd, args) {
  const startedAt = Date.now()
  try {
    const stdout = execFileSync(cmd, args, {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, NO_COLOR: '1' },
    })
    return { name, command: [cmd, ...args].join(' '), exitCode: 0, durationMs: Date.now() - startedAt, stdout, stderr: '' }
  } catch (err) {
    return {
      name,
      command: [cmd, ...args].join(' '),
      exitCode: typeof err?.status === 'number' ? err.status : 1,
      durationMs: Date.now() - startedAt,
      stdout: String(err?.stdout ?? ''),
      stderr: String(err?.stderr ?? ''),
    }
  }
}

function extractMetrics(stdout) {
  const metrics = []
  for (const line of stdout.split(/\r?\n/)) {
    const idx = line.indexOf('[csp-inprocess-metrics] ')
    if (idx === -1) continue
    try {
      metrics.push(JSON.parse(line.slice(idx + '[csp-inprocess-metrics] '.length)))
    } catch {
      // 忽略不可解析的日志行，原样留存在 stdout
    }
  }
  return metrics
}

const args = parseArgs(process.argv.slice(2))
const vitestBin = resolve(ROOT, 'node_modules/vitest/vitest.mjs')
const steps = [
  runStep('vitest-inprocess-guard', process.execPath, [
    vitestBin,
    'run',
    'apps/web/test/csp-microcache-inprocess-guard.test.ts',
  ]),
  runStep('probe-self-test', process.execPath, ['scripts/probe-home-microcache.mjs', '--self-test']),
  runStep('csp-headers-contract', process.execPath, ['scripts/check-csp-headers.mjs']),
]
if (args.withBrowser) {
  steps.push(runStep('browser-route-csp-guard', process.execPath, ['scripts/check-csp-browser-route-guard.mjs']))
}

const metrics = extractMetrics(steps[0].stdout)
const ok = steps.every((s) => s.exitCode === 0)
const summary = {
  status: ok ? 'PASS' : 'FAIL',
  mode: 'in-process-zero-loopback',
  timestamp: new Date().toISOString(),
  steps: steps.map((s) => ({
    name: s.name,
    command: s.command,
    exitCode: s.exitCode,
    durationMs: s.durationMs,
  })),
  metrics,
}

if (args.out) {
  writeFileSync(resolve(ROOT, args.out), JSON.stringify({ ...summary, raw: steps }, null, 2) + '\n', 'utf8')
}

if (args.json) {
  console.log(JSON.stringify(summary, null, 2))
} else {
  for (const s of steps) {
    console.log(`${s.exitCode === 0 ? '✓' : '✗'} ${s.name} (exit=${s.exitCode}, ${s.durationMs}ms)`)
    if (s.exitCode !== 0) {
      if (s.stdout.trim()) console.error(s.stdout.trim())
      if (s.stderr.trim()) console.error(s.stderr.trim())
    }
  }
  console.log(`[check-csp-microcache-inprocess] ${summary.status} (${steps.length} steps, ${metrics.length} metric blocks)`)
}
process.exit(ok ? 0 : 1)
