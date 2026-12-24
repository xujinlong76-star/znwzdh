import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * /compare 空态枢纽出口守卫（#844）：
 * 未勾选 2–4 个站点时落入 !validated.ok 空态，此前只有目录/收藏夹
 * 两按钮——还没候选的用户无路去平替（/similar）与场景（/scenes）
 * 两个 P0 承接枢纽，枢纽也少一个空态内链来源。
 * 判定口径同 seo-graph-internal-links.test.ts：只截空态分支源码，
 * 解析全部 <Link href> 与锚文本，目标必须对应 app/ 下真实路由，
 * 锚文本必须是任务词而非泛词；实现删链时本守卫应变红。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..', 'src', 'app')
const COMPARE_PAGE = path.join(APP_DIR, 'compare', 'page.tsx')

const GENERIC_ANCHORS = ['点击查看', '查看更多', '了解更多', '详情', '这里', '更多']

function emptyStateSource(): string {
  const src = fs.readFileSync(COMPARE_PAGE, 'utf8')
  const start = src.indexOf('if (!validated.ok)')
  const end = src.indexOf('const callbackUrl')
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return src.slice(start, end)
}

function parseLinks(src: string): { href: string; anchor: string }[] {
  const links: { href: string; anchor: string }[] = []
  for (const m of src.matchAll(/<Link\s+href="([^"]+)"[^>]*>([^<]+)<\/Link>/g)) {
    links.push({ href: m[1], anchor: m[2].trim() })
  }
  return links
}

describe('/compare 空态枢纽出口', () => {
  const src = emptyStateSource()
  const links = parseLinks(src)
  const hrefs = links.map((l) => l.href)

  it('空态含对比候选发现 nav 与平替/场景枢纽内链', () => {
    expect(src).toContain('aria-label="对比候选发现"')
    expect(hrefs).toContain('/sites')
    expect(hrefs).toContain('/favorites')
    expect(hrefs).toContain('/similar')
    expect(hrefs).toContain('/scenes')
    expect(links.find((l) => l.href === '/similar')?.anchor).toBe('先找平替候选，再回来对比')
    expect(links.find((l) => l.href === '/scenes')?.anchor).toBe('按场景选工具，再回来对比')
  })

  it('枢纽 nav 只含平替/场景裸枢纽 URL', () => {
    const nav = src.match(/<nav aria-label="对比候选发现"[^>]*>([\s\S]*?)<\/nav>/)
    expect(nav).not.toBeNull()
    const navHrefs = parseLinks(nav![1]).map((l) => l.href)
    expect(navHrefs).toEqual(['/similar', '/scenes'])
    for (const href of navHrefs) {
      expect(href).not.toContain('?')
    }
  })

  it('每个内链目标都是 app/ 下真实路由', () => {
    for (const { href } of links) {
      expect(href.startsWith('/')).toBe(true)
      const routeFile = path.join(APP_DIR, ...href.split('/').filter(Boolean), 'page.tsx')
      expect(fs.existsSync(routeFile), `${href} 应有路由文件 ${routeFile}`).toBe(true)
    }
  })

  it('锚文本为任务词而非泛词', () => {
    for (const { anchor } of links) {
      expect(anchor.length).toBeGreaterThanOrEqual(6)
      expect(GENERIC_ANCHORS).not.toContain(anchor)
    }
  })
})
