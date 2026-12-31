import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildLlmsTxt, LLMS_ENTRIES } from '../src/lib/seo/llms-txt'

/**
 * llms.txt 守卫（#844）：防两类静默回归——
 * 1. 入口链接指向 main 不存在的路由（线上旧版含 /topic/* 死链即此类）；
 * 2. /search 索引口径漂移：页面 noindex,follow、robots 不 Disallow、
 *    不进 sitemap，三者任一被改都应先在这里判红并重新拍板。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OVERLAY = path.resolve(HERE, '..')
const APP_DIR = path.join(OVERLAY, 'src', 'app')

function pageExists(route: string): boolean {
  const parts = route.split('/').filter(Boolean)
  return fs.existsSync(path.join(APP_DIR, ...parts, 'page.tsx'))
}

describe('llms.txt', () => {
  it('每个入口路径在 main 都有对应 page（无死链）', () => {
    for (const entry of LLMS_ENTRIES) {
      expect(pageExists(entry.path), `${entry.path} 无 page.tsx`).toBe(true)
    }
  })

  it('链接全部使用传入 origin，不硬编码域名、不写收录计数', () => {
    const txt = buildLlmsTxt('https://www.example.test/')
    const urls = [...txt.matchAll(/\((https?:[^)]+)\)/g)].map((m) => m[1])
    // +1 为「机器可读发现」段与 /.well-known/api-catalog 的互链
    // （2027-01-01 智能体发现包一期，互链一致性由 agent-discovery.test.ts 守卫）
    expect(urls.length).toBe(LLMS_ENTRIES.length + 1)
    expect(urls).toContain('https://www.example.test/.well-known/api-catalog')
    for (const url of urls) {
      expect(url.startsWith('https://www.example.test/')).toBe(true)
    }
    expect(txt).not.toContain('58q8.com')
    expect(txt).not.toMatch(/共\s*\d+\s*个|收录\s*\d+/)
    expect(txt.endsWith('\n')).toBe(true)
  })

  it('路由文件存在（重部署不丢 /llms.txt）', () => {
    expect(fs.existsSync(path.join(APP_DIR, 'llms.txt', 'route.ts'))).toBe(true)
  })
})

describe('/search 索引口径（#844 拍板留痕）', () => {
  it('页面级 noindex,follow + 自指 canonical', () => {
    const src = fs.readFileSync(path.join(APP_DIR, 'search', 'page.tsx'), 'utf8')
    expect(src).toContain('robots: { index: false, follow: true }')
    expect(src).toContain("alternates: { canonical: '/search' }")
  })

  it('robots.txt 不 Disallow /search（禁抓会让爬虫读不到 noindex）', () => {
    const src = fs.readFileSync(path.join(APP_DIR, 'robots.ts'), 'utf8')
    const disallowBlock = src.slice(src.indexOf('disallow:'))
    expect(disallowBlock).not.toContain("'/search'")
  })

  it('/search 不进 sitemap 静态路径', () => {
    const src = fs.readFileSync(
      path.join(OVERLAY, 'src', 'lib', 'seo', 'sitemap-entries.ts'),
      'utf8',
    )
    const marker = src.indexOf('STATIC_PATHS')
    const body = src.slice(src.indexOf('[', marker), src.indexOf(']', marker))
    expect(body).not.toContain("'/search'")
  })
})
