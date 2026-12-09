#!/usr/bin/env node
/**
 * W301 · 首屏性能基线门禁（同机 A/B，不跨机比）。
 *
 * 为什么存在：scripts/perf/first-screen.mjs 是布局探针（孤儿组/横向溢出），
 * 但没有「HTML 体积劣化」门禁——新增页面（分类 hero / 场景包落地页在途）可能
 * 悄悄把首屏 HTML 撑大。本门禁按 W249 api-bench 教训设计：p50 有同机底噪，
 * 只做**同机 delta**判红，绝不跨机比数字。
 *
 * 口径：
 *   - 指标 = HTML 字节数（deterministic，比 LCP 稳）+ status；LCP 仅信息项不判红。
 *   - 页面清单 = /、/search?q=github、/category/reg-ai-tools、/hot（高价值页）。
 *   - 采样 = 同机同页跑 N 次（默认 3），取**最大值**与基线比；用最大值而非中位
 *     是为了覆盖冷启动抖动（实测 /search 冷 245004 / 热 86452，spread 183%）。
 *   - 阈值 = 基线 JSON 每页记录的 maxObserved × (1 + slack)，slack 来自 3 次采样
 *     定幅证据（见 deliverables/perf/first-screen-baseline-W301.md）；默认 1.0
 *     即「不允许超过冷启动上界」，足够宽不会误杀，又能抓住塞大 HTML 块的劣化。
 *   - 机器指纹 = os.hostname() + platform + arch + Node 版本；基线只对同指纹生效，
 *     换机器必须重采基线（--update），这是对「不跨机比」的硬约束。
 *
 * 用法：
 *   node scripts/perf/first-screen-gate.mjs --base http://127.0.0.1:3847
 *   node scripts/perf/first-screen-gate.mjs --base ... --update     # 重采基线（需显式）
 *   node scripts/perf/first-screen-gate.mjs --base ... --samples 3
 *
 * 退出码：0 = 所有页面当前 max <= 基线阈值；1 = 任一页面超阈；2 = 配置/服务错误。
 */
import { chromium } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import os from 'node:os'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')
const BASELINE = join(ROOT, 'scripts', 'perf', 'first-screen-baseline.json')

const PAGES = [
  { key: '/', url: '/' },
  { key: '/search', url: '/search?q=github' },
  { key: '/category/[slug]', url: '/category/reg-ai-tools' },
  { key: '/hot', url: '/hot' },
  { key: '/brief', url: '/brief' }, // W316：P2 前置——改造前形态即刻入基线
]
const DEFAULT_SLACK = 1.0 // 阈值 = 基线 maxObserved × (1+slack)；冷启动上界已含在 maxObserved

// 解析命令行参数：--base/--samples/--update；未知参数忽略
function parseArgs(argv) {
  const a = { base: process.env.NAVHUB_BASE_URL || 'http://127.0.0.1:3847', samples: 3, update: false }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base') a.base = argv[++i]
    else if (argv[i] === '--samples') a.samples = Math.max(1, Number(argv[++i]) || 3)
    else if (argv[i] === '--update') a.update = true
  }
  return a
}
// 生成机器指纹：主机名 + 平台 + 架构 + Node 版本（跨机须重采基线）
function machineFingerprint() {
  return `${os.hostname()}|${os.platform()}|${os.arch()}|node-${process.version}`
}
// 用无头浏览器访问一页并返回 HTML 字节数与状态码；非 2xx 抛错，页必关闭
async function measureOnce(browser, base, pageDef) {
  const page = await browser.newPage()
  try {
    const res = await page.goto(base + pageDef.url, { waitUntil: 'domcontentloaded', timeout: 120_000 })
    if (!res.ok()) throw new Error(`HTTP ${res.status()}`)
    const html = await res.text()
    return { htmlBytes: html.length, status: res.status() }
  } finally { await page.close() }
}
// 对全部页面各采样多次，返回每页的采样值、中位数与最大观测值
async function sampleAll(browser, base, samples) {
  const out = {}
  for (const p of PAGES) {
    const vals = []
    for (let i = 0; i < samples; i++) vals.push((await measureOnce(browser, base, p)).htmlBytes)
    out[p.key] = {
      samples: vals,
      median: [...vals].sort((a, b) => a - b)[Math.floor(vals.length / 2)],
      maxObserved: Math.max(...vals),
    }
  }
  return out
}

/**
 * 入口：采样首屏 HTML 体积并与基线比对；--update 写新基线（写盘操作）。
 * 只发本站 GET 请求；浏览器启动或采样失败返回 2。
 */
async function main() {
  const args = parseArgs(process.argv.slice(2))
  const fp = machineFingerprint()
  let browser
  try {
    browser = await chromium.launch({ headless: true })
  } catch (e) {
    console.error('[first-screen-gate] 浏览器启动失败：' + e.message)
    return 2
  }
  let observed
  try {
    observed = await sampleAll(browser, args.base, args.samples)
  } catch (e) {
    console.error('[first-screen-gate] 采样失败：' + e.message)
    await browser.close()
    return 2
  }
  await browser.close()

  if (args.update) {
    const baseline = {
      note: 'W301 首屏 HTML 体积基线（同机 A/B；跨机须重采）。阈值=maxObserved×(1+slack)。',
      machineFingerprint: fp,
      collectedAt: new Date().toISOString(),
      base: args.base,
      slack: DEFAULT_SLACK,
      pages: PAGES.map((p) => ({ key: p.key, url: p.url, ...observed[p.key] })),
    }
    writeFileSync(BASELINE, JSON.stringify(baseline, null, 2) + '\n', 'utf8')
    console.log(`[first-screen-gate] 基线已写入 ${BASELINE}（${PAGES.length} 页 / ${args.samples} 次采样）`)
    return 0
  }

  if (!existsSync(BASELINE)) {
    console.error('[first-screen-gate] 缺少基线，请先带 --update 采样')
    return 2
  }
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'))
  if (baseline.machineFingerprint !== fp) {
    console.error(`[first-screen-gate] 机器指纹不匹配（基线 ${baseline.machineFingerprint} / 当前 ${fp}）——禁止跨机比，请在本机 --update 重采`)
    return 2
  }
  const problems = []
  console.log('页面'.padEnd(18), '基线max'.padStart(10), '当前max'.padStart(10), '阈值'.padStart(10), '判定')
  for (const p of baseline.pages) {
    const cur = observed[p.key]
    if (!cur) { problems.push(`${p.key}: 当前未采样`); continue }
    const threshold = Math.ceil(p.maxObserved * (1 + (baseline.slack ?? DEFAULT_SLACK)))
    const ok = cur.maxObserved <= threshold
    console.log(p.key.padEnd(18), String(p.maxObserved).padStart(10), String(cur.maxObserved).padStart(10), String(threshold).padStart(10), ok ? 'PASS' : 'FAIL')
    if (!ok) problems.push(`${p.key}: 当前 max ${cur.maxObserved} > 阈值 ${threshold}（基线 ${p.maxObserved}）`)
  }
  if (problems.length) {
    for (const x of problems) console.error('[first-screen-gate] FAIL ' + x)
    return 1
  }
  console.log('[first-screen-gate] OK 首屏 HTML 体积未劣化（同机 A/B）')
  return 0
}

main().then((code) => { process.exitCode = code }).catch((e) => {
  console.error('[first-screen-gate] 异常：', e)
  process.exitCode = 2
})
