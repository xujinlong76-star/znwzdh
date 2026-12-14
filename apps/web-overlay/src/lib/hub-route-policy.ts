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

const COMPILED: readonly CompiledRoute[] = HUB_ROUTES.map((r) => ({ ...r, re: compilePath(r.path) }))

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * 把参数段还原成中枢实际收到的单段路径。
 *
 * Next 的动态段（`[...path]`）在 params 里已经过 `decodeURIComponent`：
 * 请求 `/api/hub/api/sites/https%3A%2F%2Fexample.com` 拿到的是
 * `['sites', 'https://example.com']` —— URL 里的 `/` 仍属于同一个 `:id` 值。
 * 直接 join 会把它拼成多段路径，策略表误判为未登记（HUB_ROUTE_UNCLASSIFIED 403）。
 * `buildPinnedHubUrl` 转发时也会逐段 encodeURIComponent，这里按同一形态匹配。
 */
function policyPath(path: readonly string[]): string {
  return '/api/' + path.map((seg) => seg.replace(/\//g, '%2F')).join('/')
}

/**
 * @param path 代理已剥离 `/api/hub` 前缀后的路径段（如 ['admin','audit']）
 */
export function decideHubRequest(path: readonly string[], method: string): HubPolicyDecision {
  // HEAD 语义等价于 GET（同一路由、无响应体）。不归一化的话，同路径只要登记过
  // POST(write)（如 /api/sites 同时有 GET public + POST write），HEAD 会落到下面
  // 「方法未注册 → 按最严格 scope」分支被套上 admin 会话，公开接口 HEAD 请求一律
  // 401（生产实测 /api/hub/sites、/api/hub/categories 均如此），监控探活与
  // 只取头的客户端会被误判为未授权。归一化只放宽只读语义，不放宽任何写方法。
  const upper = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase()
  const full = policyPath(path)

  // 字面量路由优先于参数路由：`/api/plugins/taps`（admin）必须压过
  // `/api/plugins/:slug`（public），否则同名 slug 会把管理面读接口放成匿名。
  const literal = COMPILED.find((r) => r.method === upper && r.path === full)
  if (literal) return fromRoute(literal)

  // 同路径不同方法可能有不同 scope：再找方法精确命中（参数化路径）
  const exact = COMPILED.find((r) => r.method === upper && r.re.test(full))
  if (exact) return fromRoute(exact)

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
  return SCOPE_RANK[scope] ?? 99
}

// 按路由作用域生成访问决策：public 直接放行，其余要求管理员会话
function fromRoute(route: CompiledRoute): HubPolicyDecision {
  if (route.scope === 'public') {
    return { access: 'public', route, reason: '枢纽声明为 public' }
  }
  return { access: 'admin', route, reason: `枢纽声明为 ${route.scope}，需要管理员会话` }
}
