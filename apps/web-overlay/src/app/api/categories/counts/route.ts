import type { NextRequest } from 'next/server'
import { proxyHubRead } from '@/lib/hub-read-proxy'

/**
 * GET /api/categories/counts：公开读代理，转发到中枢 GET /api/categories/counts
 * （scope: public，单类目自身存活站点数 GROUP BY，一级根恒为 0）。
 *
 * 此前 web 层只有 /api/categories 静态代理，/api/categories/counts 没有更具体
 * 的路由命中，落进 api/[[...path]] 的 JSON 404（2026-12-18 公网实测 404）。
 * 查询串原样透传；不转发 Authorization、不注入管理凭据。
 */
export async function GET(request: NextRequest) {
  return proxyHubRead(request, ['categories', 'counts'])
}
