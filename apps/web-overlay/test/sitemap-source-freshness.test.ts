import { afterAll, describe, expect, it, vi } from 'vitest'
import { buildSitemapShards } from '../src/lib/seo/sitemap-server'
import { shardLastmod, sitemapIndexXml, sitemapShardXml, type ShardGroup } from '../src/lib/seo/sitemap-shards'
import { pluginSourceRows, siteSourceRows, sourceSnapshot } from './fixtures/sitemap-source-freshness.fixture'

const pluginTimes: [string, number][] = pluginSourceRows.map(({ slug, updatedAt }) => [slug, updatedAt])
const siteTimes: [string, number, number][] = siteSourceRows.map(({ id, updatedAt, createdAt }) => [id, updatedAt, createdAt])
const author = sourceSnapshot.authorKey
const categories = [
  { id: 'reg-news-and-media', slug: 'news-and-media' },
  { id: 'reg-general-search', parentId: 'reg-news-and-media', slug: 'general-search' },
]
const { hubGet } = vi.hoisted(() => ({ hubGet: vi.fn() }))
vi.mock('next/cache', () => ({ cacheTag: vi.fn(), cacheLife: vi.fn() }))
vi.mock('@/lib/server/hub', () => ({ hubGet }))
afterAll(() => {
  vi.doUnmock('next/cache')
  vi.doUnmock('@/lib/server/hub')
  vi.resetModules()
})

// 只替换中枢 I/O；取数投影、作者聚合、分类归根、分片与 XML 均走实际代码。
async function generate(origin: string, change = 0) {
  const plugins = pluginSourceRows.map((row, i) => ({
    ...row, updatedAt: row.updatedAt + (i === 0 ? change : 0),
  }))
  const sites = siteSourceRows.map((row, i) => ({
    ...row, updatedAt: row.updatedAt + (i === 0 ? change : 0),
  }))
  hubGet.mockImplementation(async (path: string) => {
    if (path.startsWith('/api/plugins?')) return { items: plugins, total: plugins.length }
    if (path.startsWith('/api/sites?')) return sites
    if (path === '/api/categories') return categories
    if (path === '/api/scenes') return { scenes: [] }
    return []
  })
  return buildSitemapShards(origin)
}

const families = ['plugins', 'sites-news-and-media'] as const
type Family = typeof families[number]
function expected(origin: string, family: Family, change = 0): [string, number][] {
  if (family === 'plugins') {
    const rows: [string, number][] = pluginTimes.map(([slug, time], i) =>
      [origin + '/marketplace/' + slug, time + (i === 0 ? change : 0)])
    rows.push([origin + '/marketplace/author/' + author, pluginTimes[0]![1] + change])
    return rows
  }
  return siteTimes.map(([id, time], i) => [origin + '/site/' + id, time + (i === 0 ? change : 0)])
}

function checkShard(origin: string, family: Family, shards: ShardGroup[], change = 0) {
  const rows = expected(origin, family, change)
  const group = shards.find(g => g.name === family)!
  expect(group.entries).toHaveLength(rows.length)
  const max = new Date(Math.max(...rows.map(([, time]) => time))).toISOString()
  expect(shardLastmod(group.entries)?.toISOString()).toBe(max)
  const xml = sitemapShardXml(group)
  expect(xml.split('<url>').length - 1).toBe(rows.length)
  // 每对 loc / lastmod 必须来自同一条记录；不能只比时间集合或片级最大值。
  const expectedDates = new Map(rows.map(([url, time]) => [url, new Date(time).toISOString()]))
  expect(expectedDates.size).toBe(rows.length)
  for (const part of xml.split('<url>').slice(1)) {
    const block = part.split('</url>')[0]!
    const loc = block.split('<loc>')[1]?.split('</loc>')[0] ?? ''
    const stamp = block.split('<lastmod>')[1]?.split('</lastmod>')[0]
    expect(expectedDates.has(loc), '缺失、重复或意外 URL: ' + loc).toBe(true)
    expect(stamp, '来源时间不一致: ' + loc).toBe(expectedDates.get(loc))
    expectedDates.delete(loc)
  }
  expect(expectedDates.size).toBe(0)
  const index = sitemapIndexXml(origin, shards)
  const block = index.split('<sitemap>').find(part => part.includes('/sitemap/' + family + '.xml</loc>'))
  expect(block?.split('</sitemap>')[0]).toContain('<lastmod>' + max + '</lastmod>')
}

describe('sitemap 来源时间：旧日期不刷新，非最大值也不能漏更新', () => {
  it('fixture 覆盖仓内来源的 77 个插件 + 14 个新闻媒体站点', () => {
    expect(sourceSnapshot.sourceRows).toBe(91)
    expect(sourceSnapshot.totalSitemapRows).toBe(92)
    expect(pluginSourceRows).toHaveLength(77)
    expect(siteSourceRows).toHaveLength(14)
    expect(pluginSourceRows.length + siteSourceRows.length).toBe(sourceSnapshot.sourceRows)
    expect(pluginSourceRows.length + siteSourceRows.length + 1).toBe(sourceSnapshot.totalSitemapRows)
  })

  it.each(families)('%s：历史快照与源字段一致，不能写生成时刻', async family => {
    const origin = 'https://snapshot-' + family + '.test'
    checkShard(origin, family, await generate(origin))
  })

  it.each(families)('%s：单条更新但片级最大值不变，必须拒绝旧快照', async family => {
    const origin = 'https://refresh-' + family + '.test'
    const previous = await generate(origin)
    // 仅前移最老记录 1 ms，不改变两个分片的条数或最大日期。
    expect(() => checkShard(origin, family, previous, 1)).toThrow('来源时间不一致')
    checkShard(origin, family, await generate(origin, 1), 1)
  })
})
