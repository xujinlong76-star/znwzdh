/**
 * 管理守卫语义锁定测试（升级改造方案 P0-3）。
 *
 * 修的是什么：同一个仓库里曾经并存两套管理员判定口径——
 *   - `lib/auth.ts` 的 verifyAdminSession：未配白名单时「仅非生产环境放行」，生产 fail-closed；
 *   - `lib/admin-guard.ts` 的 requireAdmin：自己维护一份 ADMIN_IDS 副本，未配置时
 *     **任何已登录用户都放行且不区分环境**（文件头还写着「渐进收紧，避免未配置时误伤既有部署」）。
 * 于是：部署开了 GitHub OAuth 却没配 NAVHUB_ADMIN_IDS 时，任何能登录的人都能调
 * /api/admin/*（admin/stats、submissions 投稿队列、投稿审核通过/拒绝）。两套口径并存时，
 * 永远是更松的那个说了算。
 *
 * 现在的要求：requireAdmin 复用 verifyAdminSession（唯一口径）；生产未配白名单 403；
 * 未配置白名单时所有环境一律拒绝（R50，2026-12-05 安全审计收尾：此前开发环境
 * 「未配置即放行」的豁免已收紧为显式 NAVHUB_ALLOW_DEV_ADMIN=1 opt-in，且生产
 * 置了该开关也被忽略）；白名单只接受邮箱条目（R56，登录名条目会被丢弃）；
 * `id === 'admin'` 固定放行已删除（R57，凭证管理员改走 admin@navhub.local
 * 固定邮箱）；并且未配置这件事必须在启动期看得见。
 *
 * 本测试断言的是**守卫语义**（放行/拒绝矩阵 + 启动告警），不是实现细节字符串——
 * 只有最后一节「口径唯一性」刻意做源码断言，防止有人再往 admin-guard 里塞第二份
 * 白名单副本。改实现需同步本文件。
 *
 * 为什么 mock next-auth：本仓 vitest 跑在 node 环境，next-auth 在 pnpm store 里解析
 * `next/server` 会直接抛 "Cannot find module"（同目录 admin-auth-source-guard.test.ts
 * 也据此只做源码守卫）。这里只替换 NextAuth 工厂与两个 provider，让真实的
 * verifyAdminSession / requireAdmin 逻辑在受控 session 下跑起来。
 */
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

/** 受控 session：verifyAdminSession 经 HTTP 读会话时由下面的 fetch 桩返回它 */
const SESSION = vi.hoisted(() => ({
  current: null as null | { user?: Record<string, unknown> },
}))

vi.mock('next-auth', () => ({
  default: () => ({
    auth: async () => SESSION.current,
    handlers: { GET: () => {}, POST: () => {} },
  }),
}))
vi.mock('next-auth/providers/github', () => ({
  default: (o: Record<string, unknown>) => ({ ...o, id: 'github' }),
}))
vi.mock('next-auth/providers/credentials', () => ({
  default: (o: Record<string, unknown>) => ({ ...o, id: 'credentials' }),
}))
// DS1204-D：auth P2 原子切换后 verifyAdminSession 不再走 next-auth auth()，
// 改经 headers() 取 cookie → fetch get-session 验 cookie → 带 x-navhub-subject
// 读 auth-nh/session 治理会话。旧 mock 只替换 auth()，真实 headers()/fetch 在
// node 环境直接失败、守卫恒 401（main 基线 ad9623556 实测 7 红）。这里按新
// 会话流打桩 headers + fetch，守卫语义断言（放行矩阵）一字不动。
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ cookie: 'better-auth.session_token=test-token' }),
}))
vi.stubGlobal('fetch', async (input: unknown) => {
  const url = String(input)
  const user = SESSION.current?.user
  if (url.includes('/api/auth/get-session')) {
    if (!user) return new Response('null', { status: 401 })
    return Response.json({ user: { id: user.id, email: user.email ?? null, name: user.name ?? null } })
  }
  if (url.includes('/api/auth-nh/session')) {
    if (!user) return new Response('null', { status: 401 })
    return Response.json({
      userId: user.id,
      email: user.email ?? null,
      name: user.name ?? null,
      sid: 'test-session-sid',
      issuedAt: 1,
      passwordVersion: 0,
      provider: 'github',
    })
  }
  return new Response('not found', { status: 404 })
})
vi.mock('../src/lib/server/hub', () => ({
  hubSessionRevoked: vi.fn(async () => false),
}))
vi.mock('../src/lib/session-governance', () => ({
  readRequestSessionGovernance: vi.fn(async () => ({ sid: 'test-session-sid', issuedAt: 1, passwordVersion: 0 })),
}))

type GuardModule = typeof import('../src/lib/admin-guard')

const HERE = dirname(fileURLToPath(import.meta.url))
/** overlay 与 apps/web 两份布局下都指向包根 */
const ROOT = resolve(HERE, '..')

/** NODE_ENV 在 @types/node 里是只读字面量类型，测试需要动态改写 */
function setEnv(key: string, value: string | undefined) {
  if (value === undefined) delete (process.env as Record<string, string | undefined>)[key]
  else (process.env as Record<string, string | undefined>)[key] = value
}

type LoadOptions = {
  nodeEnv: string
  adminIds?: string
  session?: null | { user?: Record<string, unknown> }
  nextPhase?: string
  /** R50 opt-in：开发环境未配白名单时放行；生产环境置了也被忽略 */
  allowDevAdmin?: string
}

/** 在受控环境下重新加载守卫（白名单与 NODE_ENV 都是模块级读取，必须 import 前设好） */
async function loadGuard(opts: LoadOptions): Promise<GuardModule> {
  vi.resetModules()
  // verifyAdminSession 两步读会话：先 get-session 验 cookie 取 subject，
  // 再带 x-navhub-subject 读 auth-nh/session。桩须两端点都应答，
  // 只应答 auth-nh/session 会让 get-session 404 → 守卫恒 401。
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const user = SESSION.current?.user
    // DS1204-D 后会话读取两步：先 get-session 验 cookie 取 user.id（subject），
    // 再带 x-navhub-subject 读 auth-nh/session 治理字段。stub 按新链路分派，
    // 放行矩阵断言不变。
    if (typeof url === 'string' && url.includes('/api/auth/get-session')) {
      if (!user) return new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } })
      return new Response(JSON.stringify({
        user: { id: String(user.id ?? ''), email: typeof user.email === 'string' ? user.email : null, name: typeof user.name === 'string' ? user.name : null },
        session: { sid: 'test-session-sid', issuedAt: 1 },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    if (typeof url !== 'string' || !url.includes('/api/auth-nh/session')) {
      return new Response('not found', { status: 404 })
    }
    if (!user) return new Response('{}', { status: 401, headers: { 'content-type': 'application/json' } })
    return new Response(JSON.stringify({
      userId: String(user.id ?? ''),
      email: typeof user.email === 'string' ? user.email : null,
      name: typeof user.name === 'string' ? user.name : null,
      sid: 'test-session-sid', issuedAt: 1, passwordVersion: 0, provider: 'github',
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
  SESSION.current = opts.session ?? null
  setEnv('NAVHUB_ADMIN_IDS', opts.adminIds)
  setEnv('NAVHUB_ALLOW_DEV_ADMIN', opts.allowDevAdmin)
  setEnv('NEXT_PHASE', opts.nextPhase)
  setEnv('NODE_ENV', opts.nodeEnv)
  // auth.config 在生产运行期缺 secret 会直接抛错，与本次断言无关，先给足
  setEnv('AUTH_SECRET', 's'.repeat(40))
  return import('../src/lib/admin-guard')
}

/** 一个普通的、已登录但不在白名单里的 GitHub OAuth 用户 */
const githubUser = (over: Record<string, unknown> = {}) => ({
  user: { id: 'gh-12345', email: 'stranger@example.com', name: 'stranger', ...over },
})

let savedNodeEnv: string | undefined
const savedKeys = ['NAVHUB_ADMIN_IDS', 'NAVHUB_ALLOW_DEV_ADMIN', 'NEXT_PHASE', 'AUTH_SECRET'] as const

afterEach(() => {
  setEnv('NODE_ENV', savedNodeEnv)
  for (const k of savedKeys) setEnv(k, undefined)
  SESSION.current = null
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('requireAdmin 放行矩阵（P0-3 唯一口径）', () => {
  it('生产 + 未配置白名单 + 已登录非白名单用户 → 403（核心修复：此前放行）', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const guard = await loadGuard({ nodeEnv: 'production', session: githubUser() })
    const r = await guard.requireAdmin()
    expect(r.ok).toBe(false)
    expect(r.status).toBe(403)
    expect(r.reason).toBe('Forbidden')
  })

  it('开发 + 未配置白名单 + 已登录 → 403（R50：dev 豁免已收紧为显式 opt-in，不再默认放行）', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const guard = await loadGuard({ nodeEnv: 'development', session: githubUser() })
    const r = await guard.requireAdmin()
    expect(r.ok).toBe(false)
    expect(r.status).toBe(403)
    expect(r.reason).toBe('Forbidden')
  })

  it('开发 + 未配置白名单 + NAVHUB_ALLOW_DEV_ADMIN=1 → 放行（R50 opt-in：仅本地开发）', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const guard = await loadGuard({ nodeEnv: 'development', allowDevAdmin: '1', session: githubUser() })
    await expect(guard.requireAdmin()).resolves.toEqual({ ok: true })
  })

  it('生产 + 未配置白名单 + NAVHUB_ALLOW_DEV_ADMIN=1 → 仍 403（R50：生产置开关也被忽略）', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const guard = await loadGuard({ nodeEnv: 'production', allowDevAdmin: '1', session: githubUser() })
    const r = await guard.requireAdmin()
    expect(r.ok).toBe(false)
    expect(r.status).toBe(403)
  })

  it('配置了白名单且命中（邮箱）→ 放行', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const guard = await loadGuard({
      nodeEnv: 'production',
      adminIds: 'koudev,dev@example.com',
      session: githubUser({ email: 'dev@example.com' }),
    })
    await expect(guard.requireAdmin()).resolves.toEqual({ ok: true })
  })

  it('白名单里的登录名条目被丢弃：GitHub 登录名不再放行（R56：白名单只接受邮箱，name 不再比对）', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const guard = await loadGuard({
      nodeEnv: 'production',
      adminIds: 'KouDev',
      session: githubUser({ email: undefined, name: 'koudev' }),
    })
    const r = await guard.requireAdmin()
    expect(r.ok).toBe(false)
    expect(r.status).toBe(403)
  })

  it('配置了白名单但未命中 → 403', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const guard = await loadGuard({
      nodeEnv: 'production',
      adminIds: 'admin@example.com',
      session: githubUser(),
    })
    const r = await guard.requireAdmin()
    expect(r.ok).toBe(false)
    expect(r.status).toBe(403)
  })

  it('未登录 → 401（与调用方「请先登录」分支一致）', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const guard = await loadGuard({ nodeEnv: 'production', adminIds: 'admin@example.com', session: null })
    const r = await guard.requireAdmin()
    expect(r.ok).toBe(false)
    expect(r.status).toBe(401)
    expect(r.reason).toBe('Unauthorized')
  })

  it('凭证管理员靠固定邮箱 admin@navhub.local 放行（R57：放行的是邮箱，不是 id）', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const guard = await loadGuard({
      nodeEnv: 'production',
      adminIds: 'admin@example.com',
      session: { user: { id: 'admin', email: 'admin@navhub.local', name: 'admin' } },
    })
    await expect(guard.requireAdmin()).resolves.toEqual({ ok: true })
  })

  it('id=admin 但邮箱不是凭证邮箱 → 403（R57：id === \'admin\' 固定放行已删除）', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const guard = await loadGuard({
      nodeEnv: 'production',
      adminIds: 'admin@example.com',
      session: { user: { id: 'admin', email: 'stranger@example.com', name: 'admin' } },
    })
    const r = await guard.requireAdmin()
    expect(r.ok).toBe(false)
    expect(r.status).toBe(403)
  })
})

describe('启动期可观测告警（未配白名单必须看得见，而不是等被锁死才发现）', () => {
  it('生产运行期未配置白名单 → 打印 WARN 并写明「管理员入口将拒绝全部请求」', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await loadGuard({ nodeEnv: 'production', session: githubUser() })
    const msg = warn.mock.calls.map((c) => String(c[0])).join('\n')
    expect(msg).toContain('未配置 NAVHUB_ADMIN_IDS')
    expect(msg).toContain('管理员入口将拒绝全部请求')
  })

  it('生产运行期已配置白名单 → 不打告警', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await loadGuard({ nodeEnv: 'production', adminIds: 'dev@example.com', session: githubUser() })
    expect(warn).not.toHaveBeenCalled()
  })

  it('开发环境未配置白名单 → 不打告警（本地开发不该被噪音刷屏）', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await loadGuard({ nodeEnv: 'development', session: githubUser() })
    expect(warn).not.toHaveBeenCalled()
  })

  it('next build 期（NEXT_PHASE）不打告警 → 不污染镜像构建日志', async () => {
    savedNodeEnv = process.env.NODE_ENV
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await loadGuard({
      nodeEnv: 'production',
      nextPhase: 'phase-production-build',
      session: githubUser(),
    })
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('口径唯一性：admin-guard 不得再自带第二份白名单', () => {
  const src = readFileSync(resolve(ROOT, 'src/lib/admin-guard.ts'), 'utf8')

  it('不再自行解析 NAVHUB_ADMIN_IDS / 自行比对身份（注释里提到变量名不算）', () => {
    expect(src).not.toContain('process.env.NAVHUB_ADMIN_IDS')
    expect(src).not.toContain('const ADMIN_IDS')
    expect(src).not.toContain('ADMIN_IDS.includes')
  })

  it('判定委托给 verifyAdminSession，并把 401/403 原样透出', () => {
    expect(src).toContain("from '@/lib/auth'")
    expect(src).toMatch(/await verifyAdminSession\(\)/)
    expect(src).toContain('status: result.status')
    expect(src).toContain('reason: result.error')
    expect(src).toContain('status: 401')
  })

  it('未配置白名单时仅本地开发 opt-in 放行（R50：判定下沉到 auth.config，不再是 IS_NON_PRODUCTION）', () => {
    const auth = readFileSync(resolve(ROOT, 'src/lib/auth.ts'), 'utf8')
    const config = readFileSync(resolve(ROOT, 'src/lib/auth.config.ts'), 'utf8')
    // 401/403 的区分仍在 auth.ts，放行矩阵只有一份
    expect(auth).toContain('isAdminAccessAllowed(user)')
    expect(auth).toContain("error: 'Unauthorized', status: 401")
    expect(auth).toContain("error: 'Forbidden', status: 403")
    expect(config).toContain("const IS_NON_PRODUCTION = process.env.NODE_ENV !== 'production'")
    expect(config).toContain('if (ADMIN_IDS.length === 0) return ALLOW_DEV_ADMIN')
    expect(config).toContain("const ALLOW_DEV_ADMIN = process.env.NAVHUB_ALLOW_DEV_ADMIN === '1' && IS_NON_PRODUCTION")
    // 旧口径「未配置即非生产放行」必须消失
    expect(config).not.toContain('if (ADMIN_IDS.length === 0) return IS_NON_PRODUCTION')
  })

  it('proxy.ts 的 /admin 闸门复用同一判定，不再是「登录即可」', () => {
    const proxy = readFileSync(resolve(ROOT, 'src/proxy.ts'), 'utf8')
    expect(proxy).toContain('isAdminAccessAllowed')
    expect(proxy).toContain('error=AccessDenied')
    // 旧实现只判 req.auth?.user 后直接 next()，必须消失
    expect(proxy).not.toMatch(/if \(!req\.auth\?\.user\) \{\s*const callbackUrl[\s\S]*?\}\s*\}\s*return NextResponse\.next\(\)/)
  })
})
