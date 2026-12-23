import { describe, expect, it } from 'vitest'
import {
  VIDEO_SITEMAP_SHARD_SIZE,
  generateVideoSitemapIndexXml,
  generateVideoSitemapXml,
  videoSitemapLastmod,
  videoSitemapShardCount,
} from '../src/lib/video-seo'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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

  it('分片模式收录语义守恒：各子片 loc 并集 == 全量模式 loc 列表', () => {
    const items = Array.from({ length: 2600 }, (_, i) => makeItem(i))
    items[5].videoConfig = { ...items[5].videoConfig!, indexable: false }
    items[7].enabled = false
    const wholeLocs = [...generateVideoSitemapXml(items, 'https://www.58q8.com').matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      (m) => m[1],
    )
    const partLocs: string[] = []
    for (let shard = 0; shard < videoSitemapShardCount(items); shard++) {
      for (const m of generateVideoSitemapXml(items, 'https://www.58q8.com', shard).matchAll(/<loc>([^<]+)<\/loc>/g)) {
        partLocs.push(m[1])
      }
    }
    expect(partLocs).toEqual(wholeLocs)
  })
})

describe('videos sitemap 子片并发取数去重（2026-12-23 线上 502/504 修复）', () => {
  // 线上实测：index 声明 7 片子片，并发抓 1/3/7.xml 时 1.xml 504、3/7.xml 502。
  // 根因：loadEnrichedVideoItems（全量读目录 + enrich 6000+ 条）未进 'use cache'，
  // 每个不同 shardIndex 的子片缓存 miss 时各自重算一遍全量取数与 enrich。
  const code = readFileSync(join(import.meta.dirname, '..', 'src/lib/video-sitemap-server.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')

  it('共享取数函数自身带 \'use cache\' 且按无参调用（全站一份缓存、并发去重）', () => {
    const fnMatch = /async function loadEnrichedVideoItems\s*\(\s*\)\s*(?::[^{]+)?\{([\s\S]*?)\n\}/.exec(code)
    expect(fnMatch, 'loadEnrichedVideoItems 无参函数锚点必须存在').not.toBeNull()
    const body = fnMatch![1]
    expect(body).toContain("'use cache'")
    expect(body).toMatch(/cacheLife\(\{\s*stale:\s*300,\s*revalidate:\s*3600,\s*expire:\s*86400\s*\}\)/)
    expect(body).toMatch(/cacheTag\(storageTag\(VIDEOS_INDEX_PATH\)\)/)
    expect((body.match(/loadVideoCatalog\(\)/g) ?? [])).toHaveLength(1)
    // 外层 index 与子片只消费共享缓存，不再各自展开全量 enrich 循环
    expect((code.match(/await loadEnrichedVideoItems\(\)/g) ?? [])).toHaveLength(2)
  })
})
