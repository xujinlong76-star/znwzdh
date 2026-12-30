import { NextResponse, type NextRequest } from 'next/server'
import {
  getSimilarSuggestionsServer,
  getSiteSimilarInsightsServer,
  lookupSimilarSitesServer,
} from '@/lib/server/similar-fallback'
import type { HubSimilarQueryParams, HubSimilarScopeFilter, HubSimilarSortBy } from '@/lib/navhub-api/similar';
import { StreamBudget } from '@/lib/stream-budget'

// 解析相似站点查询参数：越界值夹取、非法枚举丢弃
function parseParams(sp: URLSearchParams): HubSimilarQueryParams {
  const limitRaw = Number(sp.get('limit'))
  const scopeRaw = sp.get('scope')
  const sortRaw = sp.get('sort')
  const scope: HubSimilarScopeFilter | undefined =
    scopeRaw === 'same-category' || scopeRaw === 'cross-category' ? scopeRaw : undefined
  const sort: HubSimilarSortBy | undefined =
    sortRaw === 'popularity' || sortRaw === 'latency' || sortRaw === 'tags' ? sortRaw : undefined
  return {
    limit: Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(48, Math.trunc(limitRaw)) : undefined,
    scope,
    categoryId: sp.get('categoryId') || undefined,
    openSource: sp.get('openSource') === '1' || sp.get('openSource') === 'true',
    healthyOnly: sp.get('healthyOnly') === '1' || sp.get('healthyOnly') === 'true',
    excludeSameBrand: sp.get('excludeSameBrand') === '1' || sp.get('excludeSameBrand') === 'true',
    tag: sp.get('tag') || undefined,
    sort,
  }
}


// lookup/insights 是匿名可达的计算面：换 q 即可驱动中枢相似度计算（内部令牌
// 豁免中枢全局限流），降级路径还会出站抓取目标域名并对站点快照全量打分。
// 与 bili-parse/weather 同口径设闸：单 IP 60/min + 进程并发 8。
// suggestions 是可缓存的固定榜单，不计入预算。
const similarBudget = new StreamBudget({
  maxConcurrent: 8,
  maxPerWindow: 60,
  windowMs: 60_000,
})

// 取客户端 IP（优先 x-real-ip，XFF 取末段防伪造），与 weather 路由同口径
function clientKey(req: NextRequest): string {
  const realIp = req.headers.get('x-real-ip')?.trim()
  if (realIp) return realIp.slice(0, 64)
  const forwarded = req.headers.get('x-forwarded-for')
  const parts = forwarded?.split(',').map((s) => s.trim()).filter(Boolean)
  const client = parts && parts.length > 0 ? parts[parts.length - 1] : undefined
  return (client || 'unknown').slice(0, 64)
}

function budgetDenied(req: NextRequest): NextResponse | null {
  const denial = similarBudget.tryAcquire(clientKey(req))
  if (!denial) return null
  if (denial === 'rate_limited') {
    return NextResponse.json(
      { error: '查询过于频繁，请稍后再试' },
      { status: 429, headers: { 'Retry-After': '60' } },
    )
  }
  return NextResponse.json(
    { error: '服务繁忙，请稍后再试' },
    { status: 503, headers: { 'Retry-After': '5' } },
  )
}

/**
 * GET /api/similar：相似站点查询（lookup/suggestions/insights 三种模式）。
 * 结果带短缓存。
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  const mode = sp.get('mode') ?? 'lookup'
  const params = parseParams(sp)

  if (mode === 'suggestions') {
    const data = await getSimilarSuggestionsServer(params.limit ?? 30)
    return NextResponse.json(data, {
      headers: { 'Cache-Control': 'public, max-age=120, stale-while-revalidate=300' },
    })
  }

  if (mode === 'insights') {
    const siteId = (sp.get('siteId') ?? '').trim()
    if (!siteId) {
      return NextResponse.json({ error: '缺少 siteId 参数' }, { status: 400 })
    }
    const denied = budgetDenied(req)
    if (denied) return denied
    try {
      const report = await getSiteSimilarInsightsServer(siteId, params)
      if (!report) {
        return NextResponse.json({ error: '站点不存在' }, { status: 404 })
      }
      return NextResponse.json(report, {
        headers: { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=120' },
      })
    } finally {
      similarBudget.release()
    }
  }

  const q = (sp.get('q') ?? '').trim()
  if (!q) {
    return NextResponse.json({ error: '请输入要查询的网址、域名或站点名称' }, { status: 400 })
  }
  const denied = budgetDenied(req)
  if (denied) return denied
  try {
    const report = await lookupSimilarSitesServer(q, params)
    if (!report) {
      return NextResponse.json({ error: '暂未找到相似站点' }, { status: 404 })
    }
    return NextResponse.json(report, {
      headers: { 'Cache-Control': 'public, max-age=30, stale-while-revalidate=60' },
    })
  } finally {
    similarBudget.release()
  }
}
