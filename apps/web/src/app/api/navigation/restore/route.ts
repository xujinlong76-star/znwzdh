import { apiInternalError } from '@/lib/api-error'
import { NextRequest, NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { getFileContentWithStatus } from '@/lib/github'
import {
  isVersionConflict,
  loadNavigationForWrite,
  navigationConflictResponse,
  navigationDegradedResponse,
  saveNavigation,
} from '@/lib/navigation-write'
import type { NavigationData } from '@/types/navigation'
import { canonicalUserId } from '@/lib/me-identity'
import { checkWriteOrigin, trustedOriginsFromEnv } from '@/lib/hub-proxy'
import { CSRF_TOKEN_HEADER, consumeCsrfToken } from '@/lib/csrf-token'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

/**
 * POST /api/navigation/restore：用默认文件恢复导航数据。
 * 须管理员身份。
 */
export async function POST(request: NextRequest) {
  try {
    // CSRF 第一道防线（R06）：写请求先验来源，再验会话。
    const url = new URL(request.url)
    const originCheck = checkWriteOrigin({
      origin: request.headers.get('origin'),
      referer: request.headers.get('referer'),
      secFetchSite: request.headers.get('sec-fetch-site'),
      requestOrigin: url.origin,
      trustedOrigins: trustedOriginsFromEnv(),
    })
    if (!originCheck.allowed) {
      return NextResponse.json(
        { error: '跨站写请求已被拒绝', code: 'CSRF_ORIGIN_REJECTED', detail: originCheck.reason },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      )
    }

    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return new Response(authCheck.error, { status: authCheck.status })
    }

    // CSRF 第二道防线（R06）：恢复导航是高危写操作（覆盖 navigation.json 并提交
    // GitHub），叠加一次性 token。token 绑定管理员的 canonical 身份，一次一用。
    // 本端点目前没有仓库内前端调用方；未来接调用方时须先 POST /api/csrf-token
    // 取 token 再调本端点（冷备恢复向导是现成范式，见 page.impl.tsx）。
    const identity = canonicalUserId(authCheck.session.user)
    const token = request.headers.get(CSRF_TOKEN_HEADER)
    if (!token || !consumeCsrfToken(token, identity)) {
      return NextResponse.json(
        {
          error: token ? 'CSRF token 无效或已使用，请刷新后重试' : '敏感写操作需要一次性 CSRF token',
          code: token ? 'CSRF_TOKEN_INVALID' : 'CSRF_TOKEN_REQUIRED',
        },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      )
    }

    // 检查默认数据文件是否存在（降级读到的默认文档不作恢复源，D-02）
    try {
      const { data: defaultData, degraded: defaultDegraded } = await getFileContentWithStatus<NavigationData>(
        'src/navsphere/content/navigation-default.json',
      )
      if (defaultDegraded) return navigationDegradedResponse()

      // 验证默认数据格式
      if (!defaultData || typeof defaultData !== 'object' || !(defaultData as { navigationItems?: unknown[] }).navigationItems) {
        return NextResponse.json(
          {
            error: 'Invalid default data format',
            details: 'navigation-default.json does not contain valid navigation data'
          },
          { status: 400 }
        )
      }

      // 将默认数据写入到navigation.json（带当前版本乐观并发）
      const current = await loadNavigationForWrite()
      if (!current) return navigationDegradedResponse()
      await saveNavigation(defaultData, current.version, authCheck.githubToken || undefined)

      // DS-04：文件恢复只覆盖 navigation.json，不碰数据库。库内导航仍是旧状态，
      // 下一次前端保存才会以文件为准覆盖库——调用方据此提示用户保存一次。
      return NextResponse.json({
        ...(defaultData as unknown as Record<string, unknown>),
        dbSyncNote: "navigation.json 已恢复为默认文件；库内导航尚未同步，请在前端保存一次导航以完成同步。",
      })
    } catch (fileError) {
      // 检查是否是文件不存在的错误
      if ((fileError as Error).message.includes('404') || (fileError as Error).message.includes('not found')) {
        return NextResponse.json(
          {
            error: 'Default data file not found',
            details: 'navigation-default.json file does not exist in the repository'
          },
          { status: 404 }
        )
      }
      throw fileError
    }
  } catch (error) {
    if (isVersionConflict(error)) return navigationConflictResponse()
    console.error('Failed to restore navigation data:', error)
    return apiInternalError('navigation/restore/route.ts', error, 'Failed to restore navigation data')
  }
}
