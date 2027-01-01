/**
 * 一次性 CSRF token（R06，2026-12-05 安全审计 W3）。
 *
 * 定位：Origin/Referer 校验是写请求的第一道集中防线（见 `hub-proxy.ts` 的
 * `checkWriteOrigin`）；本模块是叠加在**敏感写操作**上的第二道防线——
 * 即使出现同站攻击面（子域名托管内容、站内 XSS、未来新增的 GET 型变异端点），
 * 没有一次性 token 也发不出备份恢复这类高危写请求。
 *
 * 机制：同步器 token，会话绑定 + 单次使用 + 短 TTL。
 *   - 签发：`POST /api/csrf-token`（须登录），token 绑定调用方的 canonical 身份；
 *   - 校验：敏感写请求在 `x-csrf-token` 头里携带，服务端 `consumeCsrfToken`
 *     核对「存在 + 身份一致 + 未过期」，核对后立即删除（一次一用）；
 *   - 失败一律 403，不区分「缺 token / 错身份 / 已用过 / 已过期」（不给枚举口子）。
 *
 * 诚实边界：
 *   - 存储是进程内 Map：本站是单实例自托管（`next start`），够用；
 *     多实例部署须换成共享存储（Redis/DB），否则一个实例签发的 token 在另一个
 *     实例上验不过。换存储时只改本文件，不动调用方。
 *   - token 本身不代替 Origin 校验：两者是两道独立的防线，缺一不可。
 */

export const CSRF_TOKEN_HEADER = 'x-csrf-token'

/** token 有效期：10 分钟。恢复向导是人机交互流程，10 分钟绰绰有余；过期重取即可。 */
export const CSRF_TOKEN_TTL_MS = 10 * 60 * 1000

/** 进程内 token 上限：超限时淘汰最早过期的一条，避免长期运行下无界增长。 */
export const MAX_CSRF_TOKENS = 1000

/**
 * 单身份未用 token 上限：超限时淘汰该身份自己最早过期的一条。
 * 没有这一层时，任一登录账号连发签发请求即可灌满全局池、淘汰他人
 * （尤其管理员）待用的 token，使其敏感写操作无故 403；正常人机流程
 * 同一时刻只需个位数 token，10 条绰绰有余。
 */
export const MAX_CSRF_TOKENS_PER_IDENTITY = 10

interface StoredToken {
  identity: string
  expiresAt: number
}

const tokenStore = new Map<string, StoredToken>()

function base64UrlEncode(bytes: Uint8Array): string {
  // 不用 Buffer：保持 edge/node 双运行时可用。
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** 生成 256 bit 随机 token（Web Crypto，edge/node 通用）。 */
export function generateCsrfTokenValue(): string {
  const bytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(bytes)
  return base64UrlEncode(bytes)
}

function sweepExpiredCsrfTokens(now: number): void {
  for (const [token, stored] of tokenStore) {
    if (stored.expiresAt <= now) tokenStore.delete(token)
  }
}

/**
 * 签发一个绑定到 `identity`（canonical 身份，如 `github:<id>`）的一次性 token。
 * 调用方须先验过登录会话；identity 为空时拒绝签发。
 */
export function issueCsrfToken(identity: string): string | null {
  const id = (identity ?? '').trim()
  if (!id) return null
  const now = Date.now()
  sweepExpiredCsrfTokens(now)
  // 每身份上限：先淘汰自己最早过期的一条，绝不因单账号灌池挤掉他人 token。
  let ownCount = 0
  let ownOldest: string | null = null
  let ownMin = Infinity
  for (const [token, stored] of tokenStore) {
    if (stored.identity !== id) continue
    ownCount++
    if (stored.expiresAt < ownMin) {
      ownMin = stored.expiresAt
      ownOldest = token
    }
  }
  if (ownCount >= MAX_CSRF_TOKENS_PER_IDENTITY && ownOldest) {
    tokenStore.delete(ownOldest)
  }
  if (tokenStore.size >= MAX_CSRF_TOKENS) {
    // 淘汰最早过期的一条（Map 按插入顺序排列，过期时间不保证同序，故全量找最小值）。
    let oldest: string | null = null
    let min = Infinity
    for (const [token, stored] of tokenStore) {
      if (stored.expiresAt < min) {
        min = stored.expiresAt
        oldest = token
      }
    }
    if (oldest) tokenStore.delete(oldest)
  }
  const token = generateCsrfTokenValue()
  tokenStore.set(token, { identity: id, expiresAt: now + CSRF_TOKEN_TTL_MS })
  return token
}

/** 常量时间比较：token 身份比对不用 `===` 短路，避免时序侧信道。 */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/**
 * 消费 token：存在 + 身份一致 + 未过期才返回 true，且无论成败都删除该 token
 * （一次一用；重放已用过的 token 与猜 token 一样返回 false）。
 */
export function consumeCsrfToken(token: string | null | undefined, identity: string | null | undefined): boolean {
  if (!token || !identity) return false
  const stored = tokenStore.get(token)
  // 先删后判：过期/错身份的 token 也不留给重试枚举。
  if (stored) tokenStore.delete(token)
  if (!stored) return false
  if (stored.expiresAt <= Date.now()) return false
  return constantTimeEqual(stored.identity, identity)
}

/**
 * 哪些写操作必须叠加一次性 token（R06 敏感写操作清单）。
 *
 * 当前覆盖经 `/api/hub/*` 可达的备份恢复（`POST /api/backup/restore` 与
 * `/api/backup/restore/async`，scope=admin，全库覆盖）、加密导出与密钥轮换
 * （`POST /api/backup/export` 全库导出、`POST /api/backup/rewrap` 口令轮换）
 * 与直连端点 `POST /api/navigation/restore`（覆盖 navigation.json 并提交 GitHub）。
 * 预演（`?dryRun=true`）同样要 token：它与真恢复走同一条 handler，
 * 只靠 query 区分，不值得为「读多写少」留一个同路径的例外口子。
 *
 * 待接续（机制已就绪，落点不在本 lane 的独占文件内，见 W3 笔记）：
 *   - `POST /api/me/tokens`（建个人令牌）与 `DELETE /api/me`（注销账号）
 *     走 `/api/me/*` 代理，须在该路由的 forward() 里调同一组函数。
 *   - 新增长危写操作时把路径加进这里，而不是在各路由里另起一套 token 校验。
 */
export function requiresCsrfToken(cleanPath: string[], method: string): boolean {
  const m = (method ?? '').toUpperCase()
  if (m !== 'POST' && m !== 'PUT' && m !== 'PATCH' && m !== 'DELETE') return false
  if (cleanPath.length < 2) return false
  if (cleanPath[0] === 'backup' && cleanPath[1] === 'restore') return true
  if (cleanPath[0] === 'backup' && (cleanPath[1] === 'export' || cleanPath[1] === 'rewrap')) return true
  if (cleanPath[0] === 'navigation' && cleanPath[1] === 'restore') return true
  return false
}

/** 仅供测试重置进程内 token 存储（约定同 `__resetCspRateLimiter`）。 */
export function __clearCsrfTokens(): void {
  tokenStore.clear()
}
