/**
 * /pub/compare/[slug] 分享卡守卫（SEO，#844 fixall 2026-12-18 11:17 周期）。
 *
 * 此前正常态标题全站写死「对照表分享」且无 pageShareMetadata——每张
 * 公开对照表分享页同题、分享卡无 og:url/twitter（根布局 openGraph 无
 * url 字段，继承不到）。本守卫锁：正常态标题取对比项真实站名拼
 * 「A vs B 对照表」，分享卡走 pageShareMetadata 工厂（url=canonical）。
 * 降级态分支由 #869/#879 在途处理，不在本守卫范围。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')
}

const page = stripComments(overlaySource('src/app/pub/compare/[slug]/page.tsx'))

describe('/pub/compare/[slug] 正常态标题与分享卡', () => {
  it('import pageShareMetadata 工厂', () => {
    expect(page).toContain("import { pageShareMetadata } from '@/lib/seo/metadata'")
  })

  it('标题取对比项真实站名拼 vs，不再全站写死', () => {
    expect(page).toContain('normalizeComparisonItem(item)?.title.trim()')
    expect(page).toContain('vs ${names[1]}')
    // 写死通用题作 title 只允许降级态一处；正常态兜底是三元分支非常量 title
    expect(page.match(/title: '对照表分享'/g)?.length).toBe(1)
  })

  it('分享卡 spread 工厂且 url=canonical，title/description 同源', () => {
    expect(page).toContain('...(await pageShareMetadata({ url: canonical, title, description }))')
  })
})
