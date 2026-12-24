import { NextResponse, type NextRequest } from 'next/server'
import { hubBaseUrl } from '@/lib/hub-base-url'
import { revalidateTag } from 'next/cache'
import { verifyAdminSession } from '@/lib/auth'
import { readServerSession } from '@/lib/auth-server-session'
import { readRequestSessionGovernance } from '@/lib/session-governance'
import { canonicalUserId } from '@/lib/me-identity'
import { HUB_CACHE_TAG, shouldInvalidateAfter } from '@/lib/server/hub-cache'
import { hubSessionRevoked } from '@/lib/server/hub'
import {
  ANON_COOKIE,
  encodeAnonCookie,
  resolveHubIdentity,
} from '@/lib/hub-identity-guard'
import {
  FORWARD_REQUEST_HEADERS,
  MAX_UPSTREAM_RESPONSE_BYTES,
  UpstreamBodyTooLargeError,
  checkWriteOrigin,
  createDeadline,
  decodeBody,
  isHubStreamingPath,
  isNullBodyStatus,
  isStreamingContentType,
  isTextContentType,
  isWriteMethod,
  limitResponseStream,
  pickResponseHeaders,
  readBodyLimited,
  sanitizeForwardedFor,
  trustedOriginsFromEnv,
  upstreamTimeoutMs,
} from '@/lib/hub-proxy'
import { CSRF_TOKEN_HEADER, consumeCsrfToken, requiresCsrfToken } from '@/lib/csrf-token'
import { hubIdentitySecret, identityFromRequest, identitySignatureHeaders, signIdentity } from '@/lib/identity-signature'
import {
  buildPinnedHubUrl,
  guardedFetch,
  hubGuardOptions,
  SsrfBlockedError,
} from '@/lib/ssrf-guard'
import { decideHubRequest } from '@/lib/hub-route-policy'

/**
 * /api/hub/* 代理：把请求转发到 NavHub 中枢。
 *
 * 为什么用路由而不是 next.config.js 的 rewrite：
 *   rewrite 的目标地址在**构建期**求值并固化——改了中枢地址必须重新构建前端。
 *   本路由在**运行时**读 NAVHUB_STORAGE_BASE_URL，中枢换地址只需重启前端进程。
 *   （Docker 里该变量由 compose 注入，构建与运行一致；本地开发指向 localhost:8787。）
 *
 * 与浏览器通信走同源相对路径，因此没有 CORS 问题，
 * 也兼容 docker 内部主机名（api:8787 浏览器解析不了，但服务端能）。
 *
 * HTTP 语义（超时 / 缓存头 / 空体状态码）的判定在 @/lib/hub-proxy，那里有单测。
 */

const HUB_BASE = hubBaseUrl()

/** body 上限 ~1MB，防止代理被大体拖死 */
const MAX_BODY_BYTES = 1024 * 1024

/**
 * 冷备恢复的专用上限（16MB）。
 *
 * 1MB 是给普通接口的护栏，但恢复包天然很大：实测约 **187 字节/站**，1MB 只够
 * 约 5,400 条。而页面在「预演算出 >5000 条」时才转后台任务——也就是说
 * **大包在到达中枢之前就被这里拒了**，异步恢复这条路在界面上几乎走不到
 * （用户只会看到一个 413「请求体过大」）。
 * 16MB 覆盖中枢声明的 5 万条上限（实测 50,000 条约 9.27MB）并留余量。
 * 只对恢复路径放宽：其余接口仍按 1MB 守着。
 */
const RESTORE_MAX_BODY_BYTES = 16 * 1024 * 1024

/**
 * GET /api/hub/search 进程内短时缓存（20s，与 #613 的 /api/search 缓存同口径）。
 * 为什么加在代理层：搜索面板实际请求 /api/hub/search（hubUrl 剥 /api 前缀
 * 再拼 /api/hub），#613 只缓存了 /api/search，面板根本不经过那条路由——
 * 线上实测面板首查 2–7s（hub tookMs 多数 <800ms，差值在 web→hub 链路
 * 每请求 DNS+新建 TCP）。缓存只救 20s 内重复/热门词，首查仍吃链路抖动，
 * 根治（keep-alive 分池）涉及 SSRF 钉扎语义另单评审。
 * 键含裁决后身份 + 完整查询串：代理转发身份头，个性化结果不能跨身份串话。
 * 只缓存上游 200 文本体；命中经 finish() 返回保留 anon cookie 下发。
 */
const SEARCH_CACHE_TTL_MS = 20_000
const SEARCH_CACHE_MAX = 200
const searchResponseCache = new Map<
  string,
  { expiresAt: number; text: string; headers: Record<string, string> }
>()

function searchCacheGet(key: string) {
  const hit = searchResponseCache.get(key)
  if (!hit) return null
  if (hit.expiresAt <= Date.now()) {
    searchResponseCache.delete(key)
    return null
  }
  return hit
}

function searchCacheSet(key: string, text: string, headers: Record<string, string>) {
  if (searchResponseCache.size >= SEARCH_CACHE_MAX) {
    const oldest = searchResponseCache.keys().next().value
    if (oldest !== undefined) searchResponseCache.delete(oldest)
  }
  searchResponseCache.set(key, { expiresAt: Date.now() + SEARCH_CACHE_TTL_MS, text, headers })
}

// 按路径取请求体上限：冷备恢复用大上限，其余用默认上限
function bodyLimitFor(cleanPath: string[]): number {
  return cleanPath[0] === 'backup' && cleanPath[1] === 'restore' ? RESTORE_MAX_BODY_BYTES : MAX_BODY_BYTES
}

// 按网关策略表转发请求到中枢：未登记拒绝，非公开路径验管理员会话
async function forward(request: NextRequest, path: string[]): Promise<Response> {
  const url = new URL(request.url)
  const cleanPath = path[0] === 'api' ? path.slice(1) : path
  const method = request.method.toUpperCase()
  const normalizedBase = HUB_BASE.endsWith('/api') ? HUB_BASE.slice(0, -4) : HUB_BASE

  // CSRF 第一道防线（R06）：写请求先验来源，再做能力判决与会话核对。
  // 同源/可信源/无信号（非浏览器客户端）放行；跨站来源 403，且不继续向下
  // 触碰会话核对（避免把会话核对行为泄漏给跨站调用方）。
  if (isWriteMethod(method)) {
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
  }

  // 能力判决（安全边界）：此前只护住 /admin/*，其余路径在枢纽「开放模式」
  // （匿名=全量 scope）下可被匿名直达——实测可下载全站备份、读 Token 名册、
  // 执行 VACUUM 与批量写入。策略表来自枢纽自己的 config.scope 声明：
  // public 放行，read/write/admin 一律要求管理员会话，清单外默认拒绝。
  // 见 lib/hub-route-policy.ts 与 test/hub-route-policy.test.ts。
  const policy = decideHubRequest(cleanPath, method)
  if (policy.access === 'deny') {
    return NextResponse.json(
      { error: '接口未在网关策略中登记，已拒绝', code: 'HUB_ROUTE_UNCLASSIFIED', detail: policy.reason },
      { status: 403, headers: { 'cache-control': 'no-store' } },
    )
  }
  let adminGate: Awaited<ReturnType<typeof verifyAdminSession>> | null = null
  if (policy.access === 'admin') {
    adminGate = await verifyAdminSession()
    if (!adminGate.ok) {
      return NextResponse.json(
        { error: adminGate.error ?? '需要管理员身份', code: 'HUB_ROUTE_FORBIDDEN' },
        { status: adminGate.status ?? 403, headers: { 'cache-control': 'no-store' } },
      )
    }
  }

  const headers: Record<string, string> = { Accept: 'application/json' }
  for (const h of FORWARD_REQUEST_HEADERS) {
    const v = request.headers.get(h)
    if (v) headers[h] = v
  }

  // 会话信任委托：客户端未显式携带 Authorization 时，复用或校验是否存在合法管理员会话。
  // 同一请求内只调用一次 verifyAdminSession，避免重复扇出到中枢 sessions/check。
  //
  // 公开路由也要委托：中枢的公开接口里存在「管理员参数」——
  // `GET /api/collections?all=1` 在 scope:public 上另判 isAdminScope，
  // 只按 policy.access 决定是否注入时，后台专题页拿到的永远是
  // 「查看全部含草稿专题需要管理员权限」。为免给匿名访客白付一次
  // 会话校验，这里只在请求确实带了会话 cookie 时才尝试委托。
  const carriesSessionCookie = /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token[=.]/.test(
    request.headers.get('cookie') ?? '',
  )
  if (!headers['authorization'] && (policy.access !== 'public' || carriesSessionCookie)) {
    try {
      if (adminGate === null) {
        adminGate = await verifyAdminSession()
      }
      if (adminGate.ok) {
        // 只用「专用的上游凭据」委派，绝不回落到会话签名密钥。
        // NAVHUB_SESSION_SECRET / AUTH_SECRET 是签名/加密会话用的密钥，
        // 一旦被当作中枢管理凭据复用，泄漏即等价于管理员直达中枢。
        const delegated =
          process.env.NAVHUB_ADMIN_TOKEN ||
          process.env.NAVHUB_BOOTSTRAP_TOKEN ||
          process.env.NAVHUB_STORAGE_TOKEN
        if (delegated) {
          headers['authorization'] = 'Bearer ' + delegated
        }
      }
    } catch {
      // 匿名访客或校验异常时不注入任何凭据，保持严格安全边界
    }
  }
  // 透传客户端 IP：中枢的限流按 req.ip 分桶，若不传，所有访客共享同一个桶
  // （投稿 5 次/小时后，第 6 位访客就被 429 挡住）。
  // 前提：前端前面有反向代理（nginx/caddy/traefik）写入 X-Forwarded-For；
  // Next 15 已移除 NextRequest.ip，路由处理器拿不到 socket IP，
  // 因此无 XFF 时只能退回"中枢看到的对端地址"（= 前端进程，仍是共享桶）。
  // 中枢需 trustProxy 才会读取该头（默认关，经代理部署时设 NAVHUB_TRUST_PROXY=1 开启）。
  const xff = sanitizeForwardedFor(request.headers.get('x-forwarded-for'))
  if (xff) headers['x-forwarded-for'] = xff

  const hasBody = method !== 'GET' && method !== 'HEAD'
  // 请求体在读取过程中按字节计量，不能先完整缓冲再判上限。
  const bodyLimit = bodyLimitFor(cleanPath)
  let rawBody: string | undefined
  if (hasBody) {
    try {
      rawBody = decodeBody(await readBodyLimited(request.body, bodyLimit, request.headers))
    } catch (error) {
      if (error instanceof UpstreamBodyTooLargeError) {
        return NextResponse.json(
          { error: `请求体过大（上限 ${Math.round(bodyLimit / 1024 / 1024)}MB）` },
          { status: 413, headers: { 'cache-control': 'no-store' } },
        )
      }
      throw error
    }
  }
  const hasValidBody = hasBody && typeof rawBody === 'string' && rawBody.trim().length > 0
  const body = hasValidBody ? rawBody : undefined

  if (hasValidBody) {
    if (!headers['content-type']) headers['content-type'] = 'application/json'
  } else {
    delete headers['content-type']
  }

  // 身份裁决：**会话优先**。签名只证明"代理见过这个字符串"，不证明调用方拥有它
  // ——不收敛的话，任何登录用户改一个 anonId 参数就能读写他人数据（见
  // @/lib/hub-identity-guard 的注释与单测）。规则：
  //   有会话 → 用会话派生身份，覆盖并剥离客户端自称的一切身份头；
  //   无会话 → 只允许 anon-* 匿名身份；自称 github:xxx 等一律 403（无密钥部署同样生效）。
  const identitySecret = hubIdentitySecret()
  const claimed = identityFromRequest(url, hasValidBody ? rawBody : undefined, request.headers)

  let sessionIdentity: string | null = null
  let sessionError: string | null = null
  // R07：sessions/check 不可用（返回 null 或抛错）的标记。置位时已登录请求一律 401，
  // 含 public 路由——与「会话无法校验/已吊销」的降级匿名分流，不能混用同一个 flag。
  let sessionCheckUnavailable = false
  try {
    // 若前面 verifyAdminSession() 已在本次请求内完成会话与吊销核对且返回了 session，直接复用，
    // 避免同一请求内再额外打 2 次 auth()/sessions/check。
    const prechecked = adminGate?.ok && 'session' in adminGate && adminGate.session
      ? (adminGate as { session: { user?: { id?: string; provider?: string } }; user?: { id?: string; provider?: string } })
      : null
    if (prechecked) {
      sessionIdentity = canonicalUserId(prechecked.user ?? prechecked.session?.user) ?? null
    } else {
      const session = await readServerSession()
      const user = session?.user as { id?: string; provider?: string } | undefined
      sessionIdentity = canonicalUserId(user) ?? null
      // 吊销检查（P0-2 + R07）：
      //   - 核对不可用（revoked === null）：已登录请求一律 401（全部路由含 public）。
      //     R07 修复：此前未配身份密钥时仅记 warn 就继续 fail-open，且 public 路由
      //     上核对不可用也只降级匿名；现在不论密钥是否配置、路由是否公开，无法核验
      //     的已登录请求一律拒绝——被踢出的会话不能再以「匿名降级」为掩护继续走。
      //   - 已确认吊销（revoked === true）：public 路由清除身份后按匿名处理并记审计；
      //     非 public 路由仍 401（见下文 sessionError 的分流）。
      //   - 治理字段缺失（无 sid）：保持旧行为——非 public 401、public 降级匿名。
      //     该分支与 R03 的 sid 写入点问题同源，不在本 lane 扩大口径。
      if (user) {
        const { sid: sessionSid, issuedAt, passwordVersion } = await readRequestSessionGovernance(session)
        if (!sessionSid || !sessionIdentity) {
          sessionIdentity = null
          sessionError = '会话无法校验，请重新登录'
        } else {
          const revoked = await hubSessionRevoked(sessionSid, sessionIdentity, issuedAt, passwordVersion).catch(() => {
            /* 核对异常按不可用处理（与返回 null 同路），由下文 fail-closed。 */
            return null
          })
          if (revoked === true) {
            sessionIdentity = null
            if (policy.access === 'public') {
              // 已确认吊销 + 公开路由：清身份、按匿名处理、记审计（R07）。
              console.warn(
                `[hub-session-audit] revoked session downgraded to anonymous on public route: ${cleanPath.join('/')}`,
              )
            } else {
              sessionError = '会话已被吊销，请重新登录'
            }
          } else if (revoked === null) {
            sessionIdentity = null
            sessionCheckUnavailable = true
            sessionError = '会话无法核验，请重新登录'
            console.warn('[hub-session] sessions/check unavailable, fail-closed for logged-in request')
          }
        }
      }
    }
  } catch {
    // 会话读取失败按匿名处理：宁可按匿名域降级，也不放行会话覆盖
    sessionIdentity = null
  }

  // R07：核对不可用时已登录请求一律 401（含 public 路由）；其余会话错误
  // （已吊销/无法校验）只在非 public 路由上 401，public 路由按匿名降级。
  if (sessionError && (sessionCheckUnavailable || policy.access !== 'public')) {
    return NextResponse.json(
      { error: sessionError },
      { status: 401, headers: { 'cache-control': 'no-store' } },
    )
  }

  const verdict = resolveHubIdentity({ sessionIdentity, claimedIdentity: claimed })

  if (verdict.kind === 'rejected') {
    return NextResponse.json(
      { error: '身份无效：未登录请求只能使用匿名身份（anon- 前缀），不得自称其他账号' },
      { status: 403, headers: { 'cache-control': 'no-store' } },
    )
  }

  // 剥离客户端自带的身份头，只保留裁决后的唯一身份，避免多入口歧义
  delete headers['x-navhub-user-id']
  delete headers['x-user-id']
  delete headers['x-navhub-anon-id']
  delete headers['x-anon-id']

  let resolvedIdentity: string | null = null
  let anonCookie: string | null = null
  if (verdict.kind === 'session') {
    headers['x-navhub-user-id'] = verdict.identity
    resolvedIdentity = verdict.identity
  } else if (verdict.kind === 'anon') {
    headers['x-navhub-anon-id'] = verdict.identity
    resolvedIdentity = verdict.identity
    if (identitySecret) {
      // 匿名绑定 cookie：HttpOnly，合并时校验 body.anonId 与当前浏览器是否一致
      anonCookie = encodeAnonCookie(
        verdict.identity,
        await signIdentity(identitySecret, verdict.identity),
      )
    }
  }

  if (identitySecret && resolvedIdentity) {
    // v3 绑定 user/anon 用途；v1/v2 继续双发以兼容尚未升级的中枢。
    Object.assign(
      headers,
      await identitySignatureHeaders(
        identitySecret,
        resolvedIdentity,
        verdict.kind === 'anon' ? 'x-navhub-anon' : 'x-navhub-identity',
      ),
    )
  }

  // CSRF 第二道防线（R06）：敏感写操作叠加一次性 token。
  // 只对「会话身份」的调用强制：Bearer 凭据调用（服务端自动化）本身就是密钥，
  // 不受浏览器 CSRF 威胁，不在此列；匿名调用到不了这里（敏感路径均为 admin）。
  // 约定：新增变异端点一律不得用 GET（SameSite=Lax 下跨站顶级 GET 会附带 Cookie，
  // <img> 即可触发；本代理只转发已登记的方法，GET 型变异须在策略表层面就拒绝）。
  if (requiresCsrfToken(cleanPath, method) && verdict.kind === 'session') {
    const token = request.headers.get(CSRF_TOKEN_HEADER)
    if (!token || !consumeCsrfToken(token, resolvedIdentity)) {
      return NextResponse.json(
        {
          error: token ? 'CSRF token 无效或已使用，请刷新后重试' : '敏感写操作需要一次性 CSRF token',
          code: token ? 'CSRF_TOKEN_INVALID' : 'CSRF_TOKEN_REQUIRED',
        },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      )
    }
  }

  /** 统一出口：匿名请求附加绑定 cookie（共享设备防串号） */
  const finish = (res: Response): Response => {
    if (!anonCookie) return res
    const h = new Headers(res.headers)
    h.append(
      'set-cookie',
      `${ANON_COOKIE}=${anonCookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000` +
        (process.env.NODE_ENV === 'production' ? '; Secure' : ''),
    )
    return new Response(res.body, { status: res.status, headers: h })
  }

  // 面板搜索短时缓存：身份裁决之后、上游 fetch 之前查（见文件头注释）。
  // 带 Authorization 的请求不进缓存：该头经白名单原样转发中枢，中枢可按
  // token 个性化重排，而缓存键只有裁决身份 + 查询串——不同 Bearer 同身份
  // 会在 20s 内串到彼此的结果。跳过读/写（searchCacheKey 为 null 时
  // 下方 set 同样不执行），不把原始 token 拼进键里留内存。
  const searchCacheKey =
    method === 'GET' &&
    cleanPath.length === 1 &&
    cleanPath[0] === 'search' &&
    !headers['authorization']
      ? `${resolvedIdentity ?? 'anon-none'}\n${url.search}`
      : null
  if (searchCacheKey) {
    const cached = searchCacheGet(searchCacheKey)
    if (cached) {
      return finish(
        new NextResponse(cached.text, {
          status: 200,
          headers: { ...cached.headers, 'x-search-cache': 'HIT' },
        }),
      )
    }
  }

  // 体积上限只在上文按 bodyLimitFor(cleanPath) 判定一次：恢复路径放宽到 16MB，
  // 其余接口 1MB。这里曾再按 1MB 硬判一次，把刚放行的恢复大包又拒掉——
  // 维护体积护栏时务必保持「上限只有一处判定」。

  // 上游必须有上限：卡死的中枢不能把前端请求无限期挂住（SSE 在拿到响应头后解除，见下）
  // method 一并传入：只有 POST /api/ask 走 120 秒，GET /api/ask/status 走默认 30 秒。
  const timeoutMs = upstreamTimeoutMs(undefined, cleanPath, method)
  const deadline = createDeadline(timeoutMs)
  /**
   * 客户端断开也要能掐断上游。`createDeadline` 只认自己的定时器，且 hub-proxy.ts
   * 此刻正被并行会话改（本轮不碰它），所以在这里并一路 `request.signal`：
   * 没有这一路，用户按「停止」之后代理还会把中枢连接白占满整个期限（copilot 是 120 秒）。
   */
  const upstreamSignal = AbortSignal.any([deadline.signal, request.signal])

  try {
    // SSRF 2026-11-25：路径段逐段编码拼进中枢 URL，host 钉死到 HUB_BASE 的 hostname。
    // cleanPath 来自路由 [...path]（用户可控）：'..' 段与 '//' 绝对形式在拼之前就拒，
    // 不再用字符串拼接 + 默认跟随重定向的裸 fetch（中枢一个 302 就能把响应带离 host）。
    // 注意：不用默认 guardedFetch——中枢本就是 localhost:8787/docker 内网主机名，
    // 私网拦截会自断代理；hubGuardOptions 钉死 host+端口并显式放行私网。
    // 放在 try 内：非法路径抛 SsrfBlockedError，由下方 catch 统一转 403。
    const target = buildPinnedHubUrl(normalizedBase, cleanPath, url.search).toString()
    const { response: upstream } = await guardedFetch(
      target,
      {
        ...hubGuardOptions(normalizedBase),
        timeoutMs,
        // 内层计时器只覆盖响应头等待：SSE 长连接（ask/copilot/stats/jobs）
        // 头到后还要推流数分钟，内层总超时会在 timeoutMs 到点掐断推流，
        // 与 hub-proxy.ts「SSE 拿到响应头后必须解除定时器」契约矛盾——
        // 此前只 clear 外层 deadline，内层这一路漏了。非流式响应的总超时
        // 不因此放宽：外层 deadline signal 在 finally 前一直有效，慢体
        // 到点仍被 upstreamSignal abort；流式才在下方 clear 外层。
        headerTimeoutOnly: true,
        // SSE 长流走独立连接池（2026-12-24）：事前按路径段白名单标记，
        // 长流占满流式池也不饿死普通中枢请求。见 isHubStreamingPath。
        hubStreamingPool: isHubStreamingPath(cleanPath, method),
        // 备份下载走流式透传、不进内存；上限只拦声明长度，512MB 覆盖全量备份体量。
        maxBytes: 512 * 1024 * 1024,
        signal: upstreamSignal,
      },
      {
        method,
        headers,
        body,
        cache: 'no-store',
      },
    )

    // 写成功即失效中枢取数的 Data Cache。为什么需要：hubGet 的收录面取数带
    // revalidate=60，收藏/审核/投稿/安装之后，公开页面最多还会按窗口继续展示旧数据。
    // 为什么包在自己的 try 里：下面的外层 catch 会把异常写成 502/504，
    // 而写请求已经在上面成功落地——缓存层异常不能把「成功」谎报成「上游故障」。
    // 最坏代价只是再吃一个 revalidate 窗口的旧数据，比让客户端重试一次已成功的写轻。
    if (shouldInvalidateAfter(method, upstream.status)) {
      try {
        revalidateTag(HUB_CACHE_TAG, 'max')
      } catch (err) {
        console.warn('[hub proxy] revalidateTag failed:', err)
      }
    }
    const contentType = upstream.headers.get('content-type') ?? 'application/json'
    // 流式响应透传（如 SSE 实时推流）：不可调用 .text() 阻塞缓冲，直接透传 body 流
    if (isStreamingContentType(contentType)) {
      // 长连接：立刻解除定时器，否则推流会在超时后被 abort 掐断
      deadline.clear()
      return finish(
        new Response(limitResponseStream(upstream.body, MAX_UPSTREAM_RESPONSE_BYTES, upstream.headers), {
          status: upstream.status,
          headers: {
            ...pickResponseHeaders(upstream.headers),
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            'connection': 'keep-alive',
            'x-accel-buffering': 'no',
          },
        }),
      )
    }

    const responseHeaders = pickResponseHeaders(upstream.headers)

    // 304/204/205 按 HTTP 规定不能带 body：给 '{}' 会直接抛 TypeError
    if (isNullBodyStatus(upstream.status)) {
      return finish(new NextResponse(null, { status: upstream.status, headers: responseHeaders }))
    }

    // 二进制响应按字节透传：走 .text() 会按 UTF-8 解码把内容解码坏
    if (!isTextContentType(contentType)) {
      const bytes = await readBodyLimited(upstream.body, MAX_UPSTREAM_RESPONSE_BYTES, upstream.headers)
      return finish(
        new Response(bytes as BodyInit, { status: upstream.status, headers: responseHeaders }),
      )
    }

    const bytes = await readBodyLimited(upstream.body, MAX_UPSTREAM_RESPONSE_BYTES, upstream.headers)
    const text = decodeBody(bytes)
    if (searchCacheKey && upstream.status === 200 && text) {
      searchCacheSet(searchCacheKey, text, { ...responseHeaders })
      responseHeaders['x-search-cache'] = 'MISS'
    }
    // 中枢返回空体时给 {}，避免前端 JSON.parse 炸裂
    return finish(new NextResponse(text || '{}', { status: upstream.status, headers: responseHeaders }))
  } catch (error) {
    // SSRF 2026-11-25：非法路径段或重定向逃离钉死的 host——不是上游故障，403 明说。
    if (error instanceof SsrfBlockedError) {
      return finish(
        NextResponse.json(
          { error: '上游重定向目标不在允许范围内', code: 'hub_upstream_redirect_blocked' },
          { status: 403, headers: { 'cache-control': 'no-store' } },
        ),
      )
    }
    if (error instanceof UpstreamBodyTooLargeError) {
      return finish(
        NextResponse.json(
          { error: '中枢响应体超过代理上限', code: 'hub_upstream_too_large', retryable: false },
          { status: 502, headers: { 'cache-control': 'no-store' } },
        ),
      )
    }
    /**
     * 三态分不开就会说谎：合并信号后 `deadline.signal.aborted` 不再等价于「等到期限」——
     * 用户按「停止」也会走到这里，此前一律记成 504 + console.error，
     * 等于把一次正常取消写成一条上游故障。
     */
    const clientGone = request.signal.aborted
    if (clientGone) {
      console.info('[hub proxy] client closed before upstream answered:', cleanPath.join('/'))
      // 已经没有人接收这个响应体，不再拼 JSON，也不走 finish()（没有 cookie 要补的人）
      return new NextResponse(null, { status: 499, headers: { 'cache-control': 'no-store' } })
    }
    const timedOut = deadline.signal.aborted
    // 超时与"中枢没起来"要能分辨：前者是 504（外部依赖慢），后者是 502（连不上）
    console.error('[hub proxy] upstream ' + (timedOut ? 'timeout' : 'unavailable') + ':', error)
    return finish(
      NextResponse.json(
        {
          error: timedOut
            ? // 说清楚是「代理等到 120 秒主动掐断」而不是「中枢无响应」：
              // 前者告诉用户这次确实算了很久、可以重试，后者会把慢说成坏。
              `58q8中枢响应超时（代理等待 ${Math.round(timeoutMs / 1000)} 秒后中断，不是中枢坏了）`
            : '58q8中枢不可用',
          code: timedOut ? 'hub_upstream_timeout' : 'hub_upstream_unavailable',
          retryable: true,
          timeoutMs,
        },
        { status: timedOut ? 504 : 502, headers: { 'cache-control': 'no-store' } },
      ),
    )
  } finally {
    deadline.clear()
  }
}

type Ctx = { params: Promise<{ path: string[] }> }

/**
 * GET /api/hub/…：转发到中枢（见 forward）。
 */
export async function GET(request: NextRequest, ctx: Ctx) {
  return forward(request, (await ctx.params).path)
}
/**
 * POST /api/hub/…：转发到中枢（见 forward）。
 */
export async function POST(request: NextRequest, ctx: Ctx) {
  return forward(request, (await ctx.params).path)
}
/**
 * PUT /api/hub/…：转发到中枢（见 forward）。
 */
export async function PUT(request: NextRequest, ctx: Ctx) {
  return forward(request, (await ctx.params).path)
}
/**
 * PATCH /api/hub/…：转发到中枢（见 forward）。
 */
export async function PATCH(request: NextRequest, ctx: Ctx) {
  return forward(request, (await ctx.params).path)
}
/**
 * DELETE /api/hub/…：转发到中枢（见 forward）。
 */
export async function DELETE(request: NextRequest, ctx: Ctx) {
  return forward(request, (await ctx.params).path)
}
