import { HUB_ROUTES, type HubRouteEntry } from './hub-route-policy.generated'

/**
 * `/api/hub/*` 网关的能力判决。
 *
 * 存在的理由：中枢在「开放模式」下把匿名当成全量 scope（`auth.ts` 的历史默认，
 * 个人/NAS 部署零配置可用），于是 web 的代理隧道成了匿名触达管理面的入口。
 * 实测匿名可经此下载全站备份、读 Token 名册、执行 VACUUM 与批量写入。
 *
 * 判决数据来自枢纽自己的 `config.scope` 声明（脚本生成，`--check` 防过期）：
 *   public → 放行；read/write/admin → 要求管理员会话。
 * 未在清单里的路径一律拒绝——新增接口必须先跑生成脚本，默认不会「静默公开」。
 *
 * 为什么 read 也要求管理员：枢纽把管理面只读（审计 / 任务 / 存储 / 站点列表）
 * 统一标成 read；面向公众的读接口都是 public。把 read 当「登录即可」会泄露审计面。
 */

type HubAccess = 'public' | 'admin' | 'deny'

interface HubPolicyDecision {
  access: HubAccess
  /** 命中的枢纽路由（未命中为 null） */
  route: HubRouteEntry | null
  reason: string
}

interface CompiledRoute extends HubRouteEntry {
  re: RegExp
  /** 逐段特异性：字面段 2、参数段 1、通配段 0（与上游静态段优先同口径） */
  specificity: readonly number[]
}

// 路径模板编译成正则：:param 段匹配任意非斜杠段，其余段按字面转义
function compilePath(path: string): RegExp {
  const segments = path.split('/').map((seg) => {
    if (seg.startsWith(':')) return '[^/]+'
    // 尾随通配段（better-auth 的 /api/auth/*）：匹配任意子路径（含斜杠）。
    // 字面量路由在 decideHubRequest 里先于正则命中，通配不会遮蔽更具体的登记。
    if (seg === '*') return '.*'
    return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  })
  return new RegExp('^' + segments.join('/') + '$')
}

const COMPILED: readonly CompiledRoute[] = HUB_ROUTES.map((r) => ({
  ...r,
  re: compilePath(r.path),
  specificity: r.path.split('/').map((seg) => (seg === '*' ? 0 : seg.startsWith(':') ? 1 : 2)),
}))

/**
 * 两条都命中的路由谁更具体：逐段比较，第一个不同段上字面段压过参数段、
 * 参数段压过通配段——与中枢 Fastify（find-my-way）的静态段优先一致。
 * 此前按生成表顺序取第一条，参数路由互相重叠时与上游实际命中的 handler
 * 脱节：DELETE /api/plugins/taps/install 上游是 admin 的 taps/:id，
 * 网关却先命中 public 的 :slug/install 匿名放行（2026-12-12 深审实测）。
 * 特异性完全相同（同形不同参数名）时取 scope 更严的一条，默认不放宽。
 */
function moreSpecific(a: CompiledRoute, b: CompiledRoute): CompiledRoute {
  const len = Math.max(a.specificity.length, b.specificity.length)
  for (let i = 0; i < len; i++) {
    const sa = a.specificity[i] ?? 0
    const sb = b.specificity[i] ?? 0
    if (sa !== sb) return sa > sb ? a : b
  }
  return rank(a.scope) >= rank(b.scope) ? a : b
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * @param path 代理已剥离 `/api/hub` 前缀后的路径段（如 ['admin','audit']）
 */
export function decideHubRequest(path: readonly string[], method: string): HubPolicyDecision {
  const upper = method.toUpperCase()
  // Fastify 为每条 GET 自动生成 HEAD 孪生路由并继承 GET 的 scope（server.ts:235），
  // 而 HUB_ROUTES 只登记显式注册的方法、不含 HEAD。把 HEAD 按 GET 判决，避免
  // 同路径存在更严方法时落入下方「同路径最严 scope」把公开 HEAD 误拦成 admin。
  const effective = upper === 'HEAD' ? 'GET' : upper
  const full = '/api/' + path.join('/')

  // 字面量路由优先于参数路由：`/api/plugins/taps`（admin）必须压过
  // `/api/plugins/:slug`（public），否则同名 slug 会把管理面读接口放成匿名。
  const literal = COMPILED.find((r) => r.method === effective && r.path === full)
  if (literal) return fromRoute(literal)

  // 同路径不同方法可能有不同 scope：再找方法精确命中（参数化路径）。
  // 多条参数路由同时命中时按特异性取与上游 handler 一致的那条，
  // 不能按生成表顺序取第一条（见 moreSpecific）。
  const exactMatches = COMPILED.filter((r) => r.method === effective && r.re.test(full))
  if (exactMatches.length > 0) {
    return fromRoute(exactMatches.reduce(moreSpecific))
  }

  // HEAD 没有对应的 GET 登记：上游不会生成该孪生路由（404），网关直接默认拒绝，
  // 不得因同路径存在 public POST 而放行。
  if (upper === 'HEAD') {
    return { access: 'deny', route: null, reason: `HEAD 孪生路由没有对应的 GET 登记（${upper} ${full}）` }
  }

  // 方法不命中但路径存在：按该路径上最严格的声明处理（默认拒绝，避免方法穿越）
  const samePath = COMPILED.filter((r) => r.re.test(full))
  if (samePath.length > 0) {
    const strictest = samePath.reduce((acc, r) => (rank(r.scope) > rank(acc.scope) ? r : acc))
    return {
      access: strictest.scope === 'public' ? (READ_METHODS.has(upper) ? 'public' : 'deny') : 'admin',
      route: strictest,
      reason: `方法未在枢纽注册（同路径按 ${strictest.scope} 处理）`,
    }
  }

  return { access: 'deny', route: null, reason: `未在枢纽路由清单中（${upper} ${full}），请运行 node scripts/gen-hub-route-policy.mjs` }
}

const SCOPE_RANK: Record<string, number> = { public: 0, read: 1, write: 2, admin: 3 }
// 路由作用域排序值：未声明的作用域排最后（99）
function rank(scope: string): number {
  return (Object.hasOwn(SCOPE_RANK, scope) ? SCOPE_RANK[scope] : undefined) ?? 99
}

// 按路由作用域生成访问决策：public 直接放行，其余要求管理员会话
function fromRoute(route: CompiledRoute): HubPolicyDecision {
  if (route.scope === 'public') {
    return { access: 'public', route, reason: '枢纽声明为 public' }
  }
  return { access: 'admin', route, reason: `枢纽声明为 ${route.scope}，需要管理员会话` }
}
