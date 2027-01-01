import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * /marketplace/[slug] meta description 收口守卫（#844，fixall 2026-12-25 01:47）。
 *
 * page generateMetadata 与 layout loadPluginMeta 此前裸
 * `(plugin.description || 兜底).slice(0, 160)`：纯空白 description 是
 * truthy，兜底顶不掉，产出空白 meta/OG description（layout 侧 JSON-LD
 * 同源）。全站统一口径是 clampMetaDescription（trim+空白兜底+160 上限，
 * pub/videos/similar 已走），插件详情是漏网面；layout 插件名同理走
 * clampMetaTitle，纯空白名不进可见面包屑与 JSON-LD。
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

function source(...parts: string[]): string {
  const full = join(ROOT, 'src', 'app', 'marketplace', '[slug]', ...parts)
  return existsSync(full) ? readFileSync(full, 'utf8') : ''
}

describe('/marketplace/[slug] description 收口守卫（#844）', () => {
  it('page generateMetadata 经 clampMetaDescription 且带真实兜底', () => {
    const src = source('page.tsx')
    expect(src, 'page.tsx 不存在').not.toBe('')
    expect(src).toContain("from '@/lib/seo/site-description'")
    expect(src).toContain('clampMetaDescription(')
    expect(src).toContain('查看插件声明式清单明细、实时预览与一键安装')
    expect(src, '不应再裸 slice description').not.toContain(
      "plugin.description || '查看插件声明式清单明细、实时预览与一键安装'",
    )
  })

  it('layout loadPluginMeta 与 page 同口径，名称走 clampMetaTitle', () => {
    const src = source('layout.tsx')
    expect(src, 'layout.tsx 不存在').not.toBe('')
    expect(src).toContain('clampMetaDescription(')
    expect(src).toContain('58q8插件市场：声明式插件，一键安装即用。')
    expect(src).toContain("clampMetaTitle(plugin.name) || '插件详情'")
    expect(src, '不应再裸 slice 名称/description').not.toContain('plugin.name.slice(0, 60)')
    expect(src).not.toContain('.slice(0, 160)')
  })
})
