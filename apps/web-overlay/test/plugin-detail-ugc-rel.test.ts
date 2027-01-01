import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 插件详情页作者 UGC 外链 rel 守卫（fixall 2026-12-26 22:47，#844）。
 *
 * 捐赠链接（manifest.donateUrl）与项目主页（plugin.homepage）均为作者自填
 * 外链，rel 必须带 ugc nofollow（与 pack UGC 口径一致，见 PR #1540），
 * 防止插件投稿成为权重外泄/刷链通道。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function detailView(): string {
  const p = resolve(HERE, '..', '..', 'web-overlay', 'src', 'app', 'marketplace', '[slug]', 'plugin-detail-view.tsx')
  if (!existsSync(p)) throw new Error('无法定位 plugin-detail-view.tsx')
  return readFileSync(p, 'utf8')
}

describe('plugin-detail 作者 UGC 外链 rel 守卫', () => {
  it('捐赠与主页两处外链均带 ugc nofollow', () => {
    const src = detailView()
    const ugc = src.match(/rel="ugc nofollow noreferrer noopener"/g) ?? []
    expect(ugc.length).toBe(2)
    expect(src).toContain('href={safeHref(manifest.donateUrl)}')
    expect(src).toContain('href={safeHref(plugin.homepage)}')
  })

  it('详情页不残留裸 noreferrer noopener 外链', () => {
    const src = detailView()
    expect(src).not.toContain('rel="noreferrer noopener"')
  })
})
