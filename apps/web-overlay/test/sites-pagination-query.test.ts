/**
 * /sites 分页短参 `?p=N` 深链修复（2026-12-04，396 轮雷达实锤回归锁）。
 *
 * 故障：`/sites?p=N` 无任何规则接住——`?page=N` 的 308 规则只认 `page` 不认
 * `p`，页面本身又不能读 searchParams（带 revalidate 的 ISR 页读了会在按需
 * 生成时抛 DYNAMIC_SERVER_USAGE，生产构建实测 500）。结果 `?p=2/3/4/99`
 * 全部静默渲染第 1 页：p=1/p=4 卡片逐项相同、指示器同为 1/总页数。
 *
 * 修复（只动配置层，不动页面签名）：next.config.js 加一条 `?p=N`（N≥2）
 * → `/sites/p/{n}` 永久重定向，与既有 `?page=N` 规则同一口径；切片、
 * 指示器、越界归一仍由 `/sites/p/{n}` 与 sites-directory.tsx 的既有逻辑承担。
 *
 * 覆盖：
 *  - 真实 redirects() 规则求值：`?p=2/3/4/99` 落到 `/sites/p/{n}` 且永久；
 *    `?p=1/0/abc/2x` 与无参不触发（第 1 页仍是裸 `/sites`，canonical 自指）；
 *    `?page=2` 旧规则不受影响（回归锁）。
 *  - 源码守卫：越界页由 p/[n] 归一 + permanentRedirect 到末页（不静默回第 1 页）；
 *    正文按当前页切片、指示器显示当前页/总页数；翻页链接是真实 href（URL 同步）。
 *
 * 未覆盖：真实 HTTP 往返（需起 dev/生产服务，见 E2E；本仓库 vitest 是 node
 * 环境）。规则求值器是 Next.js `has` 语义的最小模拟：source 精确匹配路径，
 * query 值用命名组正则全匹配、`:n` 按捕获组替换。
 */
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const testDir = dirname(fileURLToPath(import.meta.url))
/** 测试在 apps/web/test 里跑（vendor 镜像），../ 即 apps/web 根目录 */
const readWebFile = (rel: string) => readFileSync(join(testDir, '..', rel), 'utf8')

type RedirectRule = {
  source: string
  has?: Array<{ type: string; key: string; value: string }>
  destination: string
  permanent: boolean
}

async function loadRedirects(): Promise<RedirectRule[]> {
  const path = require.resolve('../next.config.js')
  delete require.cache[path]
  const config = require(path)
  return (await config.redirects()) as RedirectRule[]
}

/**
 * 最小 Next.js redirects 求值：只处理本仓库实际在用的形态——source 无动态段
 * （精确匹配 pathname），has 全是 `type: 'query'`，value 是带 `(?<n>...)`
 * 命名组的正则，destination 用 `:n` 占位。
 */
function matchRedirect(
  rules: RedirectRule[],
  pathname: string,
  query: Record<string, string>,
): { destination: string; permanent: boolean } | null {
  for (const rule of rules) {
    if (rule.source !== pathname) continue
    const groups: Record<string, string> = {}
    let ok = true
    for (const cond of rule.has ?? []) {
      if (cond.type !== 'query') {
        ok = false
        break
      }
      const raw = query[cond.key]
      if (raw === undefined) {
        ok = false
        break
      }
      const m = new RegExp(`^(?:${cond.value})$`).exec(raw)
      if (!m) {
        ok = false
        break
      }
      Object.assign(groups, m.groups ?? {})
    }
    if (!ok) continue
    let destination = rule.destination
    for (const [name, value] of Object.entries(groups)) {
      destination = destination.replace(`:${name}`, value)
    }
    return { destination, permanent: rule.permanent }
  }
  return null
}

describe('/sites ?p=N 深链：重定向规则求值', () => {
  it('?p=2 / ?p=3 落到对应路径页且永久', async () => {
    const rules = await loadRedirects()
    expect(matchRedirect(rules, '/sites', { p: '2' })).toEqual({
      destination: '/sites/p/2',
      permanent: true,
    })
    expect(matchRedirect(rules, '/sites', { p: '3' })).toEqual({
      destination: '/sites/p/3',
      permanent: true,
    })
  })

  it('?p=4 与越界 ?p=99 先落到路径页（再由该页归一到末页，不静默回第 1 页）', async () => {
    const rules = await loadRedirects()
    expect(matchRedirect(rules, '/sites', { p: '4' })).toEqual({
      destination: '/sites/p/4',
      permanent: true,
    })
    expect(matchRedirect(rules, '/sites', { p: '99' })).toEqual({
      destination: '/sites/p/99',
      permanent: true,
    })
  })

  it('?p=1 / ?p=0 / 非数字 / 无参都不触发重定向（第 1 页仍是裸 /sites）', async () => {
    const rules = await loadRedirects()
    expect(matchRedirect(rules, '/sites', { p: '1' })).toBeNull()
    expect(matchRedirect(rules, '/sites', { p: '0' })).toBeNull()
    expect(matchRedirect(rules, '/sites', { p: 'abc' })).toBeNull()
    expect(matchRedirect(rules, '/sites', { p: '2x' })).toBeNull()
    expect(matchRedirect(rules, '/sites', {})).toBeNull()
  })

  it('?page=N 旧规则不受影响（回归锁）', async () => {
    const rules = await loadRedirects()
    expect(matchRedirect(rules, '/sites', { page: '2' })).toEqual({
      destination: '/sites/p/2',
      permanent: true,
    })
    expect(matchRedirect(rules, '/sites', { page: '1' })).toBeNull()
  })

  it('?p 规则只出现一次，不与 ?page 规则互相吞并', async () => {
    const rules = await loadRedirects()
    const pRules = rules.filter(
      (r) => r.source === '/sites' && r.has?.some((h) => h.key === 'p'),
    )
    const pageRules = rules.filter(
      (r) => r.source === '/sites' && r.has?.some((h) => h.key === 'page'),
    )
    expect(pRules).toHaveLength(1)
    expect(pageRules).toHaveLength(1)
    expect(pRules[0].destination).toBe('/sites/p/:n')
    expect(pRules[0].permanent).toBe(true)
  })
})

describe('/sites 分页：服务端切片与越界归一源码守卫', () => {
  it('越界页归一到末页并永久重定向（p/[n] 页）', () => {
    const src = readWebFile('src/app/sites/p/[n]/page.tsx')
    expect(src).toContain('sitesNormalizedPage(requested, data.totalPages)')
    expect(src).toContain('permanentRedirect(sitesPageHref(current))')
    expect(src).toContain('if (requested === 1) permanentRedirect(sitesPageHref(1))')
  })

  it('正文按当前页切片、指示器显示当前页/总页数（sites-directory.tsx）', () => {
    const src = readWebFile('src/app/sites/sites-directory.tsx')
    expect(src).toContain('all.slice(start, start + SITES_PAGE_SIZE)')
    expect(src).toContain('当前第 ${current} / ${totalPages} 页')
    expect(src).toContain("return page > 1 ? `/sites/p/${page}` : '/sites'")
  })

  it('翻页是真实链接 href（客户端翻页即同步 URL，无客户端页状态）', () => {
    const src = readWebFile('src/app/sites/sites-directory.tsx')
    expect(src).toContain('href={sitesPageHref(current - 1)}')
    expect(src).toContain('href={sitesPageHref(current + 1)}')
    expect(src).toContain('href={sitesPageHref(totalPages)}')
  })
})
