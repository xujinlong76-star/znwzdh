import { AsyncLocalStorage } from 'node:async_hooks'
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { isAdminAccessAllowed, type AdminUserLike } from './auth.config'
import { canonicalUserId } from './me-identity'
import { hubSessionRevoked } from './server/hub'

/**
 * Web 侧认证入口（ADR-0012 §4 · P2 之后）。
 *
 * ## 结构变化
 * 认证宿主已迁到 `apps/api`（ADR 双签：Web 不直连 DB，保持「Web ← BFF → API ← DB」分层）。
 * 本文件**不再实现认证**——它只做两件事：
 *   1. `verifyAdminSession()`：经 HTTP 读会话 → 管理员白名单 → 吊销核对（34 个路由的唯一鉴权入口）
 *   2. `getServerGithubToken()`：从进程内加密缓存取该用户的 GitHub token（下面有重要说明）
 *
 * 原来的 next-auth 实现（providers / jwt / session 回调 / authOptions / handler）
 * 整段删除：那些逻辑现在由 `apps/api/src/auth-better.ts` 承担，web 进程不再持有认证实例。
 *
 * ## 关于 EncryptedServerTokenStore（保留，但有语义变化）
 * 它把用户的 GitHub access_token 加密后留在服务端内存（AES-256-GCM + LRU + TTL），
 * 从不下发给浏览器——这是 P0 安全修复，**代码原样保留**。
 *
 * 但 P2 之后**没有写入点了**：原先唯一的 `serverTokenStore.set()` 在 next-auth 的 jwt 回调里
 * （登录时把 OAuth access_token 存进来），该回调已随认证迁走。所以：
 *   - `getServerGithubToken(sub)` 现在恒返回 undefined（缓存永远是空的）
 *   - 调用方 `app/api/submissions/[number]/route.ts` 会自然回退到 `process.env.GITHUB_PAT`
 *
 * 这不是 bug，但**是能力降级**：多用户的 OAuth 写仓库能力在 P2 后失效，只剩 PAT。
 * 已如实上报，是否在 api 侧补回 `token` 存取由架构裁定——本文件不擅自加写入点
 * （那需要一个与 api 侧共享的加密存储方案，属架构决策，不在本人权限内）。
 */

// 说明：口令比对已不在 web 侧进行（认证宿主在 apps/api）。
// 原 timingSafeEq 的时序安全范式由 api 侧的 secureEqual 承接（ADR §4 硬条款）。

interface EncryptedTokenRecord {
  ciphertext: string
  iv: string
  tag: string
  expiresAt: number
}

const MAX_CACHED_TOKENS = 500
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000 // 24 小时过期

/**
 * 服务端加密 Token 缓存（AES-256-GCM + LRU + TTL）。
 *
 * 此前把 accessToken 写进 session 下发给浏览器：/api/auth/session 可被任意前端
 * JS 读取，且 scope 是 'repo'（读写用户全部仓库）——一次 XSS 或恶意脚本即全量失守。
 * 现在 token 只留在服务端，按 sub（用户唯一 ID）索引且经 AES-256-GCM 加密。
 *
 * P2 后无写入点（见文件头说明），代码保留是为了：① 语义与安全属性不倒退；
 * ② 若架构决定在 api 侧补回 token 传递，这里可直接复用。
 */
class EncryptedServerTokenStore {
  private readonly records = new Map<string, EncryptedTokenRecord>()
  private keyCache: Buffer | null = null

  private getEncryptionKey(): Buffer {
    if (!this.keyCache) {
      const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || 'navhub-token-storage-default-key'
      this.keyCache = scryptSync(secret, 'navhub-oauth-server-token-salt', 32)
    }
    return this.keyCache
  }

  set(sub: string, token: string): void {
    if (!sub || !token) return
    try {
      const key = this.getEncryptionKey()
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      let ciphertext = cipher.update(token, 'utf8', 'hex')
      ciphertext += cipher.final('hex')
      const tag = cipher.getAuthTag().toString('hex')

      // LRU 淘汰：超过上限丢弃最早条目
      if (this.records.size >= MAX_CACHED_TOKENS) {
        const oldest = this.records.keys().next().value
        if (oldest) this.records.delete(oldest)
      }

      this.records.set(sub, {
        ciphertext,
        iv: iv.toString('hex'),
        tag,
        expiresAt: Date.now() + TOKEN_TTL_MS,
      })
    } catch {
      // 容错降级
    }
  }

  get(sub: string): string | undefined {
    if (!sub) return undefined
    const record = this.records.get(sub)
    if (!record) return undefined

    if (Date.now() > record.expiresAt) {
      this.records.delete(sub)
      return undefined
    }

    try {
      const key = this.getEncryptionKey()
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(record.iv, 'hex'))
      decipher.setAuthTag(Buffer.from(record.tag, 'hex'))
      let decrypted = decipher.update(record.ciphertext, 'hex', 'utf8')
      decrypted += decipher.final('utf8')
      return decrypted
    } catch {
      this.records.delete(sub)
      return undefined
    }
  }

  clear(): void {
    this.records.clear()
  }
}

const serverTokenStore = new EncryptedServerTokenStore()

/** 服务端获取指定用户的 GitHub token（P2 后无写入点，实际恒为 undefined，见文件头）。 */
export function getServerGithubToken(sub?: string | null): string | undefined {
  return sub ? serverTokenStore.get(sub) : undefined
}

/** 是否配置了有效的 GitHub OAuth 应用凭证（登录页用它决定是否显示 GitHub 入口） */
export const hasGithubAuth = Boolean(
  process.env.GITHUB_CLIENT_ID &&
  process.env.GITHUB_CLIENT_SECRET &&
  process.env.GITHUB_CLIENT_ID !== 'your-github-client-id' &&
  process.env.GITHUB_CLIENT_SECRET !== 'your-github-client-secret'
)

type VerifiedSessionRecord = {
  sid: string
  identity: string
  issuedAt?: number
  passwordVersion?: number
}
/** 仅在单次 verifyAdminSession() 内部生效的核对作用域：
 *  真实运行态下刚完成 API 侧 sessions/check 后无需二次打中枢；
 *  任何绕过该路径或跨调用复用的 session 对象都会继续执行二次 fail-closed 核对。 */
const adminAuthCheckScope = new AsyncLocalStorage<{ verified: VerifiedSessionRecord | null }>()

/** api 基址：与 route.ts / session-governance 同一份 env 口径。 */
function apiBase(): string {
  return (
    process.env.NAVHUB_STORAGE_BASE_URL ??
    process.env.NAVHUB_API_BASE_URL ??
    'http://127.0.0.1:8787'
  ).replace(/\/+$/, '')
}

/** 会话端点的返回形状（api 侧 add 了 email/name 供管理员白名单判定）。 */
interface RemoteSession {
  userId?: unknown
  email?: unknown
  name?: unknown
  sid?: unknown
  issuedAt?: unknown
  passwordVersion?: unknown
}

/**
 * 经 HTTP 读当前请求的会话（取代原先进程内的 `auth()`）。
 *
 * fail-closed：无 cookie / 非 2xx / 解析失败 / 字段缺失 一律返回 null，
 * 由 verifyAdminSession 转成 401。**绝不**在失败时放行。
 *
 * 两步读（方案 B，2026-12-04 400 轮；与 readServerSession / proxy.ts 的
 * fetchAdminUser 同构，见 auth-server-session.ts 文件头）：
 * 治理端点 `GET /api/auth-nh/session` 要求 `x-navhub-subject` 头与 cookie 的
 * 会话 user.id 做常量时间比对（`readSessionGovernance` 的 `sameIdentity` 断言，
 * 缺头按不匹配 fail-closed）。单步读拿不到 subject——Web 侧在读到会话之前
 * 不可能知道 user.id，所以原来恒 401、verifyAdminSession 恒 401，34 条管理
 * API 路由在无签名网关部署上全灭。修正不是放宽 API 侧（方案 A 未裁决前不动），
 * 而是 Web 侧补一步：① 先调 better-auth 原生 `GET /api/auth/get-session`
 * （同一 cookie、同一 API 宿主、服务端到服务端），拿 user.id 作为 subject
 * 声称值——该 id 是 API 自己对该 cookie 的会话判定，不是浏览器可控输入；
 * ② 再带 `x-navhub-subject` 调治理端点，API 侧断言照常执行；③ Web 侧再
 * 交叉核对治理端点返回的 userId 必须等于第一步的 id，否则按串号处理返回 null。
 * 两步之间会话被吊销/轮换 → 第二步 401 → null，fail-closed。
 */
async function readRemoteSession(cookie: string): Promise<RemoteSession | null> {
  if (!cookie) return null
  try {
    // 第一步：原生会话端点拿 user.id（subject 声称值）。
    const nativeRes = await fetch(apiBase() + '/api/auth/get-session', {
      method: 'GET',
      headers: { cookie, accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!nativeRes.ok) return null
    const nativeData = (await nativeRes.json()) as { user?: { id?: unknown } } | null
    const subject = nativeData?.user?.id
    if (typeof subject !== 'string' || !subject) return null

    // 第二步：带 subject 调治理端点；API 侧 sameIdentity 断言照常执行。
    const res = await fetch(apiBase() + '/api/auth-nh/session', {
      method: 'GET',
      headers: { cookie, 'x-navhub-subject': subject, accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    const data = (await res.json()) as RemoteSession
    if (typeof data.userId !== 'string' || !data.userId) return null
    // Web 侧交叉核对：治理端点说的用户必须就是第一步拿到的那个人。
    if (data.userId !== subject) return null
    return data
  } catch {
    return null
  }
}

export interface AdminSessionResult {
  ok: true
  session: { user: { id: string; email?: string | null; name?: string | null } }
  user: { id: string; email?: string | null; name?: string | null; role?: string }
  githubToken: string
}

export type AdminSessionFailure = { ok: false; error: string; status: number }

/**
 * 管理员会话校验——34 个受保护路由的唯一鉴权入口。
 *
 * 判定顺序（任一不满足即 fail-closed，与 P1 时代逐条对齐）：
 *   ① 会话存在（HTTP 端点 2xx）
 *   ② 命中管理员白名单（isAdminAccessAllowed，唯一口径，见 auth.config.ts）
 *   ③ 有 sid（否则无法核对吊销）
 *   ④ 身份可规范化（canonicalUserId）
 *   ⑤ **防串号**：端点返回的 userId 必须就是它声称的那个身份（等价于原 token.sub 比对）
 *   ⑥ 未被吊销（hubSessionRevoked 返回 false；异常/null 一律拒绝）
 */
export async function verifyAdminSession(): Promise<AdminSessionResult | AdminSessionFailure> {
  const { headers } = await import('next/headers')
  const requestHeaders = await headers()
  const cookie = requestHeaders.get('cookie') ?? ''

  const checkScope: { verified: VerifiedSessionRecord | null } = { verified: null }
  return adminAuthCheckScope.run(checkScope, async (): Promise<AdminSessionResult | AdminSessionFailure> => {
    const remote = await readRemoteSession(cookie)
    if (!remote) {
      return { ok: false as const, error: 'Unauthorized', status: 401 }
    }

    const userId = remote.userId as string
    const user: AdminUserLike & { name?: string | null } = {
      id: userId,
      email: typeof remote.email === 'string' ? remote.email : null,
      name: typeof remote.name === 'string' ? remote.name : null,
    }

    // ② 管理员白名单：唯一口径，不在这里另写判定
    if (!isAdminAccessAllowed(user)) {
      return { ok: false as const, error: 'Forbidden', status: 403 }
    }

    // ③ 无 sid 无法做吊销核对 → 拒绝（与原实现一致）
    if (typeof remote.sid !== 'string' || !remote.sid) {
      return { ok: false as const, error: 'Unauthorized', status: 401 }
    }
    const sessionSid = remote.sid
    const issuedAt = typeof remote.issuedAt === 'number' ? remote.issuedAt : undefined
    const passwordVersion = typeof remote.passwordVersion === 'number' ? remote.passwordVersion : undefined

    // ④ 身份规范化
    const identity = canonicalUserId({ id: user.id })
    if (!identity) return { ok: false as const, error: 'Unauthorized', status: 401 }

    // ⑤ 防串号（原 token.sub !== session.user.id 的等价断言）：api 侧已按
    //    x-navhub-subject 做过一次常量时间比对，这里再要求 userId 与本次身份一致。
    const verified = checkScope.verified
    const alreadyChecked = Boolean(
      verified &&
        verified.sid === sessionSid &&
        verified.identity === identity &&
        verified.issuedAt === issuedAt &&
        verified.passwordVersion === passwordVersion,
    )
    if (!alreadyChecked) {
      // ⑥ 吊销核对：异常/null 一致拒绝
      const revoked = await hubSessionRevoked(sessionSid, identity, issuedAt, passwordVersion).catch(() => null)
      if (revoked !== false) {
        return { ok: false as const, error: 'Unauthorized', status: 401 }
      }
      checkScope.verified = { sid: sessionSid, identity, issuedAt, passwordVersion }
    }

    const githubToken = getServerGithubToken(user.id) || process.env.GITHUB_PAT || ''
    const session = {
      user: { id: userId, email: user.email ?? null, name: user.name ?? null },
    }
    return {
      ok: true as const,
      session,
      user: { id: userId, email: user.email ?? null, name: user.name ?? null },
      githubToken,
    }
  })
}
