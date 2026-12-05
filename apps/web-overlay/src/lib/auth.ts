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

  // 取 OAuth token 加密密钥：AUTH_SECRET 经 scrypt 派生 32 字节，派生结果缓存复用
  private getEncryptionKey(): Buffer {
    if (!this.keyCache) {
      // R51：删除硬编码回退常量 'navhub-token-storage-default-key'——公开密钥
      // 加密用户 token 等于没加密。有显式密钥时用它派生；缺失时生成一次性进程内
      // 随机密钥（不抛错：P2 后本 store 已无写入点，get 恒为 undefined；将来恢复
      // 写入点时调用方必须显式配密钥，否则 token 只在单进程内可解）。
      const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || process.env.NAVHUB_SESSION_SECRET
      this.keyCache = secret
        ? scryptSync(secret, 'navhub-oauth-server-token-salt', 32)
        : randomBytes(32)
    }
    return this.keyCache
  }

  // 加密保存某用户的 OAuth token（AES-256-GCM，随机 IV）：空值直接返回，超上限时按 LRU 丢弃最早条目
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

  // 取某用户的 OAuth token 并解密：过期或解密失败时删除该条目并返回 undefined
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

  // 清空内存里缓存的全部 OAuth token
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
  provider?: unknown
}

/**
 * 经 HTTP 读当前请求的会话（取代原先进程内的 `auth()`）。
 *
 * fail-closed：无 cookie / 非 2xx / 解析失败 / 字段缺失 一律返回 null，
 * 由 verifyAdminSession 转成 401。**绝不**在失败时放行。
 */
async function readRemoteSession(cookie: string): Promise<RemoteSession | null> {
  if (!cookie) return null
  try {
    // auth-nh/session 要求 X-Navhub-Subject 与会话 user.id 一致（防串号）：
    // 先经 better-auth get-session 验 cookie 取 user.id，再带 subject 读治理会话。
    const sessRes = await fetch(apiBase() + '/api/auth/get-session', {
      method: 'GET',
      headers: { cookie, accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!sessRes.ok) return null
    const sess = (await sessRes.json()) as { user?: { id?: unknown } } | null
    const subject = typeof sess?.user?.id === 'string' ? sess.user.id : ''
    if (!subject) return null
    const res = await fetch(apiBase() + '/api/auth-nh/session', {
      method: 'GET',
      headers: { cookie, accept: 'application/json', 'x-navhub-subject': subject },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return null
    const data = (await res.json()) as RemoteSession
    if (typeof data.userId !== 'string' || !data.userId) return null
    return data
  } catch {
    return null
  }
}

interface AdminSessionResult {
  ok: true
  session: { user: { id: string; email?: string | null; name?: string | null; provider?: string | null } }
  user: { id: string; email?: string | null; name?: string | null; role?: string; provider?: string | null }
  githubToken: string
}

type AdminSessionFailure = { ok: false; error: string; status: number }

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

    // ④ 身份规范化（provider 来自 better-auth account.provider_id：
    //    邮箱用户 'credential' → 'credentials'；缺省会误加 github: 前缀串号）
    const identity = canonicalUserId({
      id: user.id,
      provider: typeof remote.provider === 'string' ? remote.provider : null,
    })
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
      const revoked = await hubSessionRevoked(sessionSid, identity, issuedAt, passwordVersion).catch(() => {
        // 冗余兜底（不是吞错放行）：hubSessionRevoked 内部已 catch 网络/超时/解析失败并返回
        // null，其契约就是 boolean | null（null = 核对不可用）。这里只防它意外 reject 把异常
        // 抛进请求链路；null 与「核对不可用」同义，紧接着 `revoked !== false` 一律 401，
        // 即 fail-closed——所以吞掉的是异常外壳，不是吊销结论，方向是拒绝而非放行。
        return null
      })
      if (revoked !== false) {
        return { ok: false as const, error: 'Unauthorized', status: 401 }
      }
      checkScope.verified = { sid: sessionSid, identity, issuedAt, passwordVersion }
    }

    const githubToken = getServerGithubToken(user.id) || process.env.GITHUB_PAT || ''
    // provider 必须随会话返回：hub 代理 prechecked 分支用 canonicalUserId(user)
    // 派生身份，缺 provider 会误加 github: 前缀，与 public 路由的 credentials:
    // 身份分裂（插件导入归属与作者发版校验对不上，E2E 实测 403）。
    const provider = typeof remote.provider === 'string' ? remote.provider : null
    const session = {
      user: { id: userId, email: user.email ?? null, name: user.name ?? null, provider },
    }
    return {
      ok: true as const,
      session,
      user: { id: userId, email: user.email ?? null, name: user.name ?? null, provider },
      githubToken,
    }
  })
}
