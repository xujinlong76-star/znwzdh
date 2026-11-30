import type { NextAuthConfig, Session } from 'next-auth'
import { canonicalUserId } from './me-identity'
// 从 hub-session-check 取而不是 ./server/hub：后者经 ssrf-guard 静态 import 了
// node:dns/promises 等 6 个 native 模块，而本文件会被 edge 页面经 proxy.ts /
// admin/layout.tsx 一起编进 edge 运行时 —— 一旦经过 server/hub，生产构建在
// Collecting page data 阶段报 "Failed to load external module node:dns/promises"。
// 拆出的 hub-session-check 只依赖 Web Crypto 与标准 fetch，Node / edge 通吃。
import { hubSessionRevoked } from './server/hub-session-check'

/**
 * 后台管理员白名单。
 *
 * 此前只校验「是否已登录」——任何 GitHub 账号登录即可进入 /admin 增删导航、
 * 提交写仓库，属横向越权。这里改为必须命中白名单才放行。
 * 配置方式（逗号分隔，支持 GitHub 登录名或邮箱）：
 *   NAVHUB_ADMIN_IDS=your-github-login,you@example.com
 * 未配置时的策略：生产与测试环境一律拒绝（fail-closed），仅显式开发环境
 * （NODE_ENV=development）放行以便本地调试。NODE_ENV 未设置或非法值时
 * 模块导入即抛错（见下方 S-01 校验），「未设置」不再等同于开发环境。
 */
const ADMIN_IDS = (process.env.NAVHUB_ADMIN_IDS || '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean)
/**
 * 显式开发环境才算「非生产」：NODE_ENV 未设置时不再默认为开发（S-01）。
 * 启动期校验已保证 NODE_ENV 只能是 production / development / test 三值之一，
 * 因此这里 `=== 'development'` 与旧的 `!== 'production'` 在合法输入下唯一的区别
 * 是测试环境：测试也不再享受开发豁免，未配白名单即拒绝。
 */
const IS_NON_PRODUCTION = process.env.NODE_ENV === 'development'

/**
 * S-01 启动期校验：NODE_ENV 是四处安全门的唯一区分依据（白名单空缺口径、
 * 会话密钥回退、默认口令/bypass 总闸、API authRequired 默认值），且旧代码把
 * 「未设置」等同于「开发」——裸 `node` 直跑或漏配一次即全部 fail-open。
 * 因此 NODE_ENV 必须显式为 production / development / test 三值之一，否则
 * 拒绝启动。`next build` 期（NEXT_PHASE）豁免：构建期不持有 secret、不跑服务，
 * 且 Next 会自行置 NODE_ENV=production；运行期绝无豁免。
 */
const IS_NEXT_BUILD = process.env.NEXT_PHASE === 'phase-production-build'
if (
  !IS_NEXT_BUILD &&
  process.env.NODE_ENV !== 'production' &&
  process.env.NODE_ENV !== 'development' &&
  process.env.NODE_ENV !== 'test'
) {
  throw new Error(
    '[navhub] NODE_ENV 必须显式设置为 production / development / test 之一，' +
      `未设置或非法值拒绝启动（当前值：${process.env.NODE_ENV ?? '未设置'}）。` +
      '「未设置」不再等同于开发环境：裸 node 直跑、漏配一次即全部安全门 fail-open。'
  )
}

export function isAdminIdentity(identity?: string | null): boolean {
  if (!identity) return false
  return ADMIN_IDS.includes(identity.toLowerCase())
}

export interface AdminUserLike {
  id?: string
  email?: string | null
  name?: string | null
  role?: string
}

/**
 * 管理员放行矩阵 —— **唯一口径**。
 *
 * 三处调用方：`authConfig.callbacks.authorized`（页面层）、`proxy.ts`（/admin 路由）、
 * `verifyAdminSession`（API 守卫）。此前三处各写一份判定，最松的那份决定实际权限：
 * proxy 只判「已登录」，于是 API 关了、页面还进得去（P1-11）。
 *
 * 刻意**不看 role**：jwt 回调历史上把 role 默认成 'admin'，旧 session 可能仍带这个值；
 * 凭证管理员由固定 id / 固定邮箱识别（见 lib/auth.ts 的 jwt 回调）。
 */
export function isAdminAccessAllowed(user: AdminUserLike | null | undefined): boolean {
  if (!user) return false
  if (user.id === 'admin' || user.email === 'admin@navhub.local') return true
  if (ADMIN_IDS.length === 0) return IS_NON_PRODUCTION
  return isAdminIdentity(user.email || user.name)
}

/**
 * 安全 Secret 解析器（S-03）。
 *
 * 历史行为：缺失显式 AUTH_SECRET 时静默回退到写死在仓库里的开发密钥。
 * 风险：生产环境如此回退 = session 签名密钥公开可查，任何人可伪造管理员
 * session cookie 直接登录后台（升级改造方案 P0-1）。
 *
 * 现在的策略（2026-11-30 codefix-auth：回退值已从仓库删除）：
 * - 任何运行环境（生产 / 开发 / 测试）缺失显式 secret 一律抛错拒启——
 *   开发环境同样必配，请在 `.env.local` 里放一段随机值（见 .env.example）；
 * - `next build` 期（NEXT_PHASE=phase-production-build）豁免：构建期
 *   不持有 secret 是常态，运行时才强制；构建期用一次性随机值占位，该值只
 *   参与构建期模块求值，永不签发真实会话；
 * - 服务端令牌仓不再复用本密钥：见 lib/auth.ts 的 EncryptedServerTokenStore，
 *   它改用独立环境变量 NAVHUB_TOKEN_STORE_KEY（未配时用进程内一次性随机密钥）。
 */
const explicitSecret =
  process.env.AUTH_SECRET ||
  process.env.NEXTAUTH_SECRET ||
  process.env.NAVHUB_SESSION_SECRET

// 构建期一次性随机占位：只为让构建期模块求值通过，永不用于签发会话。
const buildOnlySecret = IS_NEXT_BUILD
  ? `build-only-${globalThis.crypto.randomUUID()}${globalThis.crypto.randomUUID()}`
  : null

if (!explicitSecret && !buildOnlySecret) {
  throw new Error(
    '[navhub] 必须显式设置 AUTH_SECRET（或 NEXTAUTH_SECRET / NAVHUB_SESSION_SECRET，>=32 字符随机值）。' +
      '开发环境同样必配（写进 .env.local，不要提交进仓库）。' +
      '缺失 secret 即拒绝启动——仓库内不再保留任何回退密钥。'
  )
}

export const authSecret = explicitSecret ?? buildOnlySecret ?? ''

if (!process.env.AUTH_SECRET) {
  process.env.AUTH_SECRET = authSecret
}

/** Auth.js 运行时会用 null 会话响应登出，但其 beta 类型只声明 Session。 */
function invalidSession(): Session {
  return null as unknown as Session
}

export interface SessionGovernance {
  sid?: string
  issuedAt?: number
  passwordVersion?: number
}

export function sessionGovernanceFromToken(token: object): SessionGovernance {
  // 接受 object 而非直接依赖 JWT 类型：overlay/web 并存时 NextAuth 的模块增强
  // 可能解析到两份 JWT 声明，运行时形状则始终由本项目的 sid/issuedAt/版本字段构成。
  const source = token as { sid?: unknown; issuedAt?: unknown; passwordVersion?: unknown }
  const governance: SessionGovernance = {}
  if (typeof source.sid === 'string') governance.sid = source.sid
  if (typeof source.issuedAt === 'number') governance.issuedAt = source.issuedAt
  if (typeof source.passwordVersion === 'number') governance.passwordVersion = source.passwordVersion
  return governance
}

export const authConfig = {
  secret: authSecret,
  trustHost: true,
  providers: [],
  callbacks: {
    authorized({ auth, request: { nextUrl } }) {
      const isOnAdmin = nextUrl.pathname.startsWith('/admin')

      if (isOnAdmin) {
        // 与 proxy.ts / verifyAdminSession 共用同一份放行矩阵（P1-11）
        return isAdminAccessAllowed(auth?.user as AdminUserLike | undefined)
      }

      return true
    },
    async jwt({ token, user, account }) {
      // 不把 OAuth access_token 写进 JWT：token 只留服务端（见 lib/auth.ts 的
      // EncryptedServerTokenStore）。本 callbacks 被 proxy.ts 的 NextAuth 实例复用，
      // 若在此写入会随会话 cookie 下发到浏览器，扩大 XSS/失陷面；且与 auth.ts 的
      // jwt 回调口径分叉。session 回调也不消费该字段（github.ts 走 GITHUB_PAT 回退）。
      if (account?.provider) token.provider = account.provider
      if (user) {
        // 与 lib/auth.ts 保持一致：不把 role 默认成 'admin'（否则等于绕过白名单）。
        token.role = (user as { role?: string }).role
        // S-05：sub 缺失时不得默认成 'admin'——缺失身份应拒绝签发，而不是默认
        // 成最高权限身份。user.id 与既有 token.sub 都缺失时返回 null（拒发 token）。
        token.sub = user.id || token.sub
        if (!token.sub) return null
        token.issuedAt = Date.now()
        const passwordVersion = (user as { passwordVersion?: number }).passwordVersion
        if (typeof passwordVersion === 'number' && Number.isInteger(passwordVersion) && passwordVersion >= 0) {
          token.passwordVersion = passwordVersion
        } else {
          delete token.passwordVersion
        }
      }
      if (!token.sid) token.sid = globalThis.crypto.randomUUID()
      return token
    },
    async session({ session, token }) {
      if (session?.user && token.sub) {
        ;(session.user as { id?: string }).id = token.sub
        if (typeof token.role === 'string') {
          ;(session.user as { role?: string }).role = token.role
        }
        if (typeof token.provider === 'string') {
          ;(session.user as { provider?: string }).provider = token.provider
        }
        // proxy.ts 与 edge admin layout 也使用这份配置。所有已登录会话都必须
        // 有 sid 且能从中枢取得明确结论；OAuth 不再拥有 fail-open 例外。
        const { sid, issuedAt, passwordVersion } = sessionGovernanceFromToken(token)
        if (!sid) return invalidSession()
        const provider = typeof token.provider === 'string' ? token.provider : undefined
        const identity = canonicalUserId({ id: token.sub, provider })
        if (!identity) return invalidSession()
        const revoked = await hubSessionRevoked(sid, identity, issuedAt, passwordVersion).catch(() => {
          // 核对异常按不可用处理，随后统一 fail-closed。
          return null
        })
        if (revoked !== false) return invalidSession()
      }
      return session
    }
  },
  pages: {
    signIn: '/auth/signin'
  }
} satisfies NextAuthConfig
