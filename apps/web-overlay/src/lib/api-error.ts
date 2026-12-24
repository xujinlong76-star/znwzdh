import { NextResponse } from 'next/server'

/**
 * Web BFF 统一错误包络（D-08），与中枢 error-envelope 同形：
 * `{ ok: false, error: <CODE>, code: <CODE>, message: <人话>, requestId }`。
 *
 * 此前 BFF 是旧方言 `{ error, details: err.message }`，内部异常消息
 * 直出客户端。修复后异常只进服务端日志（带 requestId 可对号），
 * 响应只给机器码 + 人话。客户端读 message 展示、按 code 分支。
 */
export function apiErrorResponse(status: number, code: string, message: string): NextResponse {
  const requestId = globalThis.crypto.randomUUID()
  return NextResponse.json(
    { ok: false, error: code, code, message, requestId },
    { status, headers: { 'x-request-id': requestId } },
  )
}

/**
 * 500 兜底：记录异常（带 requestId）并回固定文案包络。
 * @param logLabel 日志标签（定位哪条路由）
 * @param error 捕获到的异常（只进日志）
 * @param message 给用户的人话
 */
export function apiInternalError(logLabel: string, error: unknown, message = '操作失败，请稍后重试'): NextResponse {
  const requestId = globalThis.crypto.randomUUID()
  console.error(`${logLabel} [${requestId}]:`, error)
  return NextResponse.json(
    { ok: false, error: 'INTERNAL', code: 'INTERNAL', message, requestId },
    { status: 500, headers: { 'x-request-id': requestId } },
  )
}
