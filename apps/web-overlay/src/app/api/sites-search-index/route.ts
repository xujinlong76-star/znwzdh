import { NextResponse } from 'next/server'
import { loadSitesPage } from '@/app/sites/sites-directory'
import {
  projectSearchableSites,
  type SitesSearchIndexPayload,
} from '@/lib/sites-search-index'

/**
 * GET /api/sites-search-index：/sites 目录筛选的全量七字段索引
 * （2026-12-26 懒 fetch 方案 A）。
 *
 * 此前全量投影内嵌 /sites 的 RSC flight 随收录线性膨胀（262B/站）；
 * 改由 grid 在 focus/首次输入时懒 fetch 本端点，只有真筛选的用户付
 * 这一次。服务端复用 loadSitesPage 同一份 60s 缓存全量，不新增中枢
 * 压力；投影只出七字段，facets/relations/health 等整份 HubSite 字段
 * 绝不进索引 JSON。本路由是 web 自有只读端点，不经 /api/hub 网关
 * 代理，故不进 hub-route-policy 生成表（该表只管 hub 代理路径）；
 * 数据本就随目录 HTML 公开下发，无新增信息泄露，无 cookie/身份方差。
 *
 * 缓存：成功给 public max-age=60 + stale-while-revalidate=300，与目录
 * revalidate=60 对齐；取数失败（failed）绝不给 public 缓存——失败被
 * CDN 缓存成「空目录」比一次失败更糟，no-store 让下次筛选重新取数。
 */
export async function GET() {
  const data = await loadSitesPage()
  const payload: SitesSearchIndexPayload = {
    sites: projectSearchableSites(data.all),
    total: data.all.length,
    truncated: data.truncated,
    failed: data.failed,
  }
  return NextResponse.json(payload, {
    headers: {
      'Cache-Control': data.failed
        ? 'no-store'
        : 'public, max-age=60, stale-while-revalidate=300',
    },
  })
}
