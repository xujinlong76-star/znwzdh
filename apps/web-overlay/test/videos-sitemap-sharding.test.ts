import { describe, expect, it } from 'vitest'
import {
  VIDEO_SITEMAP_SHARD_SIZE,
  generateVideoObjectSchema,
  generateVideoRssFeed,
  generateVideoSitemapIndexXml,
  generateVideoSitemapXml,
  videoSitemapLastmod,
  videoSitemapShardCount,
} from '../src/lib/video-seo'
import type { NavigationSubItem } from '../src/types/navigation'

/**
 * videos sitemap 分片 + lastmod 守卫（2026-12-23 公网直测真实旧错）：
 * www.58q8.com/videos/sitemap.xml 单文件 6063 loc / 7.92MB / 41.6s / 0 lastmod。
 * 修复口径：/videos/sitemap.xml 改 sitemap index，子片每片 ≤1000 条
 * （协议上限 50000 条/50MB，取 1000 控体积与生成耗时）；
 * 每条 lastmod 只用数据已有真实时间字段 harvestedAt（入库时间），
 * 缺失回落 publishedAt，两者皆无/非法则省略——绝不造假日期。
 */

function makeItem(i: number, overrides: Partial<NavigationSubItem> = {}): NavigationSubItem {
  return {
    id: `vid_shard_${i}`,
    title: `分片样本视频 ${i}`,
    href: `https://www.bilibili.com/video/BVshard${i}`,
    description: '用于验证 videos sitemap 分片与 lastmod 的样本。',
    icon: 'https://i0.hdslb.com/bfs/archive/sample.jpg',
    enabled: true,
    videoConfig: {
      type: 'bilibili',
      bvid: `BVshard${i}`,
      author: '样本作者',
      durationSec: 600,
      publishedAt: '2025-01-10T10:00:00.000Z',
      harvestedAt: Date.parse('2026-11-14T08:00:00.000Z'),
      healthStatus: 'healthy',
    },
    ...overrides,
  }
}

function countLoc(xml: string): number {
  return (xml.match(/<loc>/g) || []).length
}

describe('videos sitemap 分片', () => {
  it('子片大小钉在 1000（远低于协议 50000 上限，控体积）', () => {
    expect(VIDEO_SITEMAP_SHARD_SIZE).toBe(1000)
  })

  it('6063 条切 7 片，每片 ≤1000 且不重不漏', () => {
    const items = Array.from({ length: 6063 }, (_, i) => makeItem(i))
    expect(videoSitemapShardCount(items)).toBe(7)
    const seen = new Set<string>()
    for (let shard = 0; shard < 7; shard++) {
      const xml = generateVideoSitemapXml(items, 'https://www.58q8.com', shard)
      expect(countLoc(xml)).toBe(shard < 6 ? 1000 : 63)
      for (const m of xml.matchAll(/\/videos\/v\/(vid_shard_\d+)/g)) {
        expect(seen.has(m[1])).toBe(false)
        seen.add(m[1])
      }
    }
    expect(seen.size).toBe(6063)
  })

  it('index 列全子片 loc，lastmod 取片内最大真实时间', () => {
    const items = Array.from({ length: 2500 }, (_, i) => makeItem(i))
    items[1500].videoConfig = {
      ...items[1500].videoConfig!,
      harvestedAt: Date.parse('2026-12-20T00:00:00.000Z'),
    }
    const xml = generateVideoSitemapIndexXml(items, 'https://www.58q8.com')
    expect(xml).toContain('<sitemapindex')
    expect(countLoc(xml)).toBe(3)
    expect(xml).toContain('<loc>https://www.58q8.com/videos/sitemap/1.xml</loc>')
    expect(xml).toContain('<loc>https://www.58q8.com/videos/sitemap/3.xml</loc>')
    expect(xml).toContain('<lastmod>2026-12-20T00:00:00.000Z</lastmod>')
    expect(xml).toContain('<lastmod>2026-11-14T08:00:00.000Z</lastmod>')
  })

  it('不可索引条目不占分片名额（与详情页 noindex 同口径）', () => {
    const items = Array.from({ length: 1001 }, (_, i) => makeItem(i))
    items[0].videoConfig = { ...items[0].videoConfig!, indexable: false }
    items[1].enabled = false
    expect(videoSitemapShardCount(items)).toBe(1)
    const xml = generateVideoSitemapXml(items, 'https://www.58q8.com', 0)
    expect(countLoc(xml)).toBe(999)
    expect(xml).not.toContain('vid_shard_0<')
    expect(xml).not.toContain('vid_shard_1<')
  })
})

describe('videos sitemap lastmod 真实性', () => {
  it('每条 url 带 harvestedAt 的 lastmod', () => {
    const xml = generateVideoSitemapXml([makeItem(1)], 'https://www.58q8.com', 0)
    expect(xml).toContain('<lastmod>2026-11-14T08:00:00.000Z</lastmod>')
  })

  it('harvestedAt 缺失回落 publishedAt；两者皆无省略不造假', () => {
    const noHarvest = makeItem(2)
    noHarvest.videoConfig = { ...noHarvest.videoConfig!, harvestedAt: undefined }
    expect(videoSitemapLastmod(noHarvest)).toBe('2025-01-10T10:00:00.000Z')

    const noDate = makeItem(3)
    noDate.videoConfig = {
      ...noDate.videoConfig!,
      harvestedAt: undefined,
      publishedAt: undefined,
    }
    expect(videoSitemapLastmod(noDate)).toBeNull()
    const xml = generateVideoSitemapXml([noDate], 'https://www.58q8.com', 0)
    expect(xml).not.toContain('<lastmod>')
  })

  it('非法时间值（0/负数/NaN/乱码）不输出 lastmod', () => {
    for (const bad of [0, -1, Number.NaN]) {
      const item = makeItem(4)
      item.videoConfig = { ...item.videoConfig!, harvestedAt: bad, publishedAt: 'not-a-date' }
      expect(videoSitemapLastmod(item)).toBeNull()
    }
  })

  it('未来 harvestedAt 回落真实 publishedAt；两者皆未来省略 lastmod', () => {
    const futureMs = Date.now() + 365 * 24 * 60 * 60 * 1000
    const futureHarvest = makeItem(5)
    futureHarvest.videoConfig = { ...futureHarvest.videoConfig!, harvestedAt: futureMs }
    expect(videoSitemapLastmod(futureHarvest)).toBe('2025-01-10T10:00:00.000Z')

    const bothFuture = makeItem(6)
    bothFuture.videoConfig = {
      ...bothFuture.videoConfig!,
      harvestedAt: futureMs,
      publishedAt: new Date(futureMs).toISOString(),
    }
    expect(videoSitemapLastmod(bothFuture)).toBeNull()
  })

  it('一条未来日期不顶高整片 sitemap index lastmod', () => {
    const futureMs = Date.now() + 365 * 24 * 60 * 60 * 1000
    const dirty = makeItem(7)
    dirty.videoConfig = {
      ...dirty.videoConfig!,
      harvestedAt: futureMs,
      publishedAt: new Date(futureMs).toISOString(),
    }
    const xml = generateVideoSitemapIndexXml([makeItem(8), dirty], 'https://www.58q8.com')
    expect(xml).toContain('<lastmod>2026-11-14T08:00:00.000Z</lastmod>')
    expect(xml).not.toContain(new Date(futureMs).toISOString())
  })

  it('未来 publishedAt 不进 publication_date / RSS pubDate / uploadDate', () => {
    const futureIso = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString()
    const item = makeItem(9)
    item.videoConfig = { ...item.videoConfig!, publishedAt: futureIso }
    expect(generateVideoSitemapXml([item], 'https://www.58q8.com', 0)).not.toContain(
      '<video:publication_date>'
    )
    expect(generateVideoRssFeed([item], 'https://www.58q8.com')).not.toContain('<pubDate>')
    expect(generateVideoObjectSchema(item, 'https://www.58q8.com')).not.toHaveProperty(
      'uploadDate'
    )
  })
})
