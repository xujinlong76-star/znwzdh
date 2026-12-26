import { describe, expect, it } from 'vitest'
import {
  INDEXNOW_BATCH,
  chunkUrls,
  decodeXmlEntities,
  filterSameHostUrls,
  parseSitemapLocs,
} from './lib/indexnow-submit.mjs'

/**
 * IndexNow 提交纯函数守卫（#844 收录回路）。
 * 锁三类静默坏法：实体不解码提交坏 URL、异 host 整批被拒且无计数、
 * 分批超协议上限。dry-run 免 key 在脚本层（顶层 env 判定），不在此测。
 */
describe('decodeXmlEntities（单趟解码）', () => {
  it('解 &amp; 等五实体与数字实体', () => {
    expect(decodeXmlEntities('https://www.58q8.com/search?a=1&amp;b=2')).toBe(
      'https://www.58q8.com/search?a=1&b=2',
    )
    expect(decodeXmlEntities('&lt;x&gt;&quot;y&quot;&apos;z&apos;')).toBe('<x>"y"\'z\'')
    expect(decodeXmlEntities('&#65;&#x42;')).toBe('AB')
  })

  it('&amp;lt; 只解一层，不双重解码成 <', () => {
    expect(decodeXmlEntities('&amp;lt;')).toBe('&lt;')
    expect(decodeXmlEntities('&amp;amp;')).toBe('&amp;')
  })
})

describe('parseSitemapLocs', () => {
  it('提取 loc、解实体、去空白与空条目', () => {
    const xml = `<urlset>
      <url><loc>https://www.58q8.com/</loc></url>
      <url><loc> https://www.58q8.com/site/1?a=1&amp;b=2 </loc></url>
      <url><loc>  </loc></url>
    </urlset>`
    expect(parseSitemapLocs(xml)).toEqual([
      'https://www.58q8.com/',
      'https://www.58q8.com/site/1?a=1&b=2',
    ])
  })
})

describe('filterSameHostUrls', () => {
  it('只保留同 host，去重，异 host/非法计数不静默吞', () => {
    const result = filterSameHostUrls(
      [
        'https://www.58q8.com/',
        'https://www.58q8.com/',
        'https://58q8.com/hot',
        'https://example.com/x',
        'not-a-url',
        'ftp://www.58q8.com/file',
      ],
      'https://www.58q8.com',
    )
    expect(result.urls).toEqual(['https://www.58q8.com/'])
    expect(result.droppedForeign).toBe(2)
    expect(result.droppedInvalid).toBe(2)
  })

  it('apex 口径时 www 条目全丢弃并计数（整批被拒的显式化）', () => {
    const result = filterSameHostUrls(['https://www.58q8.com/hot'], 'https://58q8.com')
    expect(result.urls).toEqual([])
    expect(result.droppedForeign).toBe(1)
  })
})

describe('chunkUrls', () => {
  it('按协议上限 10,000 分批，空输入空批次', () => {
    expect(INDEXNOW_BATCH).toBe(10_000)
    const urls = Array.from({ length: 20_001 }, (_, i) => `https://www.58q8.com/site/${i}`)
    expect(chunkUrls(urls).map((b) => b.length)).toEqual([10_000, 10_000, 1])
    expect(chunkUrls([])).toEqual([])
  })
})

describe('sitemap index 递归接线（共享层 + 本链 parseSitemapLocs）', () => {
  it('index 入口合并子片真实页面 URL，不推子片 URL 本身', async () => {
    const { collectSitemapLocs } = await import('./lib/sitemap-index.mjs')
    const table = {
      'https://www.58q8.com/sitemap.xml':
        '<sitemapindex><sitemap><loc>https://www.58q8.com/sitemap/core.xml</loc></sitemap>' +
        '<sitemap><loc>https://www.58q8.com/sitemap/sites-1.xml</loc></sitemap></sitemapindex>',
      'https://www.58q8.com/sitemap/core.xml':
        '<urlset><url><loc>https://www.58q8.com/</loc></url></urlset>',
      'https://www.58q8.com/sitemap/sites-1.xml':
        '<urlset><url><loc>https://www.58q8.com/site/1</loc></url></urlset>',
    }
    const locs = await collectSitemapLocs(
      'https://www.58q8.com/sitemap.xml',
      async (url) => table[url],
      parseSitemapLocs,
    )
    expect(locs).toEqual(['https://www.58q8.com/', 'https://www.58q8.com/site/1'])
  })
})
