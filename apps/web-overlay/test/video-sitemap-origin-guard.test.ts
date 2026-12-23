import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 视频 sitemap/feed 带 s-maxage=3600 长缓存，origin 只能来自
 * NAVHUB_SITE_URL 配置。siteOrigin() 在 env 缺失时回落请求头
 * （x-forwarded-host ?? host），伪造 Host 可把整份产物投毒成
 * 攻击者域名并被共享缓存放大——与两路由注释承诺相反。
 * 守卫：两路由必须用 configuredSiteOrigin()，不得导入 siteOrigin。
 */
describe('视频 sitemap/feed origin 只认配置', () => {
  it.each([
    'src/app/videos/sitemap.xml/route.ts',
    // 2026-12-23 分片改造新增子片路由，同纪律纳入守卫
    'src/app/videos/sitemap/[shard]/route.ts',
    'src/app/videos/feed.xml/route.ts',
  ])('%s 用 configuredSiteOrigin 且不读请求头兜底', (rel) => {
    const src = readFileSync(join(process.cwd(), 'apps/web-overlay', rel), 'utf8')
    expect(src).toContain('configuredSiteOrigin()')
    expect(src).not.toMatch(/\bsiteOrigin\s*\(/)
    expect(src).not.toContain("from 'next/headers'")
  })
})
