import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * admin/layout 分享卡 og:url 守卫（#844）。
 *
 * 后台 layout 此前只有 title 模板/description/robots/icons，无
 * openGraph/twitter，整块继承根层通用卡（og:url 缺失、og:title 为
 * 全站名）。口径照 #909/#914/#916/#918/#920：经 pageShareMetadata
 * 补 og:url=/admin、robots 显式 noindex,follow、不新增
 * canonical/alternates。诚实口径：后台 client 子页无自有 metadata，
 * 整棵后台共用这一张卡，非逐页自指。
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

describe('admin/layout 分享卡 og:url 守卫（#844）', () => {
  it('经工厂补分享卡且 og:url 指向 /admin', () => {
    const src = appFile('admin/layout.tsx')
    expect(src, 'admin/layout.tsx 不存在').not.toBe('')
    expect(src, '未接入 pageShareMetadata').toContain('pageShareMetadata({')
    expect(src, "og:url 未指向 '/admin'").toMatch(
      /pageShareMetadata\(\{\s*\n?\s*url: ['"]\/admin['"]/,
    )
    expect(src, '不应裸写 openGraph 对象').not.toMatch(/^\s*openGraph:\s*\{/m)
  })

  it('robots 显式 noindex,follow 且不新增 alternates', () => {
    const src = appFile('admin/layout.tsx')
    expect(src, 'robots 口径漂移').toContain('robots: { index: false, follow: true }')
    expect(src, '不应新增 alternates').not.toContain('alternates')
  })
})
