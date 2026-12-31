#!/usr/bin/env node
/**
 * 站内链接图采集器（零依赖，Node >= 20）
 *
 * 用于链接架构（IA）的验收指标采集，对应
 * docs/seo/link-architecture-navhub.md 的 §8「8 周可量化目标」：
 *   - 孤岛页面数（SSR 入链 = 0）
 *   - 内容型页面平均入链
 *   - 最大点击深度（首页出发）
 *   - ≤3 点击可达页面占比
 *   - 每页出链数
 *   - 软 404 探针（随机 slug 必须 404，不是 200）
 *
 * 用法：
 *   node scripts/link-graph.mjs                        # 默认 localhost:3000，上限 400 个 URL
 *   node scripts/link-graph.mjs --max-urls=2500 --max-depth=6
 *   node scripts/link-graph.mjs --check                # CI 模式：违反阈值时退出码 1
 *   node scripts/link-graph.mjs --no-probe             # 跳过软 404 探针
 *
 * 只跟同源 HTML 里的 <a href>，不执行 JS —— 这与爬虫首轮抓取一致，
 * 因此「入链」口径是 SSR 口径，不含客户端水合后新增的链接。
 */

import { existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

// ---------- 参数 ----------
const argv = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = /^--([^=]+)(?:=?(.*))?$/.exec(a)
    return m ? [m[1], m[2] === '' ? true : m[2] ?? true] : [a, true]
  }),
)
const BASE = String(argv.base ?? 'http://localhost:3000').replace(/\/$/, '')
/**
 * 数值参数严格解析（fail-closed）：裸 flag 解析为 true、空值亦然，
 * Number(true)=1 会静默顶替；负数下限恒 PASS（假绿）、NaN 使比较恒 false
 * （报错误导为族丢失）、--max-urls=abc 使截断判定恒 false（无界抓取）、
 * --concurrency=0/abc 使分批步进为 0/NaN（死循环）。非法值一律在
 * 任何抓取前 fatal 退出并点名参数，不把参数错误伪装成站点问题。
 */
function intArg(name, fallback, min) {
  const raw = argv[name]
  if (raw === undefined) return fallback
  if (typeof raw !== 'string' || !/^\d+$/.test(raw) || Number(raw) < min) {
    console.error(
      `[fatal] --${name}=${String(raw)} 不是 >= ${min} 的整数：` +
        '数值参数写错时拒绝继续，避免假绿/无界抓取/死循环',
    )
    process.exit(1)
  }
  return Number(raw)
}
const MAX_URLS = intArg('max-urls', 400, 1)
const MAX_DEPTH = intArg('max-depth', 6, 0)
const CONCURRENCY = intArg('concurrency', 8, 1)
const OUT = resolve(String(argv.out ?? 'data/link-graph.json'))
const CHECK = Boolean(argv.check)
/** --assert-pagination：校验 /sites 分页的 robots 语义（seo-optimizer 的三条断言 + 首屏出链数） */
const ASSERT_PAGINATION = Boolean(argv['assert-pagination'])
const PROBE = !argv['no-probe']
const TIMEOUT_MS = intArg('timeout', 30000, 1)
/**
 * --from-db：从 navhub.db 反推「应有页面清单」。
 *
 * 必需。只看 BFS 会说"孤岛 0 个"——因为孤岛压根没被发现（入链为 0 的页面
 * 永远不会被 BFS 走到）。只有拿库存清单减去「入链 > 0 的页面」，才能算出
 * 报告 §1 里那个 2164 的真实值。
 */
const FROM_DB = (() => {
  const v = argv['from-db']
  if (v === undefined) return 'data/navhub.db'
  const str = String(v)
  return ['none', 'off', 'false', 'true'].includes(str) ? null : str
})()
/**
 * --from-sitemap：用站点自己公布的 sitemap 当「应有页面」分母。
 *
 * 为什么必须补这个来源：--from-db=none 时分母只剩 BFS 发现的 URL，
 * 而 BFS 只可能发现「有入链」的页面 —— 可达率恒为 100%、孤岛恒为 0，
 * 这两个指标就成了同义反复。sitemap 是发布方对搜索引擎的承诺清单，
 * 与抓取图独立，才能测出「清单里有、图里走不到」的页面。
 */
const FROM_SITEMAP = Boolean(argv['from-sitemap'])
// 默认 2 而不是 1：710 个 1 站标签按设计渲染成 <span>（不接内链）+ 页面
// noindex（TAG_LINK_MIN=2，见 components/tag-cloud.tsx）。universe 若仍按
// minCount=1 统计，它们会被算成孤岛，--check 必红。需要旧口径时显式传
// --tag-min=1。
const TAG_MIN = intArg('tag-min', 2, 0)

/** robots.ts 里显式 disallow 的路径，不参与链接图（爬虫也拿不到） */
// 2026-12-11 双设置面合并：/preferences 已重定向到 /me/settings，私密设置页改按新路径排除。
const DISALLOWED = [/^\/admin(\/|$)/, /^\/api\//, /^\/me\/settings(\/|$)/, /^\/favorites(\/|$)/, /^\/s(\/|$)/]
/** 静态资源与非页面路径 */
const SKIP_EXT = /\.(png|jpe?g|webp|svg|ico|css|js|mjs|json|xml|txt|woff2?|ttf|map)$/i

/** URL 类型分类（用于分类型统计，与报告 §1 的表格口径一致） */
const RESERVED_MARKETPLACE = /^\/marketplace\/(author|import|installed|mine|publish)(\/|$)/
const TYPES = [
  ['site', /^\/site\/[^/]+$/],
  ['tag', /^\/tags\/[^/]+$/],
  ['tagsHub', /^\/tags$/],
  ['category', /^\/category(\/[^/]+)?$/],
  ['collection', /^\/collections\/[^/]+$/],
  ['collectionsHub', /^\/collections$/],
  ['marketplaceSub', RESERVED_MARKETPLACE],
  ['plugin', /^\/marketplace\/[^/]+$/],
  ['marketplaceHub', /^\/marketplace$/],
  ['sites', /^\/sites$/],
  ['home', /^\/$/],
]

// 按路径判定页面类型（匹配不到返回 other）
function typeOf(pathname) {
  for (const [name, re] of TYPES) if (re.test(pathname)) return name
  return 'other'
}

/**
 * sitemap 族下限（与 check-isr-routes.mjs 的 --sitemap-min-* 同名同义）。
 *
 * --from-sitemap 只保证分母非空，不保证清单完整：sitemap 若只剩首页，
 * 分母非空但图里每个 URL 都有入链，可达率照样 100% —— 这是「空分母」
 * 之外的第二种同义反复。族下限把「某一族整族丢失」变成显式红灯。
 * 只在显式传值时判：生产库与 CI 小库量级差两个数量级，写死下限会造假红灯。
 * 一经传入即断言（与 check-isr-routes.mjs 的 --sitemap-min-* 同义），不依赖 --check：
 * 只想要族下限时不必连带接受可达率/入链等全站阈值。
 */
const SITEMAP_FAMILIES = [
  ['site', 'sitemap-min-site'],
  ['category', 'sitemap-min-category'],
  ['tag', 'sitemap-min-tag'],
  ['collection', 'sitemap-min-collection'],
  ['plugin', 'sitemap-min-plugin'],
  ['sites', 'sitemap-min-directory'],
]
/** 显式传入的族下限：{ type: number }；空对象表示不判 */
const SITEMAP_MINS = Object.fromEntries(
  SITEMAP_FAMILIES.filter(([, flag]) => argv[flag] !== undefined).map(([type, flag]) => [
    type,
    intArg(flag, 0, 0),
  ]),
)
if (Object.keys(SITEMAP_MINS).length > 0 && !FROM_SITEMAP) {
  console.error(
    '[fatal] --sitemap-min-* 必须与 --from-sitemap 一起使用：没有 sitemap 清单就没有断言对象，' +
      '「传了下限却什么都没判」的绿是假的',
  )
  process.exit(1)
}

// ---------- URL 归一 ----------
/** 把 href 归一成稳定的 key：同源、去 hash、去追踪参数、去尾斜杠、保留 page */
function normalize(href, baseUrl) {
  let u
  try {
    u = new URL(href, baseUrl)
  } catch {
    return null
  }
  if (u.origin !== new URL(BASE).origin) return null
  if (SKIP_EXT.test(u.pathname)) return null
  if (u.pathname.startsWith('/_next/')) return null
  if (DISALLOWED.some((re) => re.test(u.pathname))) return null

  // 只保留 page 参数；其余（utm/ref/sort…）一律丢弃，避免同页多 URL 稀释统计
  const kept = new URLSearchParams()
  const page = u.searchParams.get('page')
  if (page != null) kept.set('page', page)

  let pathname = u.pathname
  if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.replace(/\/+$/, '')
  const qs = kept.toString()
  return qs ? `${pathname}?${qs}` : pathname
}

// 拆链接 key 为路径与 page 查询参数
function splitPath(key) {
  const [pathname, search] = key.split('?')
  return { pathname, page: search ? new URLSearchParams(search).get('page') : null }
}

// ---------- 抓取 ----------
const stats = { fetched: 0, failed: 0, bytes: 0, nonHtml: 0 }

// 抓一页 HTML（超时中断、只收 text/html，非 200 或失败返回 null）
async function fetchHtml(key) {
  const url = BASE + key
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      redirect: 'manual',
      headers: { 'user-agent': 'navhub-link-graph/1.0 (+internal IA audit)', accept: 'text/html' },
    })
    if (res.status !== 200) return { status: res.status, html: null }
    const ct = res.headers.get('content-type') ?? ''
    if (!ct.includes('text/html')) {
      stats.nonHtml += 1
      return { status: res.status, html: null }
    }
    const html = await res.text()
    stats.fetched += 1
    stats.bytes += Buffer.byteLength(html)
    return { status: res.status, html }
  } catch {
    stats.failed += 1
    return { status: 0, html: null }
  } finally {
    clearTimeout(timer)
  }
}

const HREF_RE = /href\s*=\s*"([^"]*)"/g

// 从 HTML 里提取站内链接（去重、排除自身）
function extractLinks(html, pageKey) {
  const out = new Set()
  let m
  HREF_RE.lastIndex = 0
  while ((m = HREF_RE.exec(html))) {
    const key = normalize(m[1].replace(/&amp;/g, '&'), BASE + pageKey)
    if (key && key !== pageKey) out.add(key)
  }
  return [...out]
}

// ---------- 应有页面清单（从库 / sitemap 反推） ----------

/**
 * 拉取并解析 sitemap（支持 sitemap index 一层展开）。
 *
 * <loc> 必须与 BASE 同源：normalize 会丢弃异源地址，而空分母会让
 * 可达率检查变成同义反复，所以「解析出 0 条」必须显式失败而不是静默通过。
 */
async function loadSitemapUniverse() {
  const root = `${BASE}/sitemap.xml`
  // 抓 sitemap XML：失败抛错
  const fetchXml = async (url) => {
    const res = await fetch(url, {
      headers: {
        'user-agent': 'navhub-link-graph/1.0 (+internal IA audit)',
        accept: 'application/xml,text/xml',
      },
    })
    if (!res.ok) throw new Error(`--from-sitemap 取数失败：${url} 返回 HTTP ${res.status}`)
    return res.text()
  }
  // 取 sitemap XML 里全部 <loc> 地址（&amp; 还原）
  const locsIn = (xml) =>
    [...xml.matchAll(/<loc>([\s\S]*?)<\/loc>/g)].map((m) => m[1].trim().replace(/&amp;/g, '&'))

  const rootXml = await fetchXml(root)
  const out = new Set()
  // 把 sitemap 地址归一化后收入集合
  const add = (loc) => {
    const key = normalize(loc, BASE)
    if (key) out.add(key)
  }
  if (/<sitemapindex\b/i.test(rootXml)) {
    for (const child of locsIn(rootXml)) {
      for (const loc of locsIn(await fetchXml(child))) add(loc)
    }
  } else {
    for (const loc of locsIn(rootXml)) add(loc)
  }
  if (out.size === 0) {
    throw new Error(
      `--from-sitemap 解析出 0 条 URL（${root} 响应 ${rootXml.length} 字节）。` +
        '检查 BASE 是否为对外 origin：sitemap 的 <loc> 与 BASE 不同源时会被归一丢弃，' +
        '而空分母会让可达率检查变成同义反复。',
    )
  }
  return out
}

/** 从 SQLite 库存反推：数据库里有、但可能没有任何入链的页面。 */
async function addDbUniverse(add) {
  let DatabaseSync
  try {
    ;({ DatabaseSync } = await import('node:sqlite'))
  } catch {
    console.warn('[warn] node:sqlite 不可用（需 Node >= 22），跳过 --from-db，孤岛统计将只覆盖已被发现的 URL')
    return
  }
  // 只读审计不得以读写方式打开 DB：DatabaseSync 默认读写，路径不存在时会
  // 先建一个 0 字节空文件再在查询时抛「no such table」，把 DB 缺席/路径漂移
  // 伪装成表结构问题，空文件还会残留误导后续工具；DB 存在时持写句柄也有
  // WAL checkpoint 等副作用。缺席 fail-closed（静默跳过会缩小 universe
  // 分母、孤岛指标虚低），存在则只读打开。
  const dbPath = resolve(FROM_DB)
  if (!existsSync(dbPath)) {
    console.error(
      `[fatal] --from-db 指定的数据库不存在：${dbPath}。` +
        '只想用 sitemap/BFS 分母请显式加 --from-db=none；拒绝建空库继续，避免分母被静默缩小。',
    )
    process.exit(1)
  }
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
  add('/')
  for (const t of ['/tags', '/collections', '/marketplace', '/hot', '/graph', '/custom', '/import', '/videos', '/submit']) add(t)

  for (const r of db.prepare("select id from sites where status = 'active' and deleted_at is null").all()) add(`/site/${r.id}`)
  for (const r of db.prepare('select slug from collections where enabled = 1').all()) add(`/collections/${r.slug}`)
  for (const r of db.prepare("select slug from plugins where status = 'published'").all()) add(`/marketplace/${r.slug}`)
  // 标签计数只算存活站点（与 store 的 listTagsWithCounts 同口径，2026-10-21）：
  // 裸 count(site_tags) 会把软删除站点的关联算进来，universe 虚高 → 大量
  // 「孤岛」实为已删站点的标签页，--check 指标失真。
  for (const r of db
    .prepare(
      `select t.slug from tags t
        left join site_tags st on st.tag_id = t.id
        left join sites s on s.id = st.site_id and s.deleted_at is null and s.enabled = 1
       group by t.id
      having count(s.id) >= ?`,
    )
    .all(TAG_MIN)) {
    add(`/tags/${encodeURIComponent(r.slug)}`)
  }
  } finally {
    db.close()
  }
}

// 加载页面全集：数据库 + sitemap 两路来源
async function loadUniverse() {
  const out = new Map()
  // 把一个页面 key 收入全集
  const add = (k) => out.set(k, true)
  if (FROM_DB) await addDbUniverse(add)
  /** 只来自 sitemap 的 key：族下限必须按「发布方承诺的清单」算，不能混入库里补的 */
  let sitemapKeys = null
  if (FROM_SITEMAP) {
    sitemapKeys = await loadSitemapUniverse()
    for (const key of sitemapKeys) add(key)
  }
  return { universe: out, sitemapKeys }
}

/** 按 typeOf 统计 sitemap 族条目数，并对照显式下限产出断言结果 */
function auditSitemapFamilies(sitemapKeys) {
  const counts = Object.fromEntries(SITEMAP_FAMILIES.map(([type]) => [type, 0]))
  for (const key of sitemapKeys) {
    const type = typeOf(splitPath(key).pathname)
    if (type in counts) counts[type] += 1
  }
  const rows = SITEMAP_FAMILIES.map(([type, flag]) => {
    const min = SITEMAP_MINS[type]
    return {
      type,
      flag,
      count: counts[type],
      min: min ?? null,
      ok: min === undefined || counts[type] >= min,
    }
  })
  const failures = rows
    .filter((r) => !r.ok)
    .map(
      (r) =>
        `sitemap 的 ${r.type} 族只有 ${r.count} 条 < ${r.flag}=${r.min}：` +
        '该族整族丢失时 BFS 分母随之为空，可达率会虚假 100%',
    )
  return { rows, failures }
}

/** <meta name="robots" content="...">，兼容属性顺序颠倒与单双引号 */
function extractRobots(html) {
  const re = /<meta\b[^>]*>/gi
  let m
  while ((m = re.exec(html))) {
    const tag = m[0]
    const name = /\bname\s*=\s*["']([^"']*)["']/i.exec(tag)
    if (!name || !/^robots$/i.test(name[1].trim())) continue
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)
    return (content ? content[1] : '').toLowerCase()
  }
  return ''
}

// ---------- BFS ----------
async function crawl() {
  const edges = new Map() // from -> [to]
  const depth = new Map([['/', 0]])
  const title = new Map()
  const robots = new Map()
  const status = new Map()
  const queue = ['/']
  const seen = new Set(queue)

  let frontier = ['/']
  let d = 0
  // 被 --max-urls 截断时，未入队的 URL 仍会由 edges 计入入链，但永远不会被抓取；
  // 若静默通过，门禁会拿一份「没走完的图」当全网结论。这里显式记账。
  let truncated = false
  while (frontier.length && d < MAX_DEPTH) {
    const next = []
    for (let i = 0; i < frontier.length; i += CONCURRENCY) {
      const batch = frontier.slice(i, i + CONCURRENCY)
      const results = await Promise.all(
        batch.map(async (key) => {
          const { status: st, html } = await fetchHtml(key)
          return { key, st, html }
        }),
      )
      for (const { key, st, html } of results) {
        status.set(key, st)
        const links = html ? extractLinks(html, key) : []
        edges.set(key, links)
        const t = html ? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) : null
        if (t) title.set(key, t[1].trim().slice(0, 120))
        if (html) robots.set(key, extractRobots(html))
        for (const to of links) {
          if (seen.has(to)) continue
          if (seen.size >= MAX_URLS) {
            truncated = true
            continue
          }
          seen.add(to)
          depth.set(to, d + 1)
          next.push(to)
        }
      }
    }
    frontier = next
    d += 1
  }
  // 待抓取队列没排空且名额已用尽，说明是被上限截断而不是深度耗尽
  if (frontier.length && seen.size >= MAX_URLS) truncated = true
  // 已发现但未抓取的（超过 max-urls）也要计入"入链"，否则孤岛会被高估
  for (const to of edges.values()) for (const t of to) if (!depth.has(t)) depth.set(t, MAX_DEPTH + 1)
  return { edges, depth, title, status, robots, truncated }
}

// ---------- 指标 ----------
function computeMetrics({ edges, depth, title, status, truncated }, universe) {
  const indegree = new Map()
  const outdegree = new Map()
  for (const [from, tos] of edges) {
    outdegree.set(from, tos.length)
    for (const to of tos) indegree.set(to, (indegree.get(to) ?? 0) + 1)
  }

  // 全量 = 库存清单 ∪ BFS 发现的（BFS 可能发现清单外的 URL，例如 /marketplace/import）
  const all = new Set([...universe.keys(), ...depth.keys()])
  // 库存里有但 BFS 没走到的，深度记为「不可达」
  const UNREACHABLE = MAX_DEPTH + 1
  // 取某页的深度（未达返回 UNREACHABLE）
  const dep = (k) => depth.get(k) ?? UNREACHABLE

  const crawled = new Set(edges.keys())
  // 取某页的类型（按路径）
  const ymd = (k) => typeOf(splitPath(k).pathname)

  const orphans = [...all].filter((k) => k !== '/' && (indegree.get(k) ?? 0) === 0)

  const byType = {}
  for (const k of all) {
    const t = ymd(k)
    byType[t] ??= { urls: 0, crawled: 0, indegreeSum: 0, orphans: 0, depthSum: 0, reachable: 0 }
    const b = byType[t]
    b.urls += 1
    if (crawled.has(k)) b.crawled += 1
    b.indegreeSum += indegree.get(k) ?? 0
    b.depthSum += dep(k) <= MAX_DEPTH ? dep(k) : MAX_DEPTH
    if ((indegree.get(k) ?? 0) === 0 && k !== '/') b.orphans += 1
    if (dep(k) <= MAX_DEPTH) b.reachable += 1
  }
  for (const b of Object.values(byType)) {
    b.avgIndegree = +(b.indegreeSum / b.urls).toFixed(2)
    b.avgDepth = +(b.depthSum / b.urls).toFixed(2)
    b.reachablePct = +((b.reachable / b.urls) * 100).toFixed(1)
  }

  const contentTypes = new Set(['site', 'tag', 'category', 'collection', 'plugin', 'sites'])
  const contentUrls = [...all].filter((k) => contentTypes.has(ymd(k)))
  const contentIndegree = contentUrls.reduce((s, k) => s + (indegree.get(k) ?? 0), 0)

  const reachable = [...all].filter((k) => dep(k) <= MAX_DEPTH)
  const maxDepthReached = Math.max(0, ...[...all].map((k) => (dep(k) <= MAX_DEPTH ? dep(k) : -1)))

  return {
    indegree,
    outdegree,
    orphans,
    byType,
    totals: {
      urls: all.size,
      universeSize: universe.size,
      crawled: crawled.size,
      maxDepthReached,
      reachableUrls: reachable.length,
      reachablePct: +((reachable.length / all.size) * 100).toFixed(1),
      orphanCount: orphans.length,
      orphanPct: +((orphans.length / all.size) * 100).toFixed(1),
      contentUrls: contentUrls.length,
      contentAvgIndegree: +(contentIndegree / Math.max(1, contentUrls.length)).toFixed(3),
      maxOutlinks: Math.max(0, ...outdegree.values()),
      maxOutlinksAt: [...outdegree.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
      crawlTruncated: truncated,
      totalBytes: stats.bytes,
      fetchFailed: stats.failed,
    },
  }
}

// ---------- 软 404 探针 ----------
async function probeSoft404() {
  const patterns = ['/site/{rand}', '/tags/{rand}', '/collections/{rand}', '/category/{rand}']
  // 生成随机探测 slug（zz-probe- 前缀）
  const rand = () => `zz-probe-${Math.random().toString(36).slice(2, 10)}`
  const hits = []
  for (const p of patterns) {
    for (let i = 0; i < 3; i += 1) {
      const path = p.replace('{rand}', rand())
      try {
        const res = await fetch(BASE + path, { redirect: 'manual' })
        hits.push({ path, status: res.status, soft404: res.status === 200 })
      } catch {
        hits.push({ path, status: 0, soft404: false })
      }
    }
  }
  return { probed: hits.length, soft404Count: hits.filter((h) => h.soft404).length, samples: hits }
}

// ---------- 输出 ----------
function printReport(m, probe) {
  // 把值转字符串并右补空格到指定宽度
  const pad = (s, n) => String(s).padEnd(n)
  // 把值转字符串并左补空格到指定宽度
  const num = (s, n) => String(s).padStart(n)
  console.log('\n=== 链接图总览 ===')
  const t = m.totals
  console.log(`库存页面          ${num(t.universeSize, 6)}   （--from-db / --from-sitemap 反推，含未发现的孤岛）`)
  console.log(`图中 URL          ${num(t.urls, 6)}   （已抓取 ${t.crawled}）`)
  console.log(`孤岛（入链=0）    ${num(t.orphanCount, 6)}   ${t.orphanPct}%`)
  console.log(`内容型页面        ${num(t.contentUrls, 6)}   平均入链 ${t.contentAvgIndegree}`)
  console.log(`最大点击深度      ${num(t.maxDepthReached, 6)}   ≤${MAX_DEPTH} 跳可达 ${t.reachablePct}%`)
  console.log(`单页最大出链      ${num(t.maxOutlinks, 6)}   ${t.maxOutlinksAt ?? '-'}`)
  console.log(`抓取失败          ${num(t.fetchFailed, 6)}   累计 HTML ${(t.totalBytes / 1048576).toFixed(1)} MB`)

  console.log('\n=== 分类型 ===')
  console.log(
    pad('类型', 14) + num('URL', 7) + num('孤岛', 7) + num('均入链', 9) + num('均深度', 9) + num('可达%', 8),
  )
  const order = TYPES.map((x) => x[0]).concat('other')
  for (const k of order) {
    const b = m.byType[k]
    if (!b) continue
    console.log(
      pad(k, 14) + num(b.urls, 7) + num(b.orphans, 7) + num(b.avgIndegree, 9) + num(b.avgDepth, 9) + num(b.reachablePct, 8),
    )
  }

  if (probe) {
    console.log('\n=== 软 404 探针 ===')
    console.log(`探测 ${probe.probed} 个随机 slug，返回 200 的 ${probe.soft404Count} 个`)
    for (const h of probe.samples.filter((x) => x.soft404)) console.log(`  ${h.status}  ${h.path}`)
  }
}

/**
 * `/sites` 分页的 robots 语义断言（seo-optimizer 规格）。
 *
 * 为什么必须进 CI：这里的错误都是「不报错、只是白做」的形态——
 *   · 为了 noindex 顺手写 follow:false → 1013 条内链的权重传递当场断掉；
 *   · 页 1 被判 noindex → 整个目录页白建；
 *   · `/sites/p/1` 返 200 → 与 `/sites` 同页两个 URL 并存。
 * 路由未建时（当前 /sites 是 404）不判失败，只标注 skipped。
 */
async function assertPagination(graph) {
  const results = []
  const robots = graph.robots ?? new Map()
  const outlinks = graph.edges ?? new Map()
  // 取某页出链里的 /site/ 站点链接
  const siteLinksOf = (key) => (outlinks.get(key) ?? []).filter((u) => u.startsWith('/site/'))
  // 判断某页是否已被抓取
  const crawled = (key) => outlinks.has(key)

  // 前置：路由是否存在
  const head = async (key) => {
    try {
      const res = await fetch(BASE + key, { redirect: 'manual' })
      return res.status
    } catch {
      return 0
    }
  }
  const rootStatus = await head('/sites')
  // 只关心「状态 + Location」：分页归一全靠 30x，正文不解析
  const probeRedirect = async (key) => {
    try {
      const res = await fetch(BASE + key, { redirect: 'manual' })
      return { status: res.status, location: res.headers.get('location') ?? '' }
    } catch {
      return { status: 0, location: '' }
    }
  }
  const built = rootStatus === 200

  if (!built) {
    return {
      applicable: false,
      note: `/sites 未上线（GET /sites = ${rootStatus}），4 条断言全部 skipped`,
      failures: [],
    }
  }

  // 断言 1：分页页有 /site/ 出链但 robots 含 nofollow
  // 独立探测 page=2，不依赖 BFS 是否走到——断言不能依赖抓取覆盖
  const probePagination = async (key) => {
    try {
      const res = await fetch(BASE + key, { redirect: 'manual' })
      if (res.status !== 200) return { key, status: res.status, robots: '', siteLinks: 0 }
      const html = await res.text()
      return {
        key,
        status: res.status,
        robots: extractRobots(html),
        siteLinks: extractLinks(html, key).filter((u) => u.startsWith('/site/')).length,
      }
    } catch {
      return { key, status: 0, robots: '', siteLinks: 0 }
    }
  }
  for (const key of ['/sites/p/2', '/sites/p/3']) {
    const p = await probePagination(key)
    if (p.status !== 200) continue
    if (p.siteLinks > 0 && p.robots.includes('nofollow')) {
      results.push({
        ok: false,
        rule: 'pagination-follow',
        detail: `${key} 有 ${p.siteLinks} 条 /site/ 出链，但 robots="${p.robots}" 含 nofollow —— 权重传递会断`,
        fix: '改为 {index:false, follow:true}',
      })
    } else {
      results.push({
        ok: true,
        rule: 'pagination-follow',
        detail: `${key} robots="${p.robots}"，${p.siteLinks} 条 /site/ 出链`,
      })
    }
  }
  if (!robots.has('/sites/p/2')) {
    // 记录一下：BFS 没走到分页页，说明分页链接不可爬（本身也是个提示，不判失败）
    results.push({ ok: true, rule: 'pagination-discoverable', detail: 'BFS 未从页 1 发现 /sites/p/2（分页链接可能不在 SSR 里）' })
  }

  // 断言 2：页 1 不得 noindex
  const rootRobots = robots.get('/sites') ?? ''
  if (rootRobots.includes('noindex')) {
    results.push({
      ok: false,
      rule: 'page1-indexable',
      detail: `/sites（页 1）robots="${rootRobots}" 含 noindex —— 目录主体必须可索引`,
      fix: '页 1 移除 robots.noindex',
    })
  } else {
    results.push({ ok: true, rule: 'page1-indexable', detail: `/sites robots="${rootRobots || '(无)'}"` })
  }

  // 断言 3：第 1 页只留一个 URL。`/sites/p/1` 必须 308 到 `/sites`；
  // `?page=1` 不再拦（页面签名不能读 searchParams，见 sites-directory.tsx），
  // 由自指 canonical 归一，因此只记录状态不判失败。
  const pageVariant = await probeRedirect('/sites/p/1')
  // 只看 pathname：Location 可能是相对（/sites）也可能是绝对（带 origin）
  const landedOn = (() => {
    try {
      return new URL(pageVariant.location, BASE).pathname
    } catch {
      return ''
    }
  })()
  if (!(pageVariant.location && landedOn === '/sites') || ![301, 308].includes(pageVariant.status)) {
    results.push({
      ok: false,
      rule: 'page1-canonical-url',
      detail: `/sites/p/1 返回 ${pageVariant.status} loc=${pageVariant.location || '—'}，期望 30x → /sites —— 同一内容两个 URL 并存`,
      fix: '在 sites/p/[n]/page.tsx 里对 requested===1 做 permanentRedirect(sitesPageHref(1))',
    })
  } else {
    results.push({ ok: true, rule: 'page1-canonical-url', detail: `/sites/p/1 → ${pageVariant.location}` })
  }

  // 断言 4：页 1 首屏 SSR 的 /site/ 出链数 = 60
  const n = siteLinksOf('/sites').length
  if (n !== 60) {
    results.push({
      ok: false,
      rule: 'page1-ssr-outlinks',
      detail: `/sites 首屏 SSR 的 /site/ 出链 = ${n}，期望 60（SSR 被踢成客户端渲染，或分页漏了）`,
      fix: '确认 page.tsx 在 RSC 内渲染 60 条标题内链',
    })
  } else {
    results.push({ ok: true, rule: 'page1-ssr-outlinks', detail: '/sites 首屏 60 条 /site/ 内链' })
  }

  return { applicable: true, note: '', runs: results, failures: results.filter((r) => !r.ok) }
}

// 检查链接图阈值：可达率、孤岛数、软 404、分页等，不达标列出失败原因
function checkThresholds(m, probe, pagination, sitemapFamilies) {
  const t = m.totals
  const fails = []
  if (sitemapFamilies) fails.push(...sitemapFamilies.failures)
  if (t.crawlTruncated) {
    fails.push(
      `抓取被 --max-urls=${MAX_URLS} 截断（应有 ${t.urls} 个 URL）：未抓页面既可能拉低可达率，也可能漏掉出链，` +
        '本次可达率/孤岛不能当作全网结论；请提高上限后重跑',
    )
  }
  if (t.contentAvgIndegree < 3.5) fails.push(`内容型页面平均入链 ${t.contentAvgIndegree} < 3.5`)
  if (t.reachablePct < 98) fails.push(`≤${MAX_DEPTH} 跳可达占比 ${t.reachablePct}% < 98%`)
  if (t.orphanCount > 40) fails.push(`孤岛数 ${t.orphanCount} > 40`)
  if (probe && probe.soft404Count > 0) fails.push(`软 404：${probe.soft404Count} 个随机 slug 返回 200`)
  if (pagination?.failures?.length) {
    for (const f of pagination.failures) fails.push(`[${f.rule}] ${f.detail}`)
  }
  return fails
}

// ---------- main ----------
const started = Date.now()
const { universe, sitemapKeys } = await loadUniverse()
const universeSource =
  [FROM_DB ? `--from-db=${FROM_DB}` : null, FROM_SITEMAP ? 'sitemap' : null].filter(Boolean).join(' + ') ||
  '无（分母只剩 BFS 发现的 URL，可达率会虚高）'
console.log(`[universe] ${universe.size} 个应有页面（来自 ${universeSource}）`)
const graph = await crawl()
const metrics = computeMetrics(graph, universe)
const probe = PROBE ? await probeSoft404() : null
const pagination = ASSERT_PAGINATION ? await assertPagination(graph) : null
const sitemapFamilies = sitemapKeys ? auditSitemapFamilies(sitemapKeys) : null

printReport(metrics, probe)

if (sitemapFamilies) {
  console.log('\n=== sitemap 族（--from-sitemap 分母内部构成） ===')
  for (const r of sitemapFamilies.rows) {
    const min = r.min === null ? '未设下限' : `下限 ${r.min}`
    console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.flag.padEnd(24)} ${String(r.count).padStart(6)}  ${min}`)
  }
}

if (pagination) {
  console.log('\n=== /sites 分页断言 ===')
  if (!pagination.applicable) {
    console.log('  skipped：' + pagination.note)
  } else {
    for (const r of pagination.runs ?? []) {
      console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  [${r.rule}] ${r.detail}`)
      if (!r.ok && r.fix) console.log(`        fix: ${r.fix}`)
    }
  }
}

mkdirSync(dirname(OUT), { recursive: true })
const payload = {
  generatedAt: new Date().toISOString(),
  base: BASE,
  config: { maxUrls: MAX_URLS, maxDepth: MAX_DEPTH, concurrency: CONCURRENCY },
  totals: metrics.totals,
  byType: metrics.byType,
  orphanSamples: metrics.orphans.slice(0, 200),
  orphans: metrics.orphans,
  depth: Object.fromEntries([...graph.depth.entries()].filter(([, v]) => v <= MAX_DEPTH)),
  indegree: Object.fromEntries([...metrics.indegree.entries()]),
  outdegree: Object.fromEntries([...metrics.outdegree.entries()]),
  titles: Object.fromEntries([...graph.title.entries()]),
  soft404: probe,
  paginationAsserts: pagination,
  sitemapFamilies,
  tookMs: Date.now() - started,
}
writeFileSync(OUT, JSON.stringify(payload, null, 2))
console.log(`\n已写入 ${OUT}（${(JSON.stringify(payload).length / 1048576).toFixed(1)} MB，${Date.now() - started} ms）`)

// 族下限是显式传入的断言，与 --check 无关：只关心 sitemap 分母完整性时，
// 不该被迫同时接受可达率/入链那组全站阈值（CI 的小种子库就是要分开跑）。
const fails = CHECK
  ? checkThresholds(metrics, probe, pagination, sitemapFamilies)
  : (sitemapFamilies?.failures ?? [])
if (fails.length) {
  console.error(CHECK ? '\n[check] 未达阈值：' : '\n[sitemap] 族下限未达标：')
  for (const f of fails) console.error('  - ' + f)
  process.exit(1)
}
if (CHECK) console.log('\n[check] 全部阈值通过')
else if (sitemapFamilies) console.log('\n[sitemap] 族下限全部通过')
