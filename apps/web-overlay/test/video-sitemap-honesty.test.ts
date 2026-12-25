import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  auditVideoSeoReadiness,
  enrichVideoItemSeo,
  generateVideoObjectSchema,
  generateVideoRssFeed,
  generateVideoSitemapXml,
} from '../src/lib/video-seo'
import { sitemapShardXml } from '../src/lib/seo/sitemap-shards'
import type { NavigationSubItem } from '../src/types/navigation'

/**
 * 视频 sitemap / 结构化数据诚实性守卫（#844，fixall 2026-12-17 22:17 周期）：
 * - 显式 indexable=false 不被 enrich 抹掉，详情页 noindex 与 sitemap/RSS/audit 同口径；
 * - qualityScore 是内部启发式分，不冒充 video:rating 用户评分；
 * - family_friendly / isFamilyFriendly 无来源字段，不硬编码；
 * - 详情页 JSON-LD 不回退假域名 nav.example.com。
 */

function makeItem(overrides: Partial<NavigationSubItem> = {}): NavigationSubItem {
  return {
    id: 'vid_honesty_01',
    title: '诚实性守卫样本视频',
    href: 'https://www.bilibili.com/video/BV1honesty',
    description: '用于验证 sitemap 与结构化数据不编造评分与收录状态的样本。',
    icon: 'https://i0.hdslb.com/bfs/archive/sample.jpg',
    enabled: true,
    videoConfig: {
      type: 'bilibili',
      bvid: 'BV1honesty',
      author: '样本作者',
      durationSec: 600,
      publishedAt: '2026-03-01T12:00:00.000Z',
      qualityScore: 92,
      healthStatus: 'healthy',
      stats: { views: 1000 },
    },
    ...overrides,
  }
}

describe('视频 sitemap 诚实性', () => {
  it('enrich 不覆写显式 indexable=false', () => {
    const item = makeItem()
    item.videoConfig = { ...item.videoConfig!, indexable: false }
    expect(enrichVideoItemSeo(item, '分类').videoConfig?.indexable).toBe(false)
    expect(enrichVideoItemSeo(makeItem(), '分类').videoConfig?.indexable).toBe(true)
  })

  it('indexable=false 的视频不进 sitemap / RSS，audit 不计为可索引', () => {
    const hidden = makeItem({ id: 'vid_hidden_02' })
    hidden.videoConfig = { ...hidden.videoConfig!, indexable: false }
    const visible = enrichVideoItemSeo(makeItem(), '分类')
    const hiddenEnriched = enrichVideoItemSeo(hidden, '分类')

    const xml = generateVideoSitemapXml([visible, hiddenEnriched], 'https://www.58q8.com')
    expect(xml).toContain('/videos/v/vid_honesty_01')
    expect(xml).not.toContain('vid_hidden_02')

    const feed = generateVideoRssFeed([visible, hiddenEnriched], 'https://www.58q8.com')
    expect(feed).toContain('/videos/v/vid_honesty_01')
    expect(feed).not.toContain('vid_hidden_02')

    const audit = auditVideoSeoReadiness([visible, hiddenEnriched])
    expect(audit.totalVideos).toBe(2)
    expect(audit.indexableVideos).toBe(1)
    expect(audit.excludedBrokenOrDisabled).toBe(1)
  })

  it('sitemap 不输出假 rating 与硬编码 family_friendly', () => {
    const xml = generateVideoSitemapXml(
      [enrichVideoItemSeo(makeItem(), '分类')],
      'https://www.58q8.com',
    )
    expect(xml).not.toContain('<video:rating>')
    expect(xml).not.toContain('<video:family_friendly>')
    // 真实字段仍输出
    expect(xml).toContain('<video:view_count>1000</video:view_count>')
    expect(xml).toContain('<video:duration>600</video:duration>')
  })

  it('VideoObject 不硬编码 isFamilyFriendly', () => {
    const schema = generateVideoObjectSchema(makeItem(), 'https://www.58q8.com')
    expect(schema).not.toHaveProperty('isFamilyFriendly')
    expect(schema.url).toBe('https://www.58q8.com/videos/v/vid_honesty_01')
  })

  it('详情页 JSON-LD 不回退假域名', () => {
    const src = readFileSync(
      new URL('../src/app/videos/v/[id]/page.tsx', import.meta.url),
      'utf8',
    )
    expect(src).not.toContain('nav.example.com')
    expect(src).toContain('configuredSiteOrigin()')
  })

  it('route 无语义合并残留：origin 只认配置、空目录守卫在生成层', () => {
    // 2026-12-23 01:13 两次 unlock 语义合并把 GET 拼坏：items 未定义、
    // const siteUrl 重复声明、siteOrigin() 不存在，main 编译必红。
    // 2026-12-23 分片改造：sitemap 生成层移入 lib/video-sitemap-server.ts，
    // 空目录守卫随之迁移、子片路由纳入同查，意图不变。
    for (const route of ['sitemap.xml', 'sitemap/[shard]', 'feed.xml']) {
      const src = readFileSync(
        new URL(`../src/app/videos/${route}/route.ts`, import.meta.url),
        'utf8',
      )
      expect(src).not.toContain('siteOrigin()')
      expect(src.match(/const siteUrl/g)).toHaveLength(1)
      expect(src).toContain('configuredSiteOrigin()')
    }
    const feed = readFileSync(
      new URL('../src/app/videos/feed.xml/route.ts', import.meta.url),
      'utf8',
    )
    expect(feed).toContain("throw new Error('video catalog empty')")
    const sitemapServer = readFileSync(
      new URL('../src/lib/video-sitemap-server.ts', import.meta.url),
      'utf8',
    )
    expect(sitemapServer).toContain("throw new Error('video catalog empty')")
  })

  it('XML 非法字符剥除：脏标题不毒整片，合法 emoji 与转义保留', () => {
    // 主 feed 已剥 C0，视频 sitemap/RSS 与主 sitemap 子片此前漏网：
    // 一条含控制符/孤代理/FFFE 的采集标题即可让整片 XML 解析失败。
    const dirty = '脏\u0000标题\u000B\u001F孤\uD800代理\uFFFE & <标签> 😀'
    const item = enrichVideoItemSeo(
      makeItem({ title: dirty, description: dirty }),
      '分类',
    )
    item.videoConfig = { ...item.videoConfig!, author: dirty, seoKeywords: [dirty] }
    for (const xml of [
      generateVideoSitemapXml([item], 'https://www.58q8.com'),
      generateVideoRssFeed([item], 'https://www.58q8.com'),
    ]) {
      expect(xml).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/)
      expect(xml).not.toContain('\uD800')
      expect(xml).toContain('脏标题孤代理 &amp; &lt;标签&gt; 😀')
    }
    const shard = sitemapShardXml({
      name: 'core',
      entries: [{ url: `https://www.58q8.com/site/${dirty}` }],
    })
    expect(shard).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/)
    expect(shard).not.toContain('\uD800')
    expect(shard).toContain('😀')
  })
})
