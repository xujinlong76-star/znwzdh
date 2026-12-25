import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * 页面 metadata 链 origin 抛错守卫（#844）。
 * configuredSiteOrigin() 在生产 NAVHUB_SITE_URL 非公网时抛错
 * （fail-loud，sitemap/feed 靠它收敛 503，见 #1672）。但根布局
 * generateMetadata 参与每条路由、分享图与详情页 JSON-LD 也走
 * 这条链，三处裸调抛错 = 全站页面 500，与各处「缺 origin 降级
 * 不输出」承诺矛盾。三处必须用 tryConfiguredSiteOrigin()
 * （捕获回 null 走既有降级），不得裸调 configuredSiteOrigin()。
 */
describe('页面 metadata 链 origin 抛错收敛', () => {
  it.each([
    'src/app/layout.tsx',
    'src/lib/seo/metadata.ts',
    'src/app/site/[id]/page.tsx',
  ])('%s 用 tryConfiguredSiteOrigin 且不裸调 configuredSiteOrigin', (rel) => {
    const src = readFileSync(join(process.cwd(), 'apps/web-overlay', rel), 'utf8')
    expect(src).toContain('tryConfiguredSiteOrigin()')
    expect(src).not.toMatch(/(?<!try)configuredSiteOrigin\s*\(/)
  })

  it('origin.ts 安全版捕获抛错回 null 且日志不打印 env 原值', () => {
    const src = readFileSync(
      join(process.cwd(), 'apps/web-overlay/src/lib/seo/origin.ts'),
      'utf8',
    )
    const fn = src.slice(src.indexOf('export function tryConfiguredSiteOrigin'))
    expect(fn).toContain('try {')
    expect(fn).toContain('return configuredSiteOrigin()')
    expect(fn).toContain('return null')
    expect(fn).not.toContain('process.env.NAVHUB_SITE_URL')
  })
})
