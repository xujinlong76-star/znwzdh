import { NextResponse } from 'next/server'
import { loadSitesPage } from '@/app/sites/sites-directory'
import {
  projectSearchableSites,
  sitesIndexEtagMatches,
  sitesSearchIndexEtag,
  type SitesSearchIndexPayload,
} from '@/lib/sites-search-index'

/**
 * GET /api/sites-search-index：/sites 目录筛选的全量七字段索引
 * （2026-12-26 懒 fetch 方案 A，移植 #1680 缓存优点）。
 *
 * 此前全量投影内嵌 /sites 的 RSC flight 随收录线性膨胀（262B/站）；
 * 改由 grid 只在筛选条 focus/hover 或首次输入时懒 fetch 本端点，只有
 * 真筛选的用户付这一次。服务端复用 loadSitesPage 同一份 60s 缓存全量，
 * 不新增中枢压力；投影只出七字段，facets/relations/health 等整份
 * HubSite 字段绝不进索引 JSON。本路由是 web 自有只读端点，不经
 * /api/hub 网关代理，故不进 hub-route-policy 生成表（该表只管 hub
 * 代理路径）；数据本就随目录 HTML 公开下发，无新增信息泄露，无
 * cookie/身份方差。
 *
 * 缓存：成功给 public max-age=60（浏览器）+ s-maxage=300（CDN）+
 * stale-while-revalidate=300，并带弱 ETag——If-None-Match 命中回 304
 * 省全量 JSON 重传。取数失败回 502 + no-store（失败用状态码表达，
 * grid 走 error 态给重试出口）：失败绝不给 public 缓存，失败被 CDN
 * 缓存成「空目录」比一次失败更糟。
 */
export async function GET(request: Request) {
  const data = await loadSitesPage()
  const payload: SitesSearchIndexPayload = {
    sites: projectSearchableSites(data.all),
    total: data.all.length,
    truncated: data.truncated,
    failed: data.failed,
  }
  if (data.failed) {
    return NextResponse.json(payload, {
      status: 502,
      headers: { 'Cache-Control': 'no-store' },
    })
  }
  const etag = sitesSearchIndexEtag(payload)
  const cacheControl =
    'public, max-age=60, s-maxage=300, stale-while-revalidate=300'
  if (sitesIndexEtagMatches(request.headers.get('if-none-match'), etag)) {
    return new NextResponse(null, {
      status: 304,
      headers: {
        'Cache-Control': cacheControl,
        ETag: etag,
        Vary: 'Accept-Encoding',
      },
    })
  }
  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': cacheControl,
      ETag: etag,
      Vary: 'Accept-Encoding',
    },
  })
}
