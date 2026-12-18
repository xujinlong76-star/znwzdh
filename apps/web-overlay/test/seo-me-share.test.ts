import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /me/* 十四路由分享卡 og:url 守卫（#844）。
 *
 * 十四页此前只有 title/description（8 个连 robots 都靠父层），无
 * openGraph/twitter，整块继承根层通用卡（og:url 缺失、og:title 为
 * 全站名），分享卡与本页不一致。口径照 #909/#914/#916/#918：经
 * pageShareMetadata 自指 og:url、robots 显式 noindex,follow、
 * 不新增 canonical/alternates。十四路由必须全覆盖：只给父层
 * me/layout 加 OG 而子路由不加，子页会继承 og:url=/me 的错误卡。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const isOverlayDir = (p: string) => {
    const s = p.replace(/\\/g, '/')
    return s.includes('/web-overlay/') || s.endsWith('/web-overlay')
  }
  const hit = candidates.find((p) => isOverlayDir(p) && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录（候选：' + candidates.join(' | ') + '）')
  return hit
}

const ROOT = overlayRoot()

function appFile(rel: string): string {
  const full = join(ROOT, 'src', 'app', ...rel.split('/'))
  return existsSync(full) ? readFileSync(full, 'utf8') : ''
}

const PAGES: Array<[string, string]> = [
  ['me/layout.tsx', '/me'],
  ['me/annotations/layout.tsx', '/me/annotations'],
  ['me/data/layout.tsx', '/me/data'],
  ['me/history/layout.tsx', '/me/history'],
  ['me/notifications/layout.tsx', '/me/notifications'],
  ['me/vault/layout.tsx', '/me/vault'],
  ['me/watchlist/layout.tsx', '/me/watchlist'],
  ['me/workspaces/layout.tsx', '/me/workspaces'],
  ['me/account/page.tsx', '/me/account'],
  ['me/feedback/page.tsx', '/me/feedback'],
  ['me/plugins/page.tsx', '/me/plugins'],
  ['me/settings/page.tsx', '/me/settings'],
  ['me/sites/page.tsx', '/me/sites'],
  ['me/wanted/page.tsx', '/me/wanted'],
]

describe('/me/* 十四路由分享卡 og:url 守卫（#844）', () => {
  it('十四页都经工厂补分享卡且 og:url 自指本页', () => {
    for (const [rel, url] of PAGES) {
      const src = appFile(rel)
      expect(src, rel + ' 不存在').not.toBe('')
      expect(src, rel + ' 未接入 pageShareMetadata').toContain('pageShareMetadata({')
      expect(src, rel + ' og:url 未自指 ' + url).toMatch(
        new RegExp("pageShareMetadata\\(\\{ url: ['\"]" + url + "['\"]"),
      )
      expect(src, rel + ' 不应裸写 openGraph 对象').not.toMatch(/^\s*openGraph:\s*\{/m)
    }
  })

  it('十四页 robots 显式 noindex,follow 且不新增 alternates', () => {
    for (const [rel] of PAGES) {
      const src = appFile(rel)
      expect(src, rel + ' robots 口径漂移').toContain(
        'robots: { index: false, follow: true }',
      )
      expect(src, rel + ' 不应新增 alternates').not.toContain('alternates')
    }
  })
})
