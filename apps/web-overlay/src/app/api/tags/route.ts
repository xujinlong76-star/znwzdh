import type { NextRequest } from 'next/server'
import { proxyHubRead } from '@/lib/hub-read-proxy'

/**
 * GET /api/tags：公开读代理，转发到中枢 GET /api/tags（scope: public）。
 *
 * 此前 web 层没有 /api/tags 路由，裸地址落进 api/[[...path]] 的 JSON 404
 * （2026-12-18 公网实测 404）；浏览器侧 fetchTags 走 /api/hub 隧道不受影响，
 */

export async function GET(request: NextRequest) {
  return proxyHubRead(request, ['tags'])
}
