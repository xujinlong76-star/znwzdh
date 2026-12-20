import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /marketplace/[slug]/preview 分享卡 og:url 守卫（#844）。
 *
 * 预览页此前只有 title/description/robots，无 openGraph/twitter，整块
 * 继承父层 /marketplace 的 OG（og:url=/marketplace、og:title=插件市场），
 * 与本页「插件预览」不一致——分享卡族（#914/#916/#917/#918/#920/#921）
 * 的最后一处漏网。口径照 #918：经 pageShareMetadata 自指 og:url、
 * robots 不动（index:false, follow:false）、不新增 canonical/alternates；
 * 且不传 imageUrl——父段动态图是公开详情图，未上架插件信息不进分享卡。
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

function previewSource(): string {
  const full = join(
    ROOT,
    'src',
    'app',
    'marketplace',
    '[slug]',
    'preview',
    'page.tsx',
  )
  return existsSync(full) ? readFileSync(full, 'utf8') : ''
}

describe('/marketplace/[slug]/preview 分享卡 og:url 守卫（#844）', () => {
  it('经工厂补分享卡且 og:url 自指本页（含 slug 编码与 /preview 后缀）', () => {
    const src = previewSource()
    expect(src, 'preview/page.tsx 不存在').not.toBe('')
    expect(src, '未接入 pageShareMetadata').toContain('pageShareMetadata({')
    expect(src, 'og:url 未自指 preview 路由').toContain(
      'url: `/marketplace/${encodeURIComponent(safeSlug)}/preview`',
    )
    expect(src, '不应裸写 openGraph 对象').not.toMatch(/^\s*openGraph:\s*\{/m)
  })

  it('robots 口径不动、不新增 alternates、不传 imageUrl', () => {
    const src = previewSource()
    expect(src, 'robots 口径漂移').toContain(
      'robots: { index: false, follow: false }',
    )
    expect(src, '不应新增 alternates').not.toContain('alternates')
    expect(src, '未上架插件信息不进分享卡，不应传 imageUrl').not.toContain(
      'imageUrl',
    )
  })
})
