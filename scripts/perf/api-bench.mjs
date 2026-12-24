#!/usr/bin/env node
/**
 * API 延迟探针（2026-12-01，性能优化第二轮）。
 *
 * ## 为什么需要它
 * 本轮优化「标签云 / 搜索相关推荐」时，临时脚本换过五种写法，每次都要重新定：采样几次、
 * 要不要 warmup、算 p50 还是均值、端点路径长什么样。结论也因此差点被污染——早期一批
 * 数字是在开发机满载（并行 e2e + 多个 dev server）时采的，端点被整体抬高 3 倍以上，
 * 拿它当基线会把「机器忙」误判成「代码慢」。
 *
 * 这个脚本把口径固定下来：**先 warmup 再采样、报 min/p50/p90/p95、按 p50 倒序**。
 * min 是这台机器当前能给到的下限（判断「有没有优化空间」看它），p50 是用户常态（看它）。
 *
 * ## 口径约定（改脚本前先读）
 * - **不要和 SQL 探针混用**：`node:sqlite` 直连没有 mmap、页缓存默认 2 MB，同一查询
 *   能比服务端（better-sqlite3 + `mmap_size=256MB` + `cache_size=64MB`）慢 3–5 倍。
 *   SQL 探针只用于「同一探针内前后对比」。
 * - **必须指向隔离库**：脚本会打写接口的读路径（搜索会写 events），别指线上库。
 * - **基准实例要关限流**：`NAVHUB_RATE_LIMIT_MAX=100000`。默认上限 300 次/分钟
 *   （`apps/api/src/config.ts`），而本脚本一轮是「端点数 × (warmup+n)」次请求，
 *   17 × 25 = 425 次——不关就会被自己的探针打成 429，量到的全是错误响应。
 *   脚本会把 429 标出来并置顶告警，不会把它当慢端点混进排序。
 * - 端点集合按「页面真实依赖」挑：首页 / 类目页 / 标签页 / 站点详情 / 搜索 / 榜单。
 *   发现新页面时补 `ENDPOINTS`，别在临时脚本里另起一套。
 *
 * ## 用法
 *   node scripts/perf/api-bench.mjs                       # 默认 http://127.0.0.1:8787
 *   node scripts/perf/api-bench.mjs --base http://127.0.0.1:8799 --n 30
 *   node scripts/perf/api-bench.mjs --only tags,categories --json out.json
 *   node scripts/perf/api-bench.mjs --pause 200            # 每个端点之间歇 200ms，贴生产限流跑长扫
 */

import { writeFileSync } from 'node:fs'

// 解析命令行参数：--base/--n/--warmup/--json/--only/--pause
function parseArgs(argv) {
  const args = { base: process.env.NAVHUB_BENCH_BASE || 'http://127.0.0.1:8787', n: 20, warmup: 5, json: null, only: null, pause: 0 }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--base') args.base = argv[++i]
    else if (argv[i] === '--n') args.n = Math.max(1, Number(argv[++i]) || 20)
    else if (argv[i] === '--warmup') args.warmup = Math.max(0, Number(argv[++i]) || 0)
    else if (argv[i] === '--json') args.json = argv[++i]
    else if (argv[i] === '--only') args.only = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean)
    else if (argv[i] === '--pause') args.pause = Math.max(0, Number(argv[++i]) || 0)
  }
  return args
}

/**
 * 端点集合：按「哪个页面在用它」分组，`key` 供 `--only` 过滤。
 * 路径里的动态段在 `resolve` 里用真实数据现取，取不到就跳过该条（不报错）。
 */
const ENDPOINTS = [
  { key: 'health', label: '健康检查', path: '/api/health' },
  { key: 'categories', label: '类目树（首页/目录）', path: '/api/categories' },
  { key: 'category-counts', label: '类目计数', path: '/api/categories/counts' },
  { key: 'category-slug', label: '类目（按 slug）', path: ({ categorySlug }) => `/api/categories/by-slug/${categorySlug}` },
  { key: 'sites', label: '站点列表（首页）', path: '/api/sites?limit=24' },
  { key: 'sites-hot', label: '站点列表（热门）', path: '/api/sites?limit=24&sort=hot' },
  { key: 'sites-category', label: '站点列表（类目页）', path: ({ categorySlug }) => `/api/sites?category=${categorySlug}&limit=24` },
  { key: 'sites-tag', label: '站点列表（标签页）', path: ({ tagSlug }) => `/api/sites?tag=${encodeURIComponent(tagSlug)}&limit=24` },
  { key: 'site-detail', label: '站点详情', path: ({ siteId }) => `/api/sites/${siteId}` },
  { key: 'site-similar', label: '站点相似', path: ({ siteId }) => `/api/sites/${siteId}/similar` },
  { key: 'tags', label: '标签云（top-N）', path: '/api/tags?limit=50' },
  { key: 'tags-full', label: '标签云（全量，标签页）', path: '/api/tags?minCount=1' },
  { key: 'tag-related', label: '标签相关', path: ({ tagSlug }) => `/api/tags/${encodeURIComponent(tagSlug)}/related` },
  { key: 'search-latin', label: '搜索（拉丁词）', path: '/api/search?q=github&limit=20' },
  { key: 'search-cjk', label: '搜索（中文词）', path: '/api/search?q=%E8%A7%86%E9%A2%91&limit=20' },
  { key: 'collections', label: '合集列表', path: '/api/collections' },
  { key: 'stats', label: '站点统计', path: '/api/stats' },
]

// 取 JSON 接口：失败或非 200 返回 null
async function getJson(base, path) {
  try {
    const res = await fetch(base + path)
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

/**
 * 现取动态段的真实值。取不到不报错——对应端点会被标成 `skipped`，
 * 这样在空库 / 未播种的实例上脚本仍然能跑其余端点。
 */
async function resolveFixtures(base) {
  const out = {}
  const cats = await getJson(base, '/api/categories')
  const catList = Array.isArray(cats) ? cats : cats?.items
  if (Array.isArray(catList) && catList.length) {
    const root = catList.find((c) => !c.parentId) ?? catList[0]
    out.categorySlug = String(root.slug ?? root.id)
  }
  const tags = await getJson(base, '/api/tags?limit=5')
  if (Array.isArray(tags) && tags.length) out.tagSlug = String(tags[0].slug ?? tags[0].name ?? tags[0].id)
  const sites = await getJson(base, '/api/sites?limit=3')
  const siteList = Array.isArray(sites) ? sites : sites?.items
  if (Array.isArray(siteList) && siteList.length) out.siteId = String(siteList[0].id)
  return out
}

/**
 * 纯函数：取已升序样本的第 p 分位（最近秩法）。导出以便回归测试无需起服务。
 *
 * 用教科书定义的 rank = ceil(p*N)、下标 = rank-1，而不是 `floor(p*N)`：
 * 后者在 N=20 时 p50 会落到第 11 个样本（中位数偏大），p95 会落到第 20 个
 * 也可能越界。也不用线性插值——样本量小时插值会造出根本没采到的数，
 * 报给人看容易被当成「确实有一档 42.7ms」。
 */
export function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const rank = Math.ceil(p * sorted.length)
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]
}

// 测一个端点：先预热再采样 n 次，返回状态、体积与 min/p50/p90/p95（429 单独标限流）
async function measure(url, n, warmup) {
  let status = 0
  let bytes = 0
  for (let i = 0; i < warmup; i++) {
    const res = await fetch(url)
    status = res.status
    bytes = (await res.arrayBuffer()).byteLength
  }
  const samples = []
  for (let i = 0; i < n; i++) {
    const started = performance.now()
    const res = await fetch(url)
    const body = await res.arrayBuffer()
    samples.push(performance.now() - started)
    status = res.status
    bytes = body.byteLength
  }
  samples.sort((a, b) => a - b)
  return {
    status,
    // 429 的耗时是「被拒」的耗时，跟端点本身无关；标出来，别混进排序。
    throttled: status === 429,
    bytes,
    min: Number(samples[0].toFixed(1)),
    p50: Number(percentile(samples, 0.5).toFixed(1)),
    p90: Number(percentile(samples, 0.9).toFixed(1)),
    p95: Number(percentile(samples, 0.95).toFixed(1)),
  }
}

// 等指定毫秒
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 入口：逐个端点压测并按 p50 排序输出表格（限流的排最后），--json 可落盘。
 * 风险：只打本地/隔离 API，勿打生产。
 */
async function main() {
  const args = parseArgs(process.argv.slice(2))
  const fixtures = await resolveFixtures(args.base)
  const rows = []
  for (const ep of ENDPOINTS) {
    if (args.only && !args.only.includes(ep.key)) continue
    const path = typeof ep.path === 'function' ? ep.path(fixtures) : ep.path
    if (!path) {
      rows.push({ key: ep.key, label: ep.label, path: '(缺少动态段)', skipped: true })
      continue
    }
    if (args.pause > 0 && rows.length > 0) await sleep(args.pause)
    const r = await measure(args.base + path, args.n, args.warmup)
    rows.push({ key: ep.key, label: ep.label, path, ...r })
  }

  // 被限流的排在最后：它们的 p50 是「被拒」的耗时，按 p50 排在前面会误导。
  rows.sort((a, b) => Number(!!a.throttled) - Number(!!b.throttled) || (b.p50 ?? -1) - (a.p50 ?? -1))
  const throttled = rows.filter((r) => r.throttled)

  if (args.json) {
    writeFileSync(args.json, JSON.stringify({ base: args.base, n: args.n, warmup: args.warmup, at: new Date().toISOString(), rows }, null, 2) + '\n')
    console.log(`[api-bench] 已写 ${args.json}`)
  }

  console.log(`\n[api-bench] ${args.base}  n=${args.n} warmup=${args.warmup}\n`)
  console.log('| 端点 | 状态 | 体积 | min | p50 | p90 | p95 |')
  console.log('|---|---:|---:|---:|---:|---:|---:|')
  for (const r of rows) {
    if (r.skipped) {
      console.log(`| ${r.label} | — | — | — | — | — | — |`)
      continue
    }
    const flag = r.status !== 200 ? `${r.status}` : '200'
    console.log(`| ${r.label} \`${r.path}\` | ${flag} | ${(r.bytes / 1024).toFixed(1)} KB | ${r.min} | ${r.p50} | ${r.p90} | ${r.p95} |`)
  }
  console.log('\n提示：min 看「有没有优化空间」，p50 看用户常态；绝对数字受同机负载影响，')
  console.log('      跨机对比请只比同一台机器上的前后两次运行（--json 留档）。')
  if (throttled.length > 0) {
    // 这一轮的数据不能拿去做结论：429 是限流器在端点之前就返回的，
    // 耗时与体积都不是端点自己的。默认上限见 apps/api/src/config.ts（300 次/分钟）。
    console.log(`\n[!] ${throttled.length} 个端点被限流（429），这些行的数字无效：`)
    console.log('    ' + throttled.map((r) => r.key).join(', '))
    console.log('    基准实例请设 NAVHUB_RATE_LIMIT_MAX=100000 后重跑；')
    console.log('    对着线上实例测时改用 --pause 200 拉长间隔，或 --only 只测少数端点。')
    process.exitCode = 2
  }
}

await main()
