import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateVideoItemListSchema } from '../src/lib/video-seo'
import { processNavigationSubItem } from '@/lib/data-loader'
import type { NavigationSubItem } from '@/types/navigation'

/**
 * /videos 索引页 ItemList 守卫（2026-12-18，#844 SEO 切片）。
 *
 * 索引页此前无任何 JSON-LD，generateVideoItemListSchema 是零调用
 * helper，且 data-loader 白名单丢弃 videoConfig.indexable——运营
 * 显式 noindex 的条目经 getProcessedData 后无从过滤。本守卫锁：
 * 1. helper 过滤与详情页 robots 同口径（indexable=false / broken /
 *    disabled / 无 videoConfig / 空 id·title 全排除），截 50、position
 *    连续、id 编码；
 * 2. data-loader 只透传 indexable=false（true/undefined 省略该键，
 *    首屏 payload 零膨胀）；
 * 3. 页面只列首屏可见集、origin 只认 configuredSiteOrigin()，
 *    禁用 siteOrigin() 与假 rating，空集/无 origin 不输出。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

function overlayFile(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel)
  return readFileSync(hit, 'utf8')
}

function video(id: string, extra: Partial<NavigationSubItem> = {}): NavigationSubItem {
  return {
    id,
    title: `教程 ${id}`,
    href: 'https://example.com',
    videoConfig: { type: 'bilibili', videoId: id },
    ...extra,
  } as NavigationSubItem
}

describe('/videos 索引页 ItemList 接线', () => {
  const page = overlayFile('src/app/videos/page.tsx')

  it('用既有 helper + 配置口径 origin 输出 ItemList', () => {
    expect(page).toContain("import { JsonLd } from '@/components/json-ld'")
    expect(page).toContain("import { configuredSiteOrigin } from '@/lib/seo/origin'")
    expect(page).toContain("import { generateVideoItemListSchema } from '@/lib/video-seo'")
    expect(page).toContain('const origin = configuredSiteOrigin()')
    expect(page).toContain('generateVideoItemListSchema(visibleVideos, origin,')
  })

  it('只列首屏可见集并按 id 去重', () => {
    // 2026-12-27 A 方案改写：首屏 prop 改为卡片投影（丢 indexable/
    // healthStatus），visibleVideos 改从投影前的 slicedCategories 构建，
    // 语义不变（首屏可见集+去重），且顺序必须在投影之前，否则
    // indexable=false/broken 过滤失效。原断言 initialNavigationData
    // .navigationItems 已不成立，按新形态改写、不删除。
    expect(page).toContain('const visibleVideos = slicedCategories')
    expect(page).toContain('seenVideoIds')
    const visibleAt = page.indexOf('const visibleVideos')
    const projectAt = page.indexOf('slicedCategories.map(projectCardCategory)')
    expect(projectAt).toBeGreaterThan(visibleAt)
  })

  it('门控：origin 缺失/空集不输出；禁用 siteOrigin 与假 rating', () => {
    expect(page).toContain('origin && visibleVideos.length > 0')
    expect(page).not.toContain('siteOrigin()')
    expect(page).not.toContain('aggregateRating')
  })
})

describe('generateVideoItemListSchema 过滤口径', () => {
  const ORIGIN = 'https://www.58q8.com'

  it('排除 indexable=false/broken/disabled/无 videoConfig/空 id·title', () => {
    const ld = generateVideoItemListSchema(
      [
        video('ok-1'),
        video('noindex', { videoConfig: { type: 'bilibili', indexable: false } as never }),
        video('broken', { videoConfig: { type: 'bilibili', healthStatus: 'broken' } as never }),
        video('disabled', { enabled: false }),
        video('plain', { videoConfig: undefined }),
        video('  '),
        video('notitle', { title: ' ' }),
      ],
      ORIGIN,
      '视频教程中心',
    ) as { name: string; numberOfItems: number; itemListElement: Array<Record<string, unknown>> }
    expect(ld.name).toBe('视频教程中心')
    expect(ld.numberOfItems).toBe(1)
    expect(ld.itemListElement[0]).toMatchObject({
      position: 1,
      name: '教程 ok-1',
      url: 'https://www.58q8.com/videos/v/ok-1',
    })
  })

  it('id 编码、position 连续、截 50', () => {
    const items = [video('a b'), ...Array.from({ length: 60 }, (_, i) => video(`v${i}`))]
    const ld = generateVideoItemListSchema(items, ORIGIN) as {
      numberOfItems: number
      itemListElement: Array<Record<string, unknown>>
    }
    expect(ld.numberOfItems).toBe(50)
    expect(ld.itemListElement[0].url).toBe('https://www.58q8.com/videos/v/a%20b')
    expect(ld.itemListElement[49].position).toBe(50)
  })

  it('空集 numberOfItems=0（页面门控不输出，此处只锁 helper 形态）', () => {
    const ld = generateVideoItemListSchema([], ORIGIN) as { numberOfItems: number }
    expect(ld.numberOfItems).toBe(0)
  })
})

describe('data-loader indexable 透传', () => {
  it('保留 indexable=false', () => {
    const out = processNavigationSubItem({
      id: 'v1',
      title: '教程',
      href: 'https://example.com',
      videoConfig: { type: 'bilibili', videoId: 'BV1', indexable: false },
    } as never)
    expect(out.videoConfig?.indexable).toBe(false)
  })

  it('indexable=true/undefined 时省略该键（payload 零膨胀）', () => {
    for (const indexable of [true, undefined]) {
      const out = processNavigationSubItem({
        id: 'v2',
        title: '教程',
        href: 'https://example.com',
        videoConfig: { type: 'bilibili', videoId: 'BV2', indexable },
      } as never)
      expect(out.videoConfig && 'indexable' in out.videoConfig).toBe(false)
    }
  })
})
