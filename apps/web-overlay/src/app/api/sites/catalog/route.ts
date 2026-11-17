import { NextResponse } from 'next/server'
import { hubGet } from '@/lib/server/hub'
import { fetchPagedCatalog } from '@/lib/server/sites-catalog'
import { compareDirectoryDefaultOrder, stripDirectoryCatalogSite } from '@/lib/sites-directory-filter'
import type { HubSite } from '@/lib/navhub-api'

export const runtime = 'nodejs'
/** 与目录页同窗（60s）：收录上下架是低频操作，精简目录不必每次现取。 */
export const revalidate = 60

/**
 * GET `/api/sites/catalog`：`/sites` 目录页的全量精简目录（走查 A6 + 升级清单第 2 条）。
 *
 * 为什么要这个路由：目录页服务端早已取到全量（`loadSitesPage`），但只把当页
 * 60 条序列化给客户端网格——筛选只能搜当页，其余 5/6 的站搜不到。把全量直接
 * 塞进页面 props 会让 263KB 的页面膨胀到约 1.6MB（精简后）以上，所以全量只
 * 在用户第一次筛选 / 排序 / 选分类时按需拉一次（网格端懒加载，见
 * `sites-directory-filterable-grid.tsx`），首屏不背这个包。
 *
 * 只回渲染与筛选要用的 8 个字段（见 `stripDirectoryCatalogSite`）：访问量、
 * 热度分等字段不下发，客户端也就排不出假热度。
 * 中枢取数失败且一条都没取到时回 502（网格端回落到本页筛选并如实说明）；
 * 取到一部分时仍回 200 + `failed: true`，调用方不得把半截集合说成全量。
 */
export async function GET() {
  const catalog = await fetchPagedCatalog<HubSite>((offset, limit) =>
    hubGet<HubSite[]>(`/api/sites?status=active&limit=${limit}&offset=${offset}`, 60),
  )
  if (catalog.failed && catalog.items.length === 0) {
    return NextResponse.json(
      { error: '站点目录这次没能从中枢取回', code: 'SITES_CATALOG_UNAVAILABLE' },
      { status: 502 },
    )
  }
  return NextResponse.json({
    // 与 SSR `/sites` 同一默认顺序（真收录顺序）：否则用户一点筛选，网格顺序
    // 就从服务端页顺序跳变成中枢返回顺序（Wave C 第 15 项）。
    sites: [...catalog.items].sort(compareDirectoryDefaultOrder).map(stripDirectoryCatalogSite),
    total: catalog.items.length,
    truncated: catalog.truncated,
    failed: catalog.failed,
  })
}
