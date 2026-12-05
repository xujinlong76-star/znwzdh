import { NextRequest, NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { verifyAdminSession } from '@/lib/auth'
import { commitFile, getFileContent } from '@/lib/github'
import { canonicalUserId } from '@/lib/me-identity'
import { checkWriteOrigin, trustedOriginsFromEnv } from '@/lib/hub-proxy'
import { CSRF_TOKEN_HEADER, consumeCsrfToken } from '@/lib/csrf-token'

export const runtime = 'nodejs'

/**
 * 缩水守卫阈值（R79，2026-12-05 第二轮安全审计 W2）：
 * 默认文件条目数不得低于 live 文件条目数的 90%，低于阈值直接 409 拒绝。
 * 口径与并行修复波一致：一次恢复调用不得把 live 导航从 1635 条抹回 56 条陈旧默认。
 */
export const RESTORE_SHRINK_MIN_RATIO = 0.9

/** 显式确认字段值（R79）：与 `DELETE /api/me` 的 `confirm: "DELETE"` 同款语义。 */
export const RESTORE_CONFIRM_VALUE = 'RESTORE'

function countNavigationItems(data: unknown): number {
  const items = (data as { navigationItems?: unknown } | null | undefined)?.navigationItems
  return Array.isArray(items) ? items.length : 0
}

/**
 * 默认文件的内容指纹（R79 审计用）：`navigation-default.json` 本身没有版本字段，
 * 用内容的 SHA-256 前 12 位 hex 作版本代理，成功恢复与拒绝都记进审计日志。
 */
function defaultFingerprint(defaultData: unknown): string {
  return createHash('sha256').update(JSON.stringify(defaultData)).digest('hex').slice(0, 12)
}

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

    // 请求体是可选的：空体即 `{}`（dryRun 默认 true，只做预演）。
    // 放在 token 消费之前解析：格式错误的请求不烧掉一次性 token。
    let body: { confirm?: unknown; dryRun?: unknown } = {}
    try {
      const text = await request.text()
      if (text.trim()) {
        const parsed: unknown = JSON.parse(text)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return NextResponse.json(
            { error: '请求体必须是 JSON 对象', code: 'INVALID_BODY' },
            { status: 400 },
          )
        }
        body = parsed as { confirm?: unknown; dryRun?: unknown }
      }
    } catch {
      return NextResponse.json(
        { error: '请求体不是合法 JSON', code: 'INVALID_BODY' },
        { status: 400 },
      )
    }

    // CSRF 第二道防线（R06）：恢复导航是高危写操作（覆盖 navigation.json 并提交
    // GitHub），叠加一次性 token。token 绑定管理员的 canonical 身份，一次一用。
    // 预演同样要 token：它与真恢复走同一条 handler，只靠 dryRun 区分，不值得为
    // 「读多写少」留一个同路径的例外口子（与 R06 的 csrf-token.ts 口径一致）。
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

    // dryRun 默认 true（R79）：只传 confirm 不传 dryRun 时仍只做预演，不写盘。
    // 显式 dryRun:false 才进入真恢复；query 的 ?dryRun=false 同样接受。
    const queryDryRun = url.searchParams.get('dryRun')
    const dryRunFlag = body.dryRun ?? (queryDryRun === 'false' ? false : queryDryRun === 'true' ? true : undefined)
    const dryRun = dryRunFlag !== false

    // 真恢复要求显式确认（R79）：缺失或值不对一律 400，token 已消费，不写盘。
    if (!dryRun && body.confirm !== RESTORE_CONFIRM_VALUE) {
      return NextResponse.json(
        {
          error: '真恢复需要显式确认字段 confirm: "RESTORE"',
          code: 'CONFIRM_REQUIRED',
          dryRun: false,
        },
        { status: 400 },
      )
    }

    // 检查默认数据文件是否存在
    let defaultData: unknown
    try {
      defaultData = await getFileContent('src/navsphere/content/navigation-default.json')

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

    const defaultCount = countNavigationItems(defaultData)
    const sha = defaultFingerprint(defaultData)

    // 缩水守卫（R79）：读 live 文件计数比较。live 文件读不到（404）时按 0 条计，
    // 守卫天然通过——没有可被抹掉的 live 数据；其他读取失败按 500 走，不静默放行。
    let liveCount = 0
    try {
      const liveData = await getFileContent('src/navsphere/content/navigation.json')
      liveCount = countNavigationItems(liveData)
    } catch (liveError) {
      if ((liveError as Error).message.includes('404') || (liveError as Error).message.includes('not found')) {
        liveCount = 0
      } else {
        throw liveError
      }
    }

    const minAllowed = Math.ceil(liveCount * RESTORE_SHRINK_MIN_RATIO)
    const shrinkPassed = defaultCount >= minAllowed

    // 预演（dryRun 默认 true）：只返回「将覆盖 liveCount → defaultCount」的预演，
    // 不写盘；守卫不通过时同样返回预演，但标明 allowed:false 与拒绝原因，
    // 让调用方在真恢复前就知道会被拒。
    if (dryRun) {
      return NextResponse.json({
        ok: true,
        dryRun: true,
        liveCount,
        defaultCount,
        minAllowed,
        defaultSha256: sha,
        allowed: shrinkPassed,
        shrinkGuard: { ratio: RESTORE_SHRINK_MIN_RATIO, passed: shrinkPassed, minAllowed },
        message: shrinkPassed
          ? `预演：将用默认数据（${defaultCount} 条）覆盖 live 导航（${liveCount} 条），未写入`
          : `预演：默认数据（${defaultCount} 条）低于 live 导航（${liveCount} 条）的 90%（至少 ${minAllowed} 条），真恢复将被拒绝`,
      })
    }

    // 缩水守卫（R79）：低于阈值直接 409 拒绝并记审计，不写盘。
    if (!shrinkPassed) {
      console.warn(
        `[audit] navigation:restore:rejected actor=${identity ?? 'unknown'} reason=shrink-guard ` +
          `liveCount=${liveCount} defaultCount=${defaultCount} minAllowed=${minAllowed} defaultSha256=${sha}`,
      )
      return NextResponse.json(
        {
          error: `默认数据（${defaultCount} 条）低于 live 导航（${liveCount} 条）的 90%（至少 ${minAllowed} 条），拒绝恢复`,
          code: 'NAVIGATION_RESTORE_SHRINK_REJECTED',
          liveCount,
          defaultCount,
          minAllowed,
          defaultSha256: sha,
        },
        { status: 409 },
      )
    }

    // 将默认数据写入到navigation.json
    await commitFile(
      'src/navsphere/content/navigation.json',
      JSON.stringify(defaultData, null, 2),
      'Restore navigation data to default',
      authCheck.githubToken || undefined
    )

    // 成功恢复记审计（R79）：overlay 侧无 apps/api 的 ctx.repo.audit 存储，
    // 审计记录为结构化服务端日志行，与本路由既有的 console.error 失败日志同口径。
    console.info(
      `[audit] navigation:restore actor=${identity ?? 'unknown'} result=restored ` +
        `liveCount=${liveCount} defaultCount=${defaultCount} defaultSha256=${sha}`,
    )

    return NextResponse.json({
      ok: true,
      dryRun: false,
      liveCount,
      defaultCount,
      defaultSha256: sha,
    })
  } catch (error) {
    console.error('Failed to restore navigation data:', error)
    return NextResponse.json(
      {
        error: 'Failed to restore navigation data',
        details: (error as Error).message
      },
      { status: 500 }
    )
  }
}
