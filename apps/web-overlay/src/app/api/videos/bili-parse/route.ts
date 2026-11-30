import { NextRequest, NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { resolveBilibiliHdStream, type BilibiliHdParseInput } from '@/lib/video-bilibili-hd-parser'
import {
  envPositiveInt,
  GLOBAL_BUDGET_KEY,
  resolveRateLimitKey,
  StreamBudget,
} from '@/lib/stream-budget'

export const dynamic = 'force-dynamic'

/**
 * 出站预算（与 /api/videos/bili-stream 同一套原语）。
 *
 * 这是一条**匿名可访问的出站通道**（GET）：一次解析最多顺序打 6 个上游
 * （星之阁 / 米人 / B 站 WBI / 免登录 / PC / Android）。没有闸门时，任何人
 * 都能把本站当免费解析代理，而**出口 IP 被目标站拉黑的是我们**——
 * 真实用户随后看到的是「全都解析失败」。
 * 并发额度同时也在保护进程：每个在飞的解析都占着一个 Node 连接与上游配额。
 *
 * POST 自 W4-04 起只认管理员（与同目录 resolve/history/seo-index/harvest
 * 一致）：请求体里能带调用方自己的 B 站 `access_key`，而那等同于登录态——
 * 匿名通道代传他人凭据去第三方解析站，是凭据外泄与滥用两头风险。匿名播放
 * 不走 POST，改走无凭据的 GET（播放器见 `video-bilibili-hd-player.tsx`）。
 */
const PARSE_BUDGET = new StreamBudget({
  maxConcurrent: envPositiveInt('NAVHUB_BILI_PARSE_MAX_CONCURRENT', 8),
  maxPerWindow: envPositiveInt(
    'NAVHUB_BILI_PARSE_MAX_PER_MIN',
    // 测试进程放宽，避免同套件用例互吃额度（要测拒绝分支时显式用环境变量收紧）
    // W4-04 收紧：12 → 8/分钟/调用方（POST 收归管理员后，匿名滥用只剩 GET 一路）
    process.env.NODE_ENV === 'test' ? 10_000 : 8
  ),
  windowMs: 60_000,
})
/**
 * 全局兜底预算（升级方案 P1-7）：x-forwarded-for 可伪造——直连部署时换头
 * 就能绕过按调用方的窗口额度，这份进程级总闸门伪造不掉。按调用方的分桶
 * 保留为体验层（正常用户互不牵连），滥用防护以全局预算为准。
 */
const GLOBAL_PARSE_BUDGET = new StreamBudget({
  maxConcurrent: envPositiveInt('NAVHUB_BILI_PARSE_GLOBAL_MAX_CONCURRENT', 16),
  maxPerWindow: envPositiveInt(
    'NAVHUB_BILI_PARSE_GLOBAL_MAX_PER_MIN',
    // W4-04 收紧：240 → 120/分钟/进程（与按调用方额度同比例收）
    process.env.NODE_ENV === 'test' ? 10_000 : 120
  ),
  windowMs: 60_000,
})

/** 先按调用方取槽，再吃全局兜底额度；全局拒绝时归还调用方槽位（不漏还） */
function acquireParseBudget(request: NextRequest): 'rate_limited' | 'saturated' | null {
  const perCaller = PARSE_BUDGET.tryAcquire(resolveRateLimitKey(request.headers))
  if (perCaller) return perCaller
  const global = GLOBAL_PARSE_BUDGET.tryAcquire(GLOBAL_BUDGET_KEY)
  if (global) {
    PARSE_BUDGET.release()
    return global
  }
  return null
}

function denied(denial: 'rate_limited' | 'saturated'): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      code: denial,
      error:
        denial === 'rate_limited'
          ? 'B 站解析请求过于频繁，请稍后再试'
          : '同时进行的解析已满，请稍后再试',
    },
    { status: denial === 'rate_limited' ? 429 : 503, headers: { 'Retry-After': '10' } },
  )
}

function parsePositiveInt(val: unknown, fallback: number = 1): number {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 1) {
    return Math.floor(val)
  }
  if (typeof val === 'string' && val.trim()) {
    const parsed = Number.parseInt(val.trim(), 10)
    if (Number.isFinite(parsed) && parsed >= 1) {
      return parsed
    }
  }
  return fallback
}

/**
 * GET /api/videos/bili-parse?bvid=BV1MmUSB5Efw&p=1
 *
 * **不接受 access_key**：URL 会留在浏览器历史、反代与服务端访问日志、
 * 以及任何一层的错误上报里。B 站登录凭据只能走 POST body（见下）。
 */
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  if (searchParams.has('access_key') || searchParams.has('accessKey')) {
    return NextResponse.json(
      {
        ok: false,
        code: 'credential_in_query',
        error: 'access_key 不再通过 URL 传递（会留在访问日志与浏览器历史里），请改用 POST /api/videos/bili-parse 的请求体',
      },
      { status: 400 },
    )
  }

  const denial = acquireParseBudget(request)
  if (denial) return denied(denial)

  try {
    const url = searchParams.get('url') || undefined
    const bvid = searchParams.get('bvid') || undefined
    const aid = searchParams.get('aid') || undefined
    const cid = searchParams.get('cid') || undefined
    const p = parsePositiveInt(searchParams.get('p'), 1)
    const preferredEngine = (searchParams.get('engine') || searchParams.get('preferredEngine') || undefined) as any
    const forceRefresh = searchParams.get('refresh') === '1' || searchParams.get('forceRefresh') === 'true'

    if (!url && !bvid && !aid) {
      return NextResponse.json(
        { ok: false, code: 'missing_target', error: '请提供有效的 B 站视频参数（bvid、aid 或 url）' },
        { status: 400 }
      )
    }

    const result = await resolveBilibiliHdStream({
      url,
      bvid,
      aid,
      cid,
      p,
      preferredEngine,
      forceRefresh,
    })

    return NextResponse.json(result, {
      status: 200,
      headers: {
        // 解析结果按「真正出站的凭据档」分桶，但响应仍可能被不同调用方共享：
        // 只要调用方带了 key 就一律 no-store。GET 现在收不到 key，保留判据是
        // 防止将来有人又把它塞回 query。
        'Cache-Control': result.ok ? 'private, max-age=300, stale-while-revalidate=300' : 'no-store',
      },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'B 站高清视频解析失败'
    return NextResponse.json(
      { ok: false, code: 'parse_failed', error: message },
      { status: 400 }
    )
  } finally {
    PARSE_BUDGET.release()
    GLOBAL_PARSE_BUDGET.release()
  }
}

/**
 * POST /api/videos/bili-parse — 仅管理员（W4-04）。
 * Body: { url?: string, bvid?: string, aid?: string, cid?: string, p?: number, accessKey?: string, forceRefresh?: boolean }
 *
 * `accessKey` 走请求体。注意：**默认不会把它交给第三方解析站**
 * （`resolveOutboundAccessKey`），需要部署显式 `NAVHUB_BILI_FORWARD_USER_KEY=1`；
 * 被拦下时结果带 `accessKeyIgnored: true`，界面据此如实提示。
 *
 * 凭据处置（W4-04）：`accessKey` 只活在本次请求的 `input` 对象里，用完在
 * `finally` 置空；本路由不打任何含 body 的日志；上游错误信息里万一夹带了
 * 凭据原文（例如含 `access_key=` 的出站 URL），回客户端前先脱敏。
 */
export async function POST(request: NextRequest) {
  // 鉴权先于预算：匿名请求直接 401，不消耗也不占用任何解析额度。
  const authCheck = await verifyAdminSession()
  if (!authCheck.ok) {
    return NextResponse.json(
      {
        ok: false,
        code: authCheck.status === 401 ? 'unauthorized' : 'forbidden',
        error: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作',
      },
      { status: authCheck.status },
    )
  }

  const denial = acquireParseBudget(request)
  if (denial) return denied(denial)

  // 本次请求的凭据原文只存这里，finally 里置空；catch 里回给客户端的
  // 错误信息先过一遍脱敏，`access_key` 原文与 URL 编码形态都不得外泄。
  let accessKey: string | undefined
  let input: BilibiliHdParseInput | undefined
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
    accessKey =
      typeof body.access_key === 'string'
        ? body.access_key
        : typeof body.accessKey === 'string'
          ? body.accessKey
          : undefined
    input = {
      url: typeof body.url === 'string' ? body.url : undefined,
      bvid: typeof body.bvid === 'string' ? body.bvid : undefined,
      aid: typeof body.aid === 'string' || typeof body.aid === 'number' ? body.aid : undefined,
      cid: typeof body.cid === 'string' || typeof body.cid === 'number' ? body.cid : undefined,
      p: parsePositiveInt(body.p, 1),
      accessKey,
      preferredEngine:
        typeof body.preferredEngine === 'string'
          ? (body.preferredEngine as any)
          : typeof body.engine === 'string'
            ? (body.engine as any)
            : undefined,
      forceRefresh: Boolean(body.forceRefresh),
    }

    if (!input.url && !input.bvid && !input.aid) {
      return NextResponse.json(
        { ok: false, code: 'missing_target', error: '请提供有效的 B 站视频参数（bvid、aid 或 url）' },
        { status: 400 }
      )
    }

    const result = await resolveBilibiliHdStream(input)
    return NextResponse.json(result, {
      status: 200,
      // 带凭据的请求（以及结果被缓存分桶共享的场合）绝不进任何共享缓存
      headers: {
        'Cache-Control':
          result.ok && !input.accessKey ? 'private, max-age=300, stale-while-revalidate=300' : 'no-store',
      },
    })
  } catch (err) {
    let message = err instanceof Error ? err.message : 'B 站高清视频解析失败'
    if (accessKey) {
      message = message
        .split(accessKey)
        .join('[已脱敏]')
        .split(encodeURIComponent(accessKey))
        .join('[已脱敏]')
    }
    return NextResponse.json(
      { ok: false, code: 'parse_failed', error: message },
      { status: 400 }
    )
  } finally {
    // 用完即弃：请求级对象上的凭据引用清掉，不留在内存里等 GC 以外的人翻
    if (input) input.accessKey = undefined
    accessKey = undefined
    PARSE_BUDGET.release()
    GLOBAL_PARSE_BUDGET.release()
  }
}
