import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * origin 抛错收敛守卫（#844，2026-12-26 维护轮）：
 * siteOrigin()/configuredSiteOrigin() 在生产 NAVHUB_SITE_URL
 * 非公网/格式非法时抛错。主 sitemap/feed 已收敛为可重试 503，
 * robots/llms/视频三路由曾裸调——robots.txt 500 会被搜索引擎
 * 按「暂时全站禁抓」假设。守卫：五处 origin 调用必须在 try 内
 * 且有 catch 收敛，不得回退为裸调。
 */
const CASES: Array<[string, string]> = [
  ['src/app/robots.ts', 'siteOrigin'],
  ['src/app/llms.txt/route.ts', 'siteOrigin'],
  ['src/app/videos/sitemap.xml/route.ts', 'configuredSiteOrigin'],
  ['src/app/videos/sitemap/[shard]/route.ts', 'configuredSiteOrigin'],
  ['src/app/videos/feed.xml/route.ts', 'configuredSiteOrigin'],
]

describe('SEO 路由 origin 调用在 try 内收敛抛错', () => {
  it.each(CASES)('%s 的 %s() 被 try/catch 包住', (rel, fn) => {
    const src = readFileSync(join(process.cwd(), 'apps/web-overlay', rel), 'utf8')
    const guarded = new RegExp(`try\\s*\\{[^}]*?${fn}\\(\\)`, 's')
    expect(src).toMatch(guarded)
    expect(src).toContain('} catch {')
  })
})
