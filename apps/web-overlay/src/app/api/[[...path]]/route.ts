import { NextResponse } from 'next/server'

/**
 * 未知 /api/* 兜底：回 JSON 404 标准错误包络（2026-12-12 深测登记）。
 *
 * 此前 web 层没有 /api 兜底路由，未知 /api/* 落进全站 not-found 页，
 * 回 34KB HTML——API 客户端拿到 HTML 无法按错误包络分支判断，
 * 还白白下发整页（含搜索面板等恢复入口，那是给人看的、不是给 API 的）。
 *
 * 本 catch-all 只接「没有更具体路由命中」的 /api 与 /api/*：
 * Next App Router 优先级静态 > 动态 > catch-all，既有路由
 * （/api/health、/api/hub/[...path]、/api/me/[[...path]] 等）
 * 全部先命中，不受本兜底影响。[[...path]]（可选 catch-all）
 * 同时覆盖 /api 本身。
 *
 * 包络与中枢统一错误包络同形（apps/api/src/error-envelope.ts）：
 * { ok:false, error:<CODE>, code:<CODE>, message:<人话> }，
 * 客户端可用同一规则分支 web 层与中枢层的 404。
 *
 * 网关账本说明：hub-route-policy 策略表由中枢路由声明生成
 * （scripts/gen-hub-route-policy.mjs 扫 apps/api），本路由是 web 层
 * 本地兜底、不转发中枢、不新增中枢路由，故策略表无新登记项；
 * 提交前跑 `node scripts/gen-hub-route-policy.mjs --check` 证其未过期。
 * 守卫：test/api-unknown-404.test.ts。
 */

// 组装未知 /api/* 的 JSON 404（标准错误包络，no-store 防缓存误存）
function apiNotFound(request: Request): NextResponse {
  const { pathname } = new URL(request.url)
  return NextResponse.json(
    {
      ok: false,
      error: 'NOT_FOUND',
      code: 'NOT_FOUND',
      message: `路由不存在: ${request.method} ${pathname}`,
    },
    { status: 404, headers: { 'cache-control': 'no-store' } },
  )
}

/** GET 未知 /api/*：JSON 404 */
export async function GET(request: Request) {
  return apiNotFound(request)
}

/** POST 未知 /api/*：JSON 404 */
export async function POST(request: Request) {
  return apiNotFound(request)
}

/** PUT 未知 /api/*：JSON 404 */
export async function PUT(request: Request) {
  return apiNotFound(request)
}

/** PATCH 未知 /api/*：JSON 404 */
export async function PATCH(request: Request) {
  return apiNotFound(request)
}

/** DELETE 未知 /api/*：JSON 404 */
export async function DELETE(request: Request) {
  return apiNotFound(request)
}

/** HEAD 未知 /api/*：JSON 404（响应体由运行时按 HEAD 语义剥离） */
export async function HEAD(request: Request) {
  return apiNotFound(request)
}

/** OPTIONS 未知 /api/*：JSON 404（未知路由不冒充 CORS 预检成功） */
export async function OPTIONS(request: Request) {
  return apiNotFound(request)
}
