import type { NextRequest } from 'next/server'
import { proxyHubRead } from '@/lib/hub-read-proxy'

/**
 * GET /api/categories：公开读代理，转发到中枢 GET /api/categories（scope: public）。
 * 不转发 Authorization、不注入管理凭据；权限由中枢按路由 scope 裁决。
 */
export async function GET(request: NextRequest) {
  return proxyHubRead(request, ['categories'])
}
