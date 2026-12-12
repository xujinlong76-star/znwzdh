import type { NextRequest } from 'next/server'
import { proxyHubRead } from '@/lib/hub-read-proxy'

/**
 * GET /api/hotlist：公开读代理，转发到中枢 GET /api/hotlist（scope: public）。
 * 不转发 Authorization、不注入管理凭据；权限由中枢按路由 scope 裁决。
 * /hot 页的榜单取数端点此前在部署构建里缺失（Next.js 404），页面只能渲染空态。
 */
export async function GET(request: NextRequest) {
  return proxyHubRead(request, ['hotlist'])
}
