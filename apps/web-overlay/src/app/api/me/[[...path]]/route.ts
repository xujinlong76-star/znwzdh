import { NextResponse, type NextRequest } from 'next/server'
import { readServerSession } from '@/lib/auth-server-session'
import { readRequestSessionGovernance } from '@/lib/session-governance'
import { hubIdentitySecret, identitySignatureHeaders, signIdentity } from '@/lib/identity-signature'
import { CSRF_TOKEN_HEADER, consumeCsrfToken } from '@/lib/csrf-token'
import { buildPinnedHubUrl, guardedFetch, hubGuardOptions, SsrfBlockedError } from '@/lib/ssrf-guard'
import { ANON_COOKIE, parseAnonCookie } from '@/lib/hub-identity-guard'
import { canonicalUserId, isAnonId } from '@/lib/me-identity'
import {
  MAX_UPSTREAM_RESPONSE_BYTES,
  UpstreamBodyTooLargeError,
  decodeBody,
  readBodyLimited,
} from '@/lib/hub-proxy'

/**
 * 用户中心 BFF：/api/me 与 /api/me/*
 *
 * 为什么用可选 catch-all（[[...path]]）：概览页请求的正是 `/api/me` 本身，
 * 必选 catch-all（[...path]）只匹配 `/api/me/` 之后还有段落的路径，
 * 会让 `/api/me` 直接落到 404 —— 页面永远停在「用户中心加载失败」。
 *
 * 为什么需要这一层：中枢（Fastify）不持有 NextAuth 会话，无法自己判断「当前是谁」。
 * 这里在服务端读取会话，派生 canonical identity，再带 HMAC 签名转发给中枢。
 *
 * 安全约束：
 *  - 客户端传入的 `x-navhub-user-id` / 签名头一律不转发（避免伪造）；
 *  - anonId 合并额外要求 `x-navhub-anon-signature`（证明对匿名身份的所有权）；
 *  - 中枢 `/api/me` 只信任这里注入的签名身份。
 */
const HUB_BASE = (
  process.env.NAVHUB_STORAGE_BASE_URL ??
  (process.env.NAVHUB_API_URL ?? process.env.NEXT_PUBLIC_API_URL) ??
  'http://localhost:8787'
).replace(/\/+$/, '')

const TIMEOUT_MS = 15_000
const INTERNAL_TOKEN = (process.env.NAVHUB_INTERNAL_TOKEN ?? '').trim()
/** 会话核对连续失败计数（P0-2）：任何已登录请求核对失败都 fail-closed。 */
let sessionCheckFailStreak = 0
/** body 上限 ~1MB，防止代理被超大请求体耗尽进程内存 */
const MAX_BODY_BYTES = 1024 * 1024

/** 服务间调用凭据：鉴权模式下 /api/users/sync 及无签名密钥时的 /api/me 需要 Bearer token */
/** 恒定时间字符串比较（MAC 校验用，避免逐字节提前退出泄漏前缀信息） */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function serviceToken(): string | undefined {
  return (
    process.env.NAVHUB_ADMIN_TOKEN ||
    process.env.NAVHUB_BOOTSTRAP_TOKEN ||
    process.env.NAVHUB_STORAGE_TOKEN ||
    undefined
  )
}

type Ctx = { params: Promise<{ path?: string[] }> }

/**
 * 哪些 /api/me/* 写操作必须叠加一次性 CSRF token（R06 收尾，W3b）。
 * 复用 W3 的 `consumeCsrfToken` + `POST /api/csrf-token` 机制，只在这里列路径，
 * 不改 `lib/csrf-token.ts`（W3 的文件，`requiresCsrfToken` 只覆盖 hub/导航恢复路径）。
 *   - POST /api/me/tokens：建个人令牌（令牌即长期凭据）；
 *   - DELETE /api/me/tokens/:id：吊销个人令牌；
 *   - DELETE /api/me：注销账号（不可逆）；
 *   - DELETE /api/me/sessions/:id：踢出设备。
 * 其余写操作（PATCH /api/me/profile、/settings、/prune 等）不在本次范围，
 * 仍只靠 SameSite=Lax + 会话；新增高危写操作时把路径加进这里。
 */
function requiresMeCsrfToken(path: string[], method: string): boolean {
  const m = (method ?? '').toUpperCase()
  if (m === 'POST' && path.length === 1 && path[0] === 'tokens') return true
  // P1-3：批量导入 / 定向清理会覆盖或删除用户数据，纳入一次性 token
  if (m === 'POST' && path.length === 1 && (path[0] === 'prune' || path[0] === 'import')) return true
  if (m === 'DELETE' && path.length === 0) return true
  if (m === 'DELETE' && path.length === 2 && (path[0] === 'tokens' || path[0] === 'sessions')) return true
  return false
}

// 读上游响应体并按上限截断、按字符集解码
async function readUpstream(response: Response): Promise<string> {
  return decodeBody(await readBodyLimited(response.body, MAX_UPSTREAM_RESPONSE_BYTES, response.headers))
}

/** 会话治理（T8）：库与列表只认 sid 的 sha256，原始 sid 不出 Web 服务端 */
async function hashSid(sid: string): Promise<string> {
  const { createHash } = await import('node:crypto')
  return createHash('sha256').update(sid).digest('hex')
}

/**
 * 会话吊销核对（P0-3，2026-12-08 扫描）。
 *
 * 旧实现把这段放在 sync 分支之后，且没有 sid 时直接跳过（fail-open）：
 * 被踢出的设备只要打一次 /api/me/sync 就能先完成身份 upsert，无 sid 的旧会话
 * 则完全绕过核对。现在改成独立一步、在 sync 之前执行，且无 sid 直接拒绝。
 *
 * 返回 null 表示通过；否则是应直接返回给浏览器的错误响应。
 */
async function verifySessionOrReject(
  sessionSid: string | undefined,
  identity: string,
  method: string,
  governance: {
    sessionExpiresAt?: number | undefined
    sessionIssuedAt?: number | undefined
    sessionPasswordVersion?: number | undefined
  },
  userAgent: string | null,
): Promise<Response | null> {
  if (!sessionSid) {
    return NextResponse.json(
      { error: '会话缺少设备标识（可能来自旧会话），请重新登录', code: 'SESSION_SID_MISSING' },
      { status: 401, headers: { 'cache-control': 'no-store' } },
    )
  }
  const secret = hubIdentitySecret()
  const headers: Record<string, string> = { 'x-navhub-user-id': identity }
  if (secret) {
    Object.assign(headers, await identitySignatureHeaders(secret, identity))
  } else {
    const token = serviceToken()
    if (token) headers['authorization'] = 'Bearer ' + token
  }
  let checkFailed = false
  try {
    const { response: checkRes } = await guardedFetch(
      buildPinnedHubUrl(HUB_BASE, ['me', 'sessions', 'check']).toString(),
      { ...hubGuardOptions(HUB_BASE), timeoutMs: Math.min(TIMEOUT_MS, 5000), maxBytes: 16 * 1024 * 1024 },
      {
        method: 'POST',
        headers: {
          ...headers,
          'content-type': 'application/json',
          ...(INTERNAL_TOKEN ? { 'x-navhub-internal-token': INTERNAL_TOKEN } : {}),
        },
        body: JSON.stringify({
          sid: sessionSid,
          userAgent,
          ...(governance.sessionExpiresAt ? { expiresAt: governance.sessionExpiresAt } : {}),
          ...(governance.sessionIssuedAt ? { issuedAt: governance.sessionIssuedAt } : {}),
          ...(governance.sessionPasswordVersion != null
            ? { passwordVersion: governance.sessionPasswordVersion }
            : {}),
        }),
        cache: 'no-store',
        signal: AbortSignal.timeout(Math.min(TIMEOUT_MS, 5000)),
      },
    )
    if (checkRes.ok) {
      sessionCheckFailStreak = 0
      const verdict = JSON.parse(await readUpstream(checkRes)) as { revoked?: boolean }
      if (verdict.revoked) {
        return NextResponse.json(
          { error: '会话已被踢出，请重新登录', code: 'SESSION_REVOKED' },
          { status: 401, headers: { 'cache-control': 'no-store' } },
        )
      }
      return null
    }
    checkFailed = true
    sessionCheckFailStreak += 1
    console.warn('[session-check] unavailable', checkRes.status, method, sessionCheckFailStreak)
  } catch (error) {
    checkFailed = true
    sessionCheckFailStreak += 1
    console.warn('[session-check] error', method, sessionCheckFailStreak, error)
  }
  if (checkFailed) {
    return NextResponse.json(
      { error: '会话核对服务暂时不可用，请稍后重试' },
      { status: 502, headers: { 'cache-control': 'no-store' } },
    )
  }
  return null
}

// 取当前会话用户与规范化身份（含会话治理字段 sid/签发时间）
async function currentUser() {
  const session = await readServerSession()
  const user = session?.user as
    | { id?: string; provider?: string; name?: string | null; email?: string | null; image?: string | null }
    | undefined
  // 会话治理（T8）：sid 用于设备吊销核对与会话活跃登记（只留在服务端）
  const { sid: sessionSid, issuedAt: sessionIssuedAt, passwordVersion: sessionPasswordVersion } =
    await readRequestSessionGovernance(session)
  // 过期时间不再经 Web 传递：会话端点与 sessions/check 都在 api 侧，那边有真值。
  // 原实现从 next-auth session.expires 取，P2 后该字段不存在（web 不持有会话对象）。
  return {
    user,
    identity: canonicalUserId(user),
    sessionSid: typeof sessionSid === 'string' ? sessionSid : undefined,
    // 保持字段存在以兼容下游解构；恒 undefined = 「api 侧自判」，不是丢数据
    sessionExpiresAt: undefined as number | undefined,
    sessionIssuedAt: typeof sessionIssuedAt === 'number' ? sessionIssuedAt : undefined,
    sessionPasswordVersion: typeof sessionPasswordVersion === 'number' ? sessionPasswordVersion : undefined,
  }
}

// 转发当前用户的个人数据请求到中枢；未登录时匿名可读端点回空、其余 401
async function forward(request: NextRequest, ctx: Ctx): Promise<Response> {
  const { user, identity, sessionSid, sessionExpiresAt, sessionIssuedAt, sessionPasswordVersion } = await currentUser()
  const path = ((await ctx.params).path ?? []).filter((p) => p && p !== '.' && p !== '..')
  const method = request.method.toUpperCase()
  if (!user || !identity) {
    // 匿名可读的两条 GET（F-03/F-04）：文档口径匿名返 []，无会话时直接在 BFF 回空，
    // 不把 401 透传给浏览器（否则每个匿名 /drama、/me/* 访问都在 Console 刷 401）。
    // 中枢对已签名 anon- 身份本就返 []，这里只是把「无会话」也按同一口径处理，
    // 不发明匿名身份、不触碰其他端点的 401 语义；登录态仍走下面的正常转发。
    if (method === 'GET' && path.length === 1 && path[0] === 'drama-check-states') {
      return NextResponse.json({ ok: true, states: [] }, { headers: { 'cache-control': 'no-store' } })
    }
    if (method === 'GET' && path.length === 1 && path[0] === 'custom-sites') {
      // anonymous:true 让「我的站点」页仍能区分「匿名」与「登录后 0 条」，
      // 继续显示登录提示而不是空表单（见 custom-sites-view 的 load）。
      return NextResponse.json(
        { ok: true, items: [], total: 0, anonymous: true },
        { headers: { 'cache-control': 'no-store' } },
      )
    }
    if (method === 'GET' && path.length === 1 && path[0] === 'crawl-configs') {
      // 匿名访问「个人采集」时回空 + anonymous:true（0 条 401 红错）；本机配置仍可照常编辑。
      return NextResponse.json(
        { ok: true, items: [], updatedAt: 0, anonymous: true },
        { headers: { 'cache-control': 'no-store' } },
      )
    }
    return NextResponse.json({ error: '未登录' }, { status: 401, headers: { 'cache-control': 'no-store' } })
  }

  // P0-3：吊销核对先于 sync——sync 会 upsert 身份行，不能让它成为被踢设备的绕过口。
  // 没有 sid 一律拒绝（旧实现是跳过，fail-open）。
  const sessionReject = await verifySessionOrReject(
    sessionSid,
    identity,
    method,
    { sessionExpiresAt, sessionIssuedAt, sessionPasswordVersion },
    request.headers.get('user-agent'),
  )
  if (sessionReject) return sessionReject

  // 登录后把用户 upsert 进 users 表，返回 canonical userId
  if (path[0] === 'sync') {
    if (method !== 'POST') {
      return NextResponse.json({ error: 'Method Not Allowed' }, { status: 405 })
    }
    const [provider, ...rest] = identity.split(':')
    // providerId 理论上必非空（canonicalUserId 才生成 identity），但异常会话下
    // 可能得到 "github:" 这种空前缀。空值会让中枢 users/sync 直接 400，导致每个
    // 带该组件的页面都刷红错——这里兜底成一个稳定的本地占位，保证同步幂等可用。
    const providerId = (identity.includes(':') ? rest.join(':') : identity).trim() || 'local'
    const token = serviceToken()
    const secret = hubIdentitySecret()
    const targetUserId = `${provider || 'github'}:${providerId}`
    // 中枢 users/sync 的 zod 契约：username ≤64、email 必须合法或 null、avatar 必须
    // 是 http(s):// 或站内 /... 。会话里 user.name 可能超长、user.email 可能不是标准
    // 邮箱、user.image 可能缺省——任一不合都让 BFF 在转发前清洗成合法值，避免把 400
    // 透传给浏览器（身份同步是「尽力而为」的 upsert，不该污染全局 console）。
    const validEmail = typeof user.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email)
      ? user.email
      : null
    const username = String(user.name || user.email || providerId).slice(0, 64)
    const avatar = typeof user.image === 'string' && user.image.trim() !== ''
      ? (user.image as string).slice(0, 500)
      : null
    const syncHeaders: Record<string, string> = {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      'x-navhub-user-id': targetUserId,
    }
    if (secret) {
      Object.assign(syncHeaders, await identitySignatureHeaders(secret, targetUserId))
    }
    try {
      // 2026-12-05 R65 收尾（W4b）：固定中枢路径也改走 guardedFetch（host 钉死
      // 到 HUB_BASE、重定向逐跳复验），不再用默认跟随重定向的裸 fetch。
      const { response: res } = await guardedFetch(
        buildPinnedHubUrl(HUB_BASE, ['users', 'sync']).toString(),
        { ...hubGuardOptions(HUB_BASE), timeoutMs: TIMEOUT_MS, maxBytes: 16 * 1024 * 1024 },
        {
          method: 'POST',
          headers: syncHeaders,
          body: JSON.stringify({
            provider: provider || 'github',
            providerId,
            username,
            email: validEmail,
            avatar,
          }),
          cache: 'no-store',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
      )
      const data = (await res.json().catch(() => ({}))) as { id?: string; error?: string }
      if (!res.ok) {
        return NextResponse.json(
          { error: data.error || '身份同步失败' },
          { status: res.status, headers: { 'cache-control': 'no-store' } },
        )
      }
      return NextResponse.json(
        { ok: true, identity: data.id || identity, user: data },
        { headers: { 'cache-control': 'no-store' } },
      )
    } catch {
      return NextResponse.json(
        { error: '中枢不可用' },
        { status: 502, headers: { 'cache-control': 'no-store' } },
      )
    }
  }

  const hasBody = method !== 'GET' && method !== 'HEAD'
  let rawBody: string | undefined
  if (hasBody) {
    try {
      rawBody = decodeBody(await readBodyLimited(request.body, MAX_BODY_BYTES, request.headers))
    } catch (error) {
      if (error instanceof UpstreamBodyTooLargeError) {
        return NextResponse.json(
          { error: '请求体过大（上限 1MB）' },
          { status: 413, headers: { 'cache-control': 'no-store' } },
        )
      }
      throw error
    }
  }

  let headers: Record<string, string> = {
    accept: 'application/json',
    'x-navhub-user-id': identity,
  }
  // 协商缓存（T18）：把浏览器的 If-None-Match 透传给中枢，304 才有发生的可能
  const ifNoneMatch = request.headers.get('if-none-match')
  if (ifNoneMatch) headers['if-none-match'] = ifNoneMatch
  if (rawBody !== undefined) headers['content-type'] = 'application/json'

  const secret = hubIdentitySecret()
  if (secret) {
    headers = { ...headers, ...(await identitySignatureHeaders(secret, identity)) }
    if (path[0] === 'merge' && rawBody) {
      try {
        const parsed = JSON.parse(rawBody) as { anonId?: unknown }
        if (isAnonId(parsed.anonId)) {
          const bound = parseAnonCookie(request.cookies.get(ANON_COOKIE)?.value)
          if (!bound) {
            // 无绑定 cookie = 本浏览器从未以匿名身份写过服务端数据（绑定
            // cookie 由 hub 代理在匿名请求时写入），没有可合并的数据：
            // 按成功无操作返回，不再 401。旧口径让「直接登录的新浏览器」
            // 每页重复打 merge 并在控制台留一条红色 401（第 36 轮实测）。
            return NextResponse.json(
              { ok: true, merged: false, reason: 'no_anon_binding' },
              { headers: { 'cache-control': 'no-store' } },
            )
          }
          const expectedMac = await signIdentity(secret, bound.anonId)
          if (!constantTimeEqual(bound.mac, expectedMac)) {
            return NextResponse.json(
              { error: '匿名身份绑定校验失败，已拒绝合并' },
              { status: 401, headers: { 'cache-control': 'no-store' } },
            )
          }
          // localStorage 的 anonId 与 cookie 绑定的不一致时以 cookie 为准：
          // cookie 带 MAC 证明所有权，服务端匿名数据挂在 cookie 身份下；
          // body 里的 id 可能来自被清理/串扰的本地存储，合并它只会 401 死循环。
          const mergeAnonId = bound.anonId
          if (mergeAnonId !== parsed.anonId) {
            rawBody = JSON.stringify({ ...parsed, anonId: mergeAnonId })
          }
          headers = { ...headers, ...(await identitySignatureHeaders(secret, mergeAnonId, 'x-navhub-anon')) }
        }
      } catch {
        // body 不是 JSON 时交给中枢返回 400
      }
    }
  } else {
    const token = serviceToken()
    if (token) {
      headers['authorization'] = 'Bearer ' + token
    }
    // 无身份密钥时无法验 MAC（fullscan-1211 F8）：merge 至少要求请求方
    // 持有该 anonId 的绑定 cookie（证明是同一浏览器生成的匿名身份），
    // 不能凭空报一个他人 anonId 就合并其匿名数据。
    if (path[0] === 'merge' && rawBody) {
      try {
        const parsed = JSON.parse(rawBody) as { anonId?: unknown }
        if (isAnonId(parsed.anonId)) {
          const bound = parseAnonCookie(request.cookies.get(ANON_COOKIE)?.value)
          if (!bound) {
            return NextResponse.json(
              { ok: true, merged: false, reason: 'no_anon_binding' },
              { headers: { 'cache-control': 'no-store' } },
            )
          }
          if (bound.anonId !== parsed.anonId) {
            rawBody = JSON.stringify({ ...parsed, anonId: bound.anonId })
          }
        }
      } catch {
        // body 不是 JSON 时交给中枢返回 400
      }
    }
  }

  // 会话吊销核对已在 forward() 开头、sync 之前完成（P0-3）；这里不再重复核对。

  // v2 签名带重放守卫：同一签名在 sessions/check 验过一次后不可再用于正向转发，核对后换一套新签名。
    if (secret) {
      headers = { ...headers, ...(await identitySignatureHeaders(secret, identity)) }
    }

  // CSRF 第二道防线（R06 收尾，W3b）：敏感写操作叠加一次性 token。
  // 位置在会话吊销核对之后、上游转发之前：未登录请求早已 401，核对失败已 502，
  // 到这里的调用必有会话身份，直接用会话派生的 canonical identity 验 token。
  // 缺/无效一律 403，不区分（不给枚举口子）；token 一次一用，消费即删除。
  if (requiresMeCsrfToken(path, method)) {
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
  }

    // 设备列表特判（T8）：hub 只认 sidHash，由 BFF 标记「当前设备」
  if (path[0] === 'sessions' && method === 'GET' && path.length === 1) {
    // 2026-12-05 R65 收尾（W4b）：设备列表也改走 guardedFetch（同上）。
    const { response: upstreamList } = await guardedFetch(
      buildPinnedHubUrl(HUB_BASE, ['me', 'sessions']).toString(),
      { ...hubGuardOptions(HUB_BASE), timeoutMs: TIMEOUT_MS, maxBytes: 16 * 1024 * 1024 },
      {
        method: 'GET',
        headers,
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    )
    let listText: string
    try {
      listText = await readUpstream(upstreamList)
    } catch (error) {
      if (error instanceof UpstreamBodyTooLargeError) {
        return NextResponse.json(
          { error: '中枢响应体超过代理上限' },
          { status: 502, headers: { 'cache-control': 'no-store' } },
        )
      }
      throw error
    }
    if (!upstreamList.ok) {
      return new NextResponse(listText || '{}', {
        status: upstreamList.status,
        headers: { 'content-type': upstreamList.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' },
      })
    }
    let body: Record<string, unknown> = {}
    try { body = JSON.parse(listText) as Record<string, unknown> } catch { body = {} }
    return NextResponse.json(
      { ...body, currentSidHash: sessionSid ? await hashSid(sessionSid) : null },
      { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } },
    )
  }

  // SSRF 2026-11-25：path 段（[[...path]]，用户可控）逐段编码拼进中枢 URL，
  // host 钉死到 HUB_BASE 的 hostname，不再字符串拼接 + 默认跟随重定向的裸 fetch。
  // path 已在入口滤掉 '.'/'..'，这里再由 buildPinnedHubUrl 纵深校验一次。
  // 2026-12-05 R65 收尾（W4b）：三处固定 HUB_BASE 路径（users/sync、
  // me/sessions/check、me/sessions）此前以「无用户污点」为由保持裸 fetch，
  // 现也已改走 guardedFetch + buildPinnedHubUrl——中枢返回 302 时默认跟随
  // 会把 x-navhub-internal-token 等自定义头带往任意 host（R65 探针证实），
  // 固定路径也不例外；本文件至此不再有任何裸 fetch。
  try {
    const target = buildPinnedHubUrl(HUB_BASE, ['me', ...path], request.nextUrl.search || '').toString()
    // 个人无状态采集与智能探测需抓取目标页，单独放宽至 60 秒；其余 /api/me/* 保持 15 秒
    const reqTimeoutMs = path[0] === 'crawl' && (path[1] === 'run' || path[1] === 'probe') ? 60_000 : TIMEOUT_MS
    const { response: upstream } = await guardedFetch(
      target,
      { ...hubGuardOptions(HUB_BASE), timeoutMs: reqTimeoutMs, maxBytes: 16 * 1024 * 1024 },
      {
        method,
        headers,
        body: rawBody === undefined ? undefined : rawBody,
        cache: 'no-store',
      },
    )
    const text = await readUpstream(upstream)
    const contentType = upstream.headers.get('content-type') ?? 'application/json'
    // 协商缓存（T18）：中枢声明了 etag 的 GET 响应，透传 etag 并以
    // private, no-cache 取代一刀切的 no-store——浏览器可存但每次再验证，
    // 304 时省掉整份概览聚合与传输。未声明 etag 的响应维持 no-store 安全默认。
    const upstreamEtag = upstream.headers.get('etag')
    const responseHeaders: Record<string, string> = {
      'content-type': contentType,
      'cache-control': upstreamEtag ? 'private, no-cache' : 'no-store',
    }
    if (upstreamEtag) responseHeaders['etag'] = upstreamEtag
    const contentDisposition = upstream.headers.get('content-disposition')
    if (contentDisposition) {
      responseHeaders['content-disposition'] = contentDisposition
    }
    // 304 不能带 body：原样回传状态与 etag，浏览器用自己的缓存副本
    if (upstream.status === 304) {
      return new NextResponse(null, { status: 304, headers: responseHeaders })
    }
    return new NextResponse(text || '{}', {
      status: upstream.status,
      headers: responseHeaders,
    })
  } catch (error) {
    // SSRF 2026-11-25：非法路径段或重定向逃离钉死的 host，403 明说，不写成 502 上游故障。
    if (error instanceof SsrfBlockedError) {
      return NextResponse.json(
        { error: '上游重定向目标不在允许范围内' },
        { status: 403, headers: { 'cache-control': 'no-store' } },
      )
    }
    const timedOut =
      error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')
    return NextResponse.json(
      { error: timedOut ? '用户中心响应超时' : '用户中心不可用' },
      { status: timedOut ? 504 : 502, headers: { 'cache-control': 'no-store' } },
    )
  }
}

/**
 * GET /api/me/…：转发到中枢（见 forward）。
 */
export async function GET(request: NextRequest, ctx: Ctx) {
  return forward(request, ctx)
}
/**
 * POST /api/me/…：转发到中枢（见 forward）。
 */
export async function POST(request: NextRequest, ctx: Ctx) {
  return forward(request, ctx)
}
/**
 * PATCH /api/me/…：转发到中枢（见 forward）。
 */
export async function PATCH(request: NextRequest, ctx: Ctx) {
  return forward(request, ctx)
}
/**
 * DELETE /api/me/…：转发到中枢（见 forward）。
 */
export async function DELETE(request: NextRequest, ctx: Ctx) {
  return forward(request, ctx)
}
