/**
 * 本地类型别名，替代 next-auth 的类型导入（ADR-0012 P2 · 双签约束①）。
 *
 * 为什么不直接 `Record<string, unknown>`：那会让 callbacks / providers / pages 的
 * 字段校验全部失效——authConfig 是三处守卫（proxy / admin layout / verifyAdminSession）
 * 的唯一口径，类型退化成 any-like 等于把契约交给运行时才发现。
 * 这里显式列出本仓实际用到的字段，多一个字段就编译报错，是有意的窄。
 */
type NextAuthConfig = {
  secret: string
  trustHost: boolean
  providers: unknown[]
  callbacks: {
    authorized: (args: {
      auth: { user?: AdminUserLike } | null
      request: { nextUrl: { pathname: string } }
    }) => boolean
    jwt: (args: { token: AuthTokenShape; user?: AuthUserShape | null; account?: { provider?: string; access_token?: string } | null }) => Promise<AuthTokenShape> | AuthTokenShape
    session: (args: { session: AuthSessionShape; token: AuthTokenShape }) => Promise<AuthSessionShape> | AuthSessionShape
  }
  pages: { signIn: string }
}

/**
 * JWT 载荷形状（替代 next-auth 的 `interface JWT` 模块增强）。
 *
 * 为什么必须显式列出：原先是 next-auth 的 `JWT` 接口提供这些字段的类型，
 * 换成 `Record<string, unknown>` 后 `token.sub` 变成 unknown，赋值时全部报错。
 * 显式声明 = 保留原有的类型安全，而不是用 as 糊过去。
 */
interface AuthTokenShape {
  sub?: string
  role?: string
  provider?: string
  sid?: string
  issuedAt?: number
  passwordVersion?: number
  [key: string]: unknown
}

/** 登录用户形状（替代 next-auth 的 `interface User` 模块增强）。 */
interface AuthUserShape {
  id?: string
  role?: string
  name?: string | null
  email?: string | null
  passwordVersion?: number
  accessToken?: string
}

/** 会话形状：本仓只消费 user 上的这几个字段（与原 next-auth 增强后的形状一致）。 */
export interface AuthSessionShape {
  user?: {
    id?: string
    role?: string
    provider?: string | null
    name?: string | null
    email?: string | null
  } | null
  expires?: string
}

/** 兼容别名：既有代码用 `Session` 这个名字，保留以便平滑迁移。 */
type Session = AuthSessionShape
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
 * 配置方式（逗号分隔，只接受邮箱）：
 *   NAVHUB_ADMIN_IDS=you@example.com,admin@example.com
 * R56（2026-12-05 安全审计）：白名单条目只接受邮箱格式。登录名条目
 * （如 GitHub 用户名）会被忽略——管理员判定不再用用户可控的显示名
 * （`user.name`）做回退比对，登录名须走邮箱口径重新登记。
 * 未配置时的策略：所有环境一律拒绝（fail-closed）；仅本地非生产开发
 * 可用显式 NAVHUB_ALLOW_DEV_ADMIN=1 opt-in（见下）。
 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ADMIN_IDS_RAW = (process.env.NAVHUB_ADMIN_IDS || '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean)
const ADMIN_IDS = ADMIN_IDS_RAW.filter((s) => EMAIL_RE.test(s))
if (ADMIN_IDS_RAW.length > ADMIN_IDS.length) {
  console.warn(
    `NAVHUB_ADMIN_IDS 含 ${ADMIN_IDS_RAW.length - ADMIN_IDS.length} 条非邮箱条目，已忽略：白名单只接受邮箱格式（登录名须登记对应邮箱）`,
  )
}
/**
 * 「非生产」而不是「development」：本地用 `node` 直跑时 NODE_ENV 常常是 undefined，
 * 与 verifyAdminSession 的既有豁免口径（`NODE_ENV !== 'production'`）保持一致。
 */
const IS_NON_PRODUCTION = process.env.NODE_ENV !== 'production'

/**
 * R50（2026-12-05 安全审计）：白名单缺省在所有环境一律拒绝，
 * 仅本地回环开发用显式 NAVHUB_ALLOW_DEV_ADMIN=1 opt-in。
 * 生产环境即使置了该开关也一律忽略（部署期误留开关不得打开管理口）。
 * 回环绑定本身是部署形态，本模块无法从环境变量验证，opt-in 的含义是
 * 「操作者明确知道这台开发机在放宽管理员判定」。
 */
const ALLOW_DEV_ADMIN = process.env.NAVHUB_ALLOW_DEV_ADMIN === '1' && IS_NON_PRODUCTION
if (ALLOW_DEV_ADMIN) {
  console.warn('NAVHUB_ALLOW_DEV_ADMIN=1：未配置管理员白名单时任意登录用户即管理员（仅限本地开发，生产自动忽略）')
} else if (process.env.NAVHUB_ALLOW_DEV_ADMIN === '1' && !IS_NON_PRODUCTION) {
  console.warn('NAVHUB_ALLOW_DEV_ADMIN=1 在生产环境已被忽略：白名单缺省一律拒绝')
}

/**
 * 启动期可观测告警（W334）：生产环境未配置管理员白名单时 fail-closed，
 * 必须让运维在日志里看得见「还没配」，而不是等到后台全 403 才发现。
 * 6a5260f29 的注释承诺了这条告警但代码从未实现，此处补回。
 */
if (!IS_NON_PRODUCTION && ADMIN_IDS.length === 0 && !process.env.NEXT_PHASE) {
  console.warn('未配置 NAVHUB_ADMIN_IDS：管理员入口将拒绝全部请求（生产 fail-closed，配置后重启即可）')
}

// 身份标识是否在管理员白名单内（大小写不敏感），空值返回 false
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
 * 凭证管理员只由固定邮箱识别（`admin@navhub.local`）；固定 id 放行已删除（R57），
 * 白名单只接受邮箱条目（R56），白名单缺省时仅本地开发 opt-in 放行（R50）。
 */
export function isAdminAccessAllowed(user: AdminUserLike | null | undefined): boolean {
  if (!user) return false
  // R57：删除 `id === 'admin'` 固定放行。凭证管理员改走白名单邮箱；
  // JWT 回调不再签发 sub='admin'（见下），该分支已无合法签发来源。
  //
  // P0-2（2026-12-08 扫描）：这个固定邮箱是无条件放行，生产部署只要库里有
  // 这个账号（或有人把 profile 邮箱改成它）就是管理员。现在只在非生产环境，
  // 或显式生产构建 E2E（NAVHUB_E2E_PROD=1，与 admin-seed 的播种口径一致）
  // 才认这个邮箱；生产部署请走 NAVHUB_ADMIN_IDS 白名单。
  if (user.email === 'admin@navhub.local' && (IS_NON_PRODUCTION || process.env.NAVHUB_E2E_PROD === '1')) {
    return true
  }
  if (ADMIN_IDS.length === 0) return ALLOW_DEV_ADMIN
  // R56：管理员判定只用 email，删除 `|| user.name` 回退——name 是注册时
  // 自填的显示名，用户可控；email 为空的会话路径静态未发现可达项
  //（user.email 列 NOT NULL，见 security-fix 笔记），仍按纵深收紧。
  return isAdminIdentity(user.email)
}

/**
 * 安全 Secret 解析器。
 *
 * 历史行为：缺失显式 AUTH_SECRET 时静默回退到写死在仓库里的开发密钥。
 * 风险：生产环境如此回退 = session 签名密钥公开可查，任何人可伪造管理员
 * session cookie 直接登录后台（升级改造方案 P0-1）。
 *
 * 现在的策略（R51，2026-12-05 安全审计：DEV_FALLBACK_SECRET 已删除，
 * 仓库里不再留任何写死密钥）：
 * - 缺失显式 secret 时生成一次性随机密钥（当前进程有效，重启即换）——
 *   本地开发行为仍可用，session 不跨重启保留；
 * - `next build` 期（NEXT_PHASE=phase-production-build）同样用随机密钥，
 *   构建期不持有 secret 是常态，运行时才强制；
 * - 生产运行期（next start / node 直跑）四个来源全部缺失时直接抛错——
 *   拒绝启动好过带着公开密钥裸奔。
 * 随机源用 Web Crypto（globalThis.crypto），本文件会被编进 edge 运行时，
 *   不得改用 node:crypto。
 */
const IS_PRODUCTION = process.env.NODE_ENV === 'production'
// next build 期间 Next 会置该变量；此阶段不强制 secret（见上方注释）
const IS_NEXT_BUILD = process.env.NEXT_PHASE === 'phase-production-build'

const explicitSecret =
  process.env.AUTH_SECRET ||
  process.env.NEXTAUTH_SECRET ||
  process.env.NAVHUB_SESSION_SECRET

if (IS_PRODUCTION && !IS_NEXT_BUILD && !explicitSecret) {
  throw new Error(
    '[navhub] 生产环境必须显式设置 AUTH_SECRET（或 NEXTAUTH_SECRET / NAVHUB_SESSION_SECRET，>=32 字符随机值）。' +
      '已拒绝使用仓库内的开发回退密钥启动——该值公开可查，会导致 session 可被伪造签发。'
  )
}

/** 一次性随机密钥：32 字节 Web Crypto 随机数，hex 编码（64 字符）。 */
function randomOneTimeSecret(): string {
  const bytes = new Uint8Array(32)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export const authSecret = explicitSecret || randomOneTimeSecret()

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

// 从 JWT token 里抽出会话治理字段（sid、签发时间、密码版本），只取类型合法的字段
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
    // 路由守卫：/admin 下按放行矩阵校验管理员身份，其余路径一律放行
    authorized({ auth, request: { nextUrl } }) {
      const isOnAdmin = nextUrl.pathname.startsWith('/admin')

      if (isOnAdmin) {
        // 与 proxy.ts / verifyAdminSession 共用同一份放行矩阵（P1-11）
        return isAdminAccessAllowed(auth?.user as AdminUserLike | undefined)
      }

      return true
    },
    // JWT 回调：同步 provider/角色/sub，签发 sid 与 issuedAt，校验密码版本；OAuth access_token 只留服务端，绝不写进 token
    async jwt({ token, user, account }) {
      // 不把 OAuth access_token 写进 JWT：token 只留服务端（见 lib/auth.ts 的
      // EncryptedServerTokenStore）。本 callbacks 被 proxy.ts 的 NextAuth 实例复用，
      // 若在此写入会随会话 cookie 下发到浏览器，扩大 XSS/失陷面；且与 auth.ts 的
      // jwt 回调口径分叉。session 回调也不消费该字段（github.ts 走 GITHUB_PAT 回退）。
      if (account?.provider) token.provider = account.provider
      if (user) {
        // 与 lib/auth.ts 保持一致：不把 role 默认成 'admin'（否则等于绕过白名单）。
        token.role = (user as { role?: string }).role
        // R57：删除 `|| 'admin'` 兜底。无 id 即不签发 sub（session 回调要求
        // token.sub 存在才会放行，见下），绝不把无 id 用户变成凭证管理员。
        token.sub = user.id || token.sub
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
    // Session 回调：把 token 的 id/角色/provider 同步到会话，并做 sid 与吊销核对；核对失败或无 sid 时返回无效会话（fail-closed）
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
