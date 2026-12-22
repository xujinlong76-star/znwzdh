import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * /graph SSR 内链守卫（战略轮次41，#844）：
 * 图谱为客户端渲染，SSR 说明区是爬虫与落地用户唯一的站内流向。
 * 判定口径：从 graph/page.tsx 解析全部 <Link href> 与锚文本，
 * 目标必须对应 app/ 下真实路由文件，锚文本必须是任务词而非泛词，
 * 且平替（/similar）与对比（/compare）两个承接页必须在列。
 * 不在测试里复制一份链接清单副本——实现删链时本守卫应变红。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..', 'src', 'app')
const GRAPH_PAGE = path.join(APP_DIR, 'graph', 'page.tsx')

const GENERIC_ANCHORS = ['点击查看', '查看更多', '了解更多', '详情', '这里', '更多']

function parseLinks(): { href: string; anchor: string }[] {
  const src = fs.readFileSync(GRAPH_PAGE, 'utf8')
  const links: { href: string; anchor: string }[] = []
  for (const m of src.matchAll(/<Link\s+href="([^"]+)"[^>]*>([^<]+)<\/Link>/g)) {
    links.push({ href: m[1], anchor: m[2].trim() })
  }
  return links
}

describe('/graph SSR 内链枢纽', () => {
  const links = parseLinks()

  it('存在 SSR 内链且含平替/对比承接页', () => {
    expect(links.length).toBeGreaterThanOrEqual(4)
    const hrefs = links.map((l) => l.href)
    expect(hrefs).toContain('/similar')
    expect(hrefs).toContain('/compare')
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
