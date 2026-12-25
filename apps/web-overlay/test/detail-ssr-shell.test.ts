/**
 * 详情页 SSR 壳化修复守卫（2026-12-26，承线5367/5385）。
 *
 * 真实旧错：site/[id] 正文探针单次尝试、无超时界定，中枢瞬时
 * 429/5xx/慢即判 failed → 骨架壳 + noindex；failed 结果被 'use cache'
 * 与成功同等缓存 60s，元数据另走 300s 独立取数，标题与正文一成一败，
 * 一次抖动刷一片壳并滞留分钟级（12-25 生产降级/抓取洪峰同源）。
 *
 * 修复口径：
 *   1. hubGetProbeWithRetry：只重试 failed 一次（miss 是 API 确认 404，
 *      绝不重试），超时 race 界定透传；
 *   2. 正文与元数据共享 loadSiteProbe（同源同键），探针 60s Data Cache
 *      + 4000ms 界定；
 *   3. cacheLife 按结果分档：ok/miss 30/60/600，failed 5/5/30
 *      （正文探针与元数据外层两处，failed revalidate ≤5 是红线）。
 *
 * 行为层 mock 全局 fetch 直测 hub 真行为；档位/同源是 'use cache'
 * 语义，单测环境无 Next 缓存运行时，改源码断言锁住（与
 * site-detail-performance / degraded-shell-noindex 同款分工）。
 * 真旅程（隔离栈 curl h1/title、停 api 壳、恢复 ≤5s 回完整页）为
 * 合并门，不在本文件冒充已验。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/'))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

async function loadHub() {
  vi.resetModules()
  return import('@/lib/server/hub')
}

function jsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: null,
    arrayBuffer: async () => new TextEncoder().encode(JSON.stringify(data)).buffer,
  } as unknown as Response
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('hubGetProbeWithRetry：failed 重试一次，miss/ok 不重试', () => {
  it('ok 直接回，恰好请求一次（对照组：正常路不被改坏）', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      return jsonResponse({ id: 'site-1', title: '示例站' })
    })
    const { hubGetProbeWithRetry } = await loadHub()
    await expect(hubGetProbeWithRetry('/api/sites/site-1', 60, 4000, 0)).resolves.toEqual({
      status: 'ok',
      data: { id: 'site-1', title: '示例站' },
    })
    expect(calls).toBe(1)
  })

  it('首败 429、次成 200：重试后完整取数，恰好请求两次', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      return calls === 1 ? jsonResponse({}, 429) : jsonResponse({ id: 'site-1' })
    })
    const { hubGetProbeWithRetry } = await loadHub()
    await expect(hubGetProbeWithRetry('/api/sites/site-1', 60, 4000, 0)).resolves.toEqual({
      status: 'ok',
      data: { id: 'site-1' },
    })
    expect(calls).toBe(2)
  })

  it('miss（API 确认 404）绝不重试：恰好请求一次，不把真 404 拖成壳', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      return jsonResponse({}, 404)
    })
    const { hubGetProbeWithRetry } = await loadHub()
    await expect(hubGetProbeWithRetry('/api/sites/nope', 60, 4000, 0)).resolves.toEqual({
      status: 'miss',
    })
    expect(calls).toBe(1)
  })

  it('持续 failed：重试有界（恰好两次）后降级，不无限打中枢', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls += 1
      return jsonResponse({}, 503)
    })
    const { hubGetProbeWithRetry } = await loadHub()
    await expect(hubGetProbeWithRetry('/api/sites/site-1', 60, 4000, 0)).resolves.toEqual({
      status: 'failed',
    })
    expect(calls).toBe(2)
  })

  it('上游挂死不回包：有界时间内降级返回，不无限等', async () => {
    let calls = 0
    vi.stubGlobal('fetch', () => {
      calls += 1
      return new Promise<Response>(() => {})
    })
    const { hubGetProbeWithRetry } = await loadHub()
    const started = Date.now()
    await expect(hubGetProbeWithRetry('/api/sites/slow', 60, 50, 0)).resolves.toEqual({
      status: 'failed',
    })
    // 两轮 race 界定（50ms×2）+ 余量；旧代码 timeoutMs=0 会无限挂住。
    expect(Date.now() - started).toBeLessThan(2000)
    // 首败是 race 超时且孤儿未结算：重试按单飞复用同一在途请求，不新发。
    expect(calls).toBe(1)
  })
})

describe('详情页探针分档与同源（源码守卫）', () => {
  const page = () => overlayFile('src/app/site/[id]/page.tsx')

  it('正文探针走共享 loadSiteProbe：60s Data Cache + 4000ms 界定 + failed 重试', () => {
    const src = page()
    expect(src).toMatch(
      /hubGetProbeWithRetry<HubSite>\('\/api\/sites\/' \+ encodeURIComponent\(safeId\), 60, 4000\)/,
    )
    // loadSite 自身不套 'use cache'，否则外层 60s 盖掉 failed 5s 短档。
    const loadSite = src.slice(src.indexOf('async function loadSite('))
    expect(loadSite.slice(0, loadSite.indexOf('\n}'))).not.toContain("'use cache'")
    expect(loadSite).toContain('await loadSiteProbe(safeId)')
  })

  it('failed 缓存短命 5/5/30（正文探针 + 元数据外层两处），ok/miss 维持 60s', () => {
    const src = page()
    const short = src.match(
      /if \(probe\.status === 'failed'\) cacheLife\(\{ stale: 5, revalidate: 5, expire: 30 \}\)/g,
    )
    expect(short).toHaveLength(2)
    const long = src.match(/else cacheLife\(\{ stale: 30, revalidate: 60, expire: 600 \}\)/g)
    expect(long).toHaveLength(2)
    // 旧长档不得残留：元数据 300s 独立档已退役。
    expect(src).not.toContain('revalidate: 300, expire: 3600')
  })

  it('元数据与正文同源：loadSiteMetadataData 读同一 loadSiteProbe，无第二路独立取数', () => {
    const src = page()
    const meta = src.slice(
      src.indexOf('async function loadSiteMetadataData'),
      src.indexOf('export async function generateMetadata'),
    )
    expect(meta).toContain('loadSiteProbe(safeId)')
    expect(meta).not.toContain('hubGetWithRetry')
    expect(meta).not.toContain("'/api/sites/'")
    // 降级壳仍盖 noindex 章（修复不许把章弄丢）。
    expect(src).toContain("robots: 'noindex, follow'")
  })

  it('OG 卡同口径：hubGetProbeWithRetry 60s + 4000ms 界定', () => {
    const og = overlayFile('src/app/site/[id]/opengraph-image.tsx')
    expect(og).toMatch(
      /hubGetProbeWithRetry<HubSite>\('\/api\/sites\/' \+ encodeURIComponent\(id\), 60, 4000\)/,
    )
  })
})
