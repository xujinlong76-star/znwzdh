import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 视频详情页无 videoConfig 条目守卫（2026-12-24，#844 SEO 切片）。
 *
 * 此前 matchesVideoIdentifier 对纯 id 命中不要求 videoConfig：无配置
 * 条目可 id 直达详情页，metadata 给 robots index:true（与 videos
 * sitemap / ItemList「无 videoConfig 排除」口径不一致），正文
 * `item.videoConfig!` 解引用必抛错 500。本守卫锁三处同口径：
 * 1. 匹配前先判 videoConfig，id 直达同样不放行无配置条目；
 * 2. metadata isIndexable 显式要求 !!vc；
 * 3. 相关推荐池只链有 videoConfig 的条目，不链向 404。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

describe('视频详情页无 videoConfig 条目口径', () => {
  const page = overlayFile('src/app/videos/v/[id]/page.tsx')

  it('matchesVideoIdentifier 先判 videoConfig 再判 id', () => {
    const fn = page.slice(page.indexOf('function matchesVideoIdentifier'))
    const vcGuard = fn.indexOf('if (!vc) return false')
    const idMatch = fn.indexOf('if (item.id === target) return true')
    expect(vcGuard).toBeGreaterThan(-1)
    expect(idMatch).toBeGreaterThan(vcGuard)
  })

  it('metadata isIndexable 显式要求 videoConfig 存在', () => {
    expect(page).toContain(
      'const isIndexable = !!vc && vc.indexable !== false && vc.healthStatus !== \'broken\' && item.enabled !== false',
    )
  })

  it('相关推荐池排除无 videoConfig 条目（直属与子分类两处）', () => {
    const hits = page.match(/it\.enabled !== false && !!it\.videoConfig/g) ?? []
    expect(hits.length).toBe(2)
  })
})
