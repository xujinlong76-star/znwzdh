/**
 * 会话吊销核对（P0-2）—— **edge 安全版**，只依赖 Web Crypto 与标准 fetch。
 *
 * 为什么单独一个模块，而不是留在 `lib/server/hub.ts`：
 * 上游底座有 6 个页面声明 `export const runtime = 'edge'`（含
 * `app/admin/navigation/[id]/categories/[categoryId]/items/page.tsx`），而 edge
 * 页面会把同段 `app/admin/layout.tsx` 一起编进 edge 运行时；layout 走
 * `auth.config` 读会话，`auth.config` 的 session callback 又要核对吊销状态。
 * 一旦这条链碰到 `lib/server/hub.ts`，就会连带拉进 `lib/ssrf-guard.ts` 的
 * `import { lookup } from 'node:dns/promises'`（外加 node:http/https/net/stream/zlib），
 * edge 运行时没有这些 native 模块，生产构建在 Collecting page data 阶段直接失败：
 *   Error: Failed to load external module node:dns/promises
 *     at /admin/navigation/[id]/categories/[categoryId]/items
 *
 * 拆出本模块后依赖链变为
 *   edge page → admin/layout.tsx → auth.config.ts → hub-session-check.ts
 * 全程无 node: 内置模块，构建通过；SSRF 加固原封不动留在 ssrf-guard 里。
 *
 * 本模块**只**做一件事：POST 一个固定路径 `/api/me/sessions/check`。
 * 路径是常量、host 来自服务端 env，没有用户可控 URL，因此不需要（也不该）
 * 引入 ssrf-guard 的钉扎与解压防护——那套是给用户可控 URL 的取数路径用的。
 */

import { hubIdentitySecret, identitySignatureHeaders } from '@/lib/identity-signature'
import { hubBaseUrl } from '@/lib/hub-base-url'

/** 中枢基址：与 lib/server/hub.ts 同一份 env 取值口径。 */
const HUB_BASE = hubBaseUrl()

/** 内部限流豁免凭据（可选）—— 与 lib/server/hub.ts 同源同口径。 */
const INTERNAL_TOKEN = (process.env.NAVHUB_INTERNAL_TOKEN ?? '').trim()

/**
 * 已确认吊销的 sid 短 TTL 本地缓存（P2-4）。
 *
 * 中枢 sessions/check 不可用时核对返回 null，认证调用方对所有已登录会话
 * （含 OAuth）fail-closed。缓存让「已明确吊销」在随后的中枢抖动窗口内继续
 * 返回 true；未确认吊销的会话不会因缓存被误杀。TTL 到期后重新核对，sid
 * 本身随机且带 issuedAt，缓存上限有界，不会随请求无界增长。
 */
const REVOKED_SID_TTL_MS = 15 * 60_000
const revokedSidCache = new Map<string, number>()
/** 同参数并发 sessions/check 合并：只合并在飞 Promise，结算后即移除，不缓存 false/null。 */
const inflightSessionChecks = new Map<string, Promise<boolean | null>>()

// 该会话是否在已吊销会话缓存里（过期条目顺手清理）
function isKnownRevoked(sid: string): boolean {
  const expiresAt = revokedSidCache.get(sid)
  if (expiresAt === undefined) return false
  if (expiresAt < Date.now()) {
    revokedSidCache.delete(sid)
    return false
  }
  return true
}

// 把会话记入吊销缓存（TTL 后过期）；缓存满 2000 条时淘汰最早到期的一条
function rememberRevoked(sid: string): void {
  if (revokedSidCache.size >= 2000) {
    // 有界：淘汰最早到期的一条，避免长期运行下无界增长
    let oldest: string | null = null
    let min = Infinity
    for (const [key, exp] of revokedSidCache) {
      if (exp < min) { min = exp; oldest = key }
    }
    if (oldest) revokedSidCache.delete(oldest)
  }
  revokedSidCache.set(sid, Date.now() + REVOKED_SID_TTL_MS)
}

/** 会话吊销核对（P0-2）：调中枢 sessions/check。true=已吊销，false=未吊销，null=核对不可用。 */
export async function hubSessionRevoked(
  sid: string,
  identity: string,
  issuedAt?: number,
  passwordVersion?: number,
): Promise<boolean | null> {
  // 命中「已确认吊销」缓存：即便此刻中枢不可达也要 fail-closed 拦住。
  if (isKnownRevoked(sid)) return true
  const inflightKey = `${sid}\0${identity}\0${issuedAt ?? ''}\0${passwordVersion ?? ''}`
  const existing = inflightSessionChecks.get(inflightKey)
  if (existing) return existing

  const checkPromise = (async (): Promise<boolean | null> => {
    const secret = hubIdentitySecret()
    const headers: Record<string, string> = {
      accept: 'application/json',
      'content-type': 'application/json',
      'x-navhub-user-id': identity,
      ...(INTERNAL_TOKEN ? { 'x-navhub-internal-token': INTERNAL_TOKEN } : {}),
    }
    if (secret) {
      Object.assign(headers, await identitySignatureHeaders(secret, identity))
    }
    const token = process.env.NAVHUB_ADMIN_TOKEN || process.env.NAVHUB_BOOTSTRAP_TOKEN || process.env.NAVHUB_STORAGE_TOKEN
    if (token) headers.authorization = 'Bearer ' + token
    const payload: { sid: string; issuedAt?: number; passwordVersion?: number } = { sid }
    if (typeof issuedAt === 'number') payload.issuedAt = issuedAt
    if (typeof passwordVersion === 'number') payload.passwordVersion = passwordVersion
    try {
      // 2026-12-05 R65：redirect 必须 manual——fetch 默认跟随最多 20 跳且不复验
      // 目标 host/IP/端口；实测 undici 跨源重定向会剥离 Authorization/Cookie，
      // 但会原样带走 x-navhub-internal-token 与自定义签名头。302 一律按核对
      // 不可用返回 null（调用方 fail-closed），不跟随。
      const res = await fetch(HUB_BASE + '/api/me/sessions/check', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        cache: 'no-store',
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      })
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; revoked?: boolean }
        if (data.ok) {
          const revoked = data.revoked === true
          if (revoked) rememberRevoked(sid)
          return revoked
        }
      } else {
        void res.body?.cancel().catch(() => {
          /* 会话核对已按 fail-closed 返回 null，响应体清理失败不改变核验结论 */
        })
      }
      return null
    } catch {
      return null
    }
  })().finally(() => {
    inflightSessionChecks.delete(inflightKey)
  })

  inflightSessionChecks.set(inflightKey, checkPromise)
  return checkPromise
}
