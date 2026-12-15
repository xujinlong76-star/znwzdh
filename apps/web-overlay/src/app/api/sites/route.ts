import type { NextRequest } from 'next/server'
import { proxyHubRead } from '@/lib/hub-read-proxy'

/**
 * GET /api/sites：公开读代理，转发到中枢 GET /api/sites（scope: read）。
 * 查询串原样透传（limit/offset/category 等由中枢 zod 校验）。
 * 不转发 Authorization、不注入管理凭据；权限由中枢按路由 scope 裁决。
 */
export async function GET(request: NextRequest) {
  return proxyHubRead(request, ['sites'])
}
