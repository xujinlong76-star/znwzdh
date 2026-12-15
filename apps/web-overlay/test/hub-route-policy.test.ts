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

  it('列表型读接口按枢纽声明放行，但同路径写方法仍需管理员', () => {
    // /api/sites 的 GET 在枢纽声明为 public（routes/sites.ts:61，60s 共享缓存），
    // 生产实测只返回 status=active/enabled=1/未软删的行、单次上限 1000 条 ——
    // 待审/归档/下架不会漏出。此处跟随「以枢纽 scope 声明为准」的口径，
    // 真正要守的是同路径的写方法不能顺带被放行（下方 POST 断言）。
    expect(decideHubRequest(['sites'], 'GET').access).toBe('public')
    expect(decideHubRequest(['sites'], 'POST').access).toBe('admin')
    // 字面量管理路由必须压过同名参数路由
    expect(decideHubRequest(['plugins', 'taps'], 'GET').access).toBe('admin')
    expect(decideHubRequest(['plugins', 'taps', 'public'], 'GET').access).toBe('public')
  })

  // HEAD 语义等价 GET：不归一化时，同路径只要登记过 POST(write)，HEAD 会落到
  // 「方法未注册 → 按最严格 scope」分支被套上 admin 会话。生产实测
  // `curl -I https://58q8.com/api/hub/sites` 返回 401，而 GET 返回 200。
  it('HEAD 与同路径 GET 同权，不因存在 POST(write) 被抬成管理员', () => {
    expect(decideHubRequest(['sites'], 'HEAD').access).toBe('public')
    expect(decideHubRequest(['categories'], 'HEAD').access).toBe('public')
    expect(decideHubRequest(['sites', 'abc'], 'HEAD').access).toBe('public')
    // 管理面读接口 HEAD 仍要管理员，不能借 HEAD 绕过
    expect(decideHubRequest(['admin', 'audit'], 'HEAD').access).toBe('admin')
    expect(decideHubRequest(['tokens'], 'HEAD').access).toBe('admin')
  })

  it('同路径按方法区分：GET /api/sites/:id 公开，DELETE 需管理员', () => {
    expect(decideHubRequest(['sites', 'abc'], 'GET').access).toBe('public')
    expect(decideHubRequest(['sites', 'abc'], 'DELETE').access).toBe('admin')
  })

  // Next 的 [...path] 参数已 decodeURIComponent：URL 形态的 :id 会以
  // `https://example.com` 这样的单段（内含斜杠）出现。策略表必须按转发形态
  // （段内斜杠已编码）匹配，否则管理端「按完整 URL 加站」恒吃 403。
  it('URL 形态的 :id 不被多段化：GET 公开、DELETE 仍要管理员', () => {
    expect(decideHubRequest(['sites', 'https://example.com'], 'GET').access).toBe('public')
    expect(decideHubRequest(['sites', 'https://example.com/path'], 'GET').access).toBe('public')
    expect(decideHubRequest(['sites', 'https://example.com'], 'DELETE').access).toBe('admin')
    // 编码不改变其它路由的判决
    expect(decideHubRequest(['plugins', 'sample', 'badge.svg'], 'GET').access).toBe('public')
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
