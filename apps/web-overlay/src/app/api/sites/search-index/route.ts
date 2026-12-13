import { NextResponse } from 'next/server'
import { hubGet } from '@/lib/server/hub'
import { fetchPagedCatalog } from '@/lib/server/sites-catalog'
import type { HubSite } from '@/lib/navhub-api'
import type { SearchableSite } from '@/components/sites-directory-filterable-grid'

/**
 * GET /api/sites/search-index：目录页「在全部站点中筛选」的按需索引。
 *
 * 为什么单独开一条：这份索引是 7000 条量级（实测 6,963 条 × 约 190 字节 ≈ 1.3MB），
 * 内联进 /sites 的 RSC flight 会让目录页 HTML 到 2.36MB（gzip 746KB）——每个
 * 访问者和每次爬虫抓取都要为「可能用不到的搜索框」付这份字节。
 *
 * 改为：首屏只下发当前页 60 条（服务端筛选兜底），用户第一次输入关键词时才拉全量。
 * 取数走 hubGet 的 60s Data Cache，索引按站点活跃集生成，与目录页同一口径。
 *
 * 契约：`{ ok: true, sites: SearchableSite[], truncated: boolean }`；
 * 站点量大到取数上限时 truncated=true，前端据此不谎称「全部 N 个」。
 */
export async function GET() {
  const catalog = await fetchPagedCatalog<HubSite>((offset, limit) =>
    hubGet<HubSite[]>(`/api/sites?status=active&limit=${limit}&offset=${offset}`, 60),
  )

  if (catalog.failed && catalog.items.length === 0) {
    return NextResponse.json(
      { ok: false, sites: [], truncated: false, error: '目录索引暂时取不回来' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    )
  }

  // 只留前端筛选与卡片渲染真正要的六个字段：整份 HubSite（relations/actions/
  // liveMetrics/health/facets…）在这里没有任何用处，只会把响应体撑大一倍以上。
  const sites: SearchableSite[] = catalog.items.map((site) => ({
    id: site.id,
    title: site.title,
    url: site.url,
    description: site.description,
    tags: site.tags,
    iconKey: site.iconKey,
  }))

  return NextResponse.json(
    { ok: true, sites, truncated: catalog.truncated },
    {
      headers: {
        // 与中枢取数同一窗口：站点上下架是低频操作，60 秒足够新
        'cache-control': 'public, max-age=60, stale-while-revalidate=300',
      },
    },
  )
}