import { describe, expect, it } from 'vitest'
import { HUB_ROUTES } from '../src/lib/hub-route-policy.generated'
import { decideHubRequest } from '../src/lib/hub-route-policy'

/** 把 :id 之类的参数换成样例值，得到一条「真实请求」路径 */
function concrete(path: string): string[] {
  return path
    .replace(/^\/api\/?/, '')
    .split('/')
    .filter(Boolean)
    .map((seg) => (seg.startsWith(':') ? 'sample' : seg))
}

describe('hub-route-policy：以枢纽 scope 声明为准', () => {
  it('覆盖全部枢纽路由，且非 public 一律要求管理员（匿名不可达）', () => {
    expect(HUB_ROUTES.length).toBeGreaterThan(200)
    const leaks: string[] = []
    for (const route of HUB_ROUTES) {
      const decision = decideHubRequest(concrete(route.path), route.method)
      const expected = route.scope === 'public' ? 'public' : 'admin'
      if (decision.access !== expected) {
        leaks.push(`${route.method} ${route.path} scope=${route.scope} -> ${decision.access}`)
      }
    }
    expect(leaks).toEqual([])
  })

  it('匿名不得触达管理面（P0 攻击面的直接回归）', () => {
    const forbidden: Array<[string, string]> = [
      ['GET', 'admin/audit'],
      ['GET', 'tokens'],
      ['POST', 'tokens'],
      ['GET', 'backup/restore/status/1'],
      ['POST', 'backup/restore'],
      ['GET', 'storage'],
      ['PUT', 'storage'],
      ['DELETE', 'trash/1'],
      ['POST', 'jobs'],
      ['POST', 'admin/maintenance/vacuum'],
      ['POST', 'sites/bulk'],
      ['POST', 'categories'],
      ['PATCH', 'submissions/1'],
      // POST /api/warmup 已从枢纽移除（gen-hub-route-policy 394 条里无此路由），
      // 保留条目会让断言对着不存在的路由恒红；管理面代表改由 vacuum 覆盖。
      ['GET', 'admin/crawl-moderation/policy'],
      ['PUT', 'admin/crawl-moderation/policy'],
    ]
    for (const [method, path] of forbidden) {
      const decision = decideHubRequest(path.split('/'), method)
      expect(decision.access, `${method} ${path}`).toBe('admin')
    }
  })

  it('公开读与用户域写保持匿名可用（不误伤存量功能）', () => {
    const allowed: Array<[string, string]> = [
      ['GET', 'sites/sample'],
      ['GET', 'categories'],
      ['GET', 'tags'],
      ['GET', 'collections'],
      ['GET', 'facets'],
      ['GET', 'search'],
      ['GET', 'rank/new'],
      ['GET', 'plugins/search'],
      ['GET', 'favorites'],
      ['POST', 'favorites'],
      ['DELETE', 'favorites/sample'],
      ['DELETE', 'search-history'],
      ['POST', 'search-history'],
      ['POST', 'submissions'],
      ['POST', 'events'],
    ]
    for (const [method, path] of allowed) {
      const decision = decideHubRequest(path.split('/'), method)
      expect(decision.access, `${method} ${path}`).toBe('public')
    }
  })

  it('列表型读接口不向匿名开放（可能含待审/归档站点）', () => {
    // /api/sites 是枢纽的 read 面（管理列表），公开面走 BFF 的 /api/home 与 /site/[id]
    expect(decideHubRequest(['sites'], 'GET').access).toBe('admin')
    // 字面量管理路由必须压过同名参数路由
    expect(decideHubRequest(['plugins', 'taps'], 'GET').access).toBe('admin')
    expect(decideHubRequest(['plugins', 'taps', 'public'], 'GET').access).toBe('public')
  })

  it('同路径按方法区分：GET /api/sites/:id 公开，DELETE 需管理员', () => {
    expect(decideHubRequest(['sites', 'abc'], 'GET').access).toBe('public')
    expect(decideHubRequest(['sites', 'abc'], 'DELETE').access).toBe('admin')
  })

  it('清单外路径默认拒绝（新增接口必须先重新生成）', () => {
    expect(decideHubRequest(['not-a-real-endpoint'], 'GET').access).toBe('deny')
    expect(decideHubRequest(['not-a-real-endpoint'], 'POST').access).toBe('deny')
    expect(decideHubRequest(['admin', '..', 'sites'], 'GET').access).toBe('deny')
    expect(decideHubRequest([], 'GET').access).toBe('deny')
  })

  // DS1204-B1：better-auth catch-all 以 app.route 数组方法注册，曾被提取器
  // 整条漏掉；通配段必须匹配真实子路径（含多段），不能只匹配字面量 *。
  it('auth 通配路由覆盖真实子路径，auth-nh/session 已登记', () => {
    expect(decideHubRequest(['auth', 'get-session'], 'GET').access).toBe('public')
    expect(decideHubRequest(['auth', 'sign-in', 'email'], 'POST').access).toBe('public')
    expect(decideHubRequest(['auth', 'sign-out'], 'POST').access).toBe('public')
    expect(decideHubRequest(['auth', 'callback', 'google'], 'GET').access).toBe('public')
    expect(decideHubRequest(['auth-nh', 'session'], 'GET').access).toBe('public')
    // 通配不外溢：auth 前缀之外的路径不受影响
    expect(decideHubRequest(['authx', 'get-session'], 'GET').access).toBe('deny')
  })

  // DS1204-B1：app.post( 与路径间夹 JSDoc 的两条 url-health 路由曾被漏提取，
  // 经网关一律 deny。登记后按其 write/read 声明要求管理员。
  it('url-health jobs/metrics 已登记（不再默认拒绝）', () => {
    expect(decideHubRequest(['plugins', 'url-health', 'jobs'], 'POST').access).toBe('admin')
    expect(decideHubRequest(['plugins', 'url-health', 'metrics'], 'GET').access).toBe('admin')
  })

  // 2026-12-12 深审：参数路由互相重叠时，网关此前按生成表顺序取第一条，
  // 与中枢 Fastify 的「静态段优先于参数段」不一致——
  // DELETE /api/plugins/taps/install 上游命中 admin 的 taps/:id（id=install），
  // 网关却先命中 public 的 :slug/install 匿名放行；反向地
  // GET /api/plugins/author/health 上游命中 public 的 author/:key，
  // 网关却先命中 read 的 :slug/health 把匿名作者页误拦成管理员。
  // W895：HEAD 是 Fastify 为每条 GET 自动生成的孪生路由并继承 GET 的 scope
  // （apps/api/src/server.ts:235），但 gen-hub-route-policy.mjs 只登记显式方法，
  // HUB_ROUTES 里没有 HEAD 条目。同路径还存在 write/admin 方法时，网关此前的
  // 「方法未命中→同路径最严 scope」会把公开 HEAD 误判成 admin。
  it('HEAD 孪生路由继承 GET 的 scope（同路径存在更严方法时也不误拦）', () => {
    const getRoutes = HUB_ROUTES.filter((r) => r.method === 'GET')
    expect(getRoutes.length).toBeGreaterThan(100)
    const leaks: string[] = []
    for (const route of getRoutes) {
      const decision = decideHubRequest(concrete(route.path), 'HEAD')
      const expected = route.scope === 'public' ? 'public' : 'admin'
      if (decision.access !== expected) {
        leaks.push(`HEAD ${route.path} (GET scope=${route.scope}) -> ${decision.access}`)
      }
    }
    expect(leaks).toEqual([])
  })

  // 只有非 GET 方法的路径没有 HEAD 孪生路由（上游 404），网关同样必须拒绝，
  // 不得因同路径 public POST 而把 HEAD 放行成 public。
  it('无 GET 登记的路径不凭空放行 HEAD', () => {
    const getPaths = new Set(HUB_ROUTES.filter((r) => r.method === 'GET').map((r) => r.path))
    // 按 GET 路由的匹配语义（:param / * 通配）判断是否存在孪生 HEAD：
    // GET /api/sites/:id 会覆盖 POST /api/sites/batch，上游 HEAD 孪生仍存在。
    const getRes = HUB_ROUTES.filter((r) => r.method === 'GET').map((r) =>
      new RegExp('^' + r.path.split('/').map((s) =>
        s.startsWith(':') ? '[^/]+' : s === '*' ? '.*' : s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      ).join('/') + '$'),
    )
    const postOnly = [...new Set(
      HUB_ROUTES.filter((r) => r.method !== 'GET' && !getPaths.has(r.path))
        .map((r) => concrete(r.path).join('/'))
        .filter((p) => !getRes.some((re) => re.test('/api/' + p))),
    )]
    expect(postOnly.length).toBeGreaterThan(50)
    const leaks: string[] = []
    for (const path of postOnly) {
      const decision = decideHubRequest(path.split('/'), 'HEAD')
      if (decision.access !== 'deny') leaks.push(`HEAD ${path} -> ${decision.access}`)
    }
    expect(leaks).toEqual([])
  })

  it('参数路由重叠按静态段特异性判决（与上游路由一致）', () => {
    const delInstall = decideHubRequest(['plugins', 'taps', 'install'], 'DELETE')
    expect(delInstall.access).toBe('admin')
    expect(delInstall.route?.path).toBe('/api/plugins/taps/:id')
    const delStar = decideHubRequest(['plugins', 'taps', 'star'], 'DELETE')
    expect(delStar.access).toBe('admin')
    expect(delStar.route?.path).toBe('/api/plugins/taps/:id')
    const authorHealth = decideHubRequest(['plugins', 'author', 'health'], 'GET')
    expect(authorHealth.access).toBe('public')
    expect(authorHealth.route?.path).toBe('/api/plugins/author/:key')
    // 非重叠的同族路径不受影响
    expect(decideHubRequest(['plugins', 'demo', 'install'], 'DELETE').access).toBe('public')
    expect(decideHubRequest(['plugins', 'demo', 'health'], 'GET').access).toBe('admin')
  })
})
