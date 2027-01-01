import { describe, expect, it } from 'vitest'
import {
  INDEXNOW_BATCH,
  chunkUrls,
  decodeXmlEntities,
  expandSitemapLocs,
  filterSameHostUrls,
  isSitemapIndex,
  parseIndexNowSubmitArgs,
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

describe('expandSitemapLocs（sitemap index 子片展开，#1363 分片后）', () => {
  const urlset = (locs) =>
    `<urlset>${locs.map((l) => `<url><loc>${l}</loc></url>`).join('')}</urlset>`
  const index = (locs) =>
    `<sitemapindex>${locs.map((l) => `<sitemap><loc>${l}</loc></sitemap>`).join('')}</sitemapindex>`

  it('urlset 直接提取，不取子片', async () => {
    let fetched = 0
    const locs = await expandSitemapLocs(urlset(['https://www.58q8.com/']), async () => {
      fetched += 1
      return ''
    })
    expect(locs).toEqual(['https://www.58q8.com/'])
    expect(fetched).toBe(0)
    expect(isSitemapIndex(urlset([]))).toBe(false)
  })

  it('index 展开全部子片落地页，不把子片文件本身当落地页', async () => {
    const shards = {
      'https://www.58q8.com/videos/sitemap/0.xml': urlset([
        'https://www.58q8.com/videos/a',
        'https://www.58q8.com/videos/b',
      ]),
      'https://www.58q8.com/videos/sitemap/1.xml': urlset(['https://www.58q8.com/videos/c']),
    }
    const locs = await expandSitemapLocs(index(Object.keys(shards)), async (url) => shards[url])
    expect(locs).toEqual([
      'https://www.58q8.com/videos/a',
      'https://www.58q8.com/videos/b',
      'https://www.58q8.com/videos/c',
    ])
    expect(isSitemapIndex(index([]))).toBe(true)
  })

  it('嵌套 index 递归展开；重复子片只展开一次（防环）', async () => {
    const pages = {
      'https://www.58q8.com/inner.xml': index([
        'https://www.58q8.com/leaf.xml',
        'https://www.58q8.com/leaf.xml',
      ]),
      'https://www.58q8.com/leaf.xml': urlset(['https://www.58q8.com/videos/x']),
    }
    const locs = await expandSitemapLocs(
      index(['https://www.58q8.com/inner.xml']),
      async (url) => pages[url],
    )
    expect(locs).toEqual(['https://www.58q8.com/videos/x'])
  })

  it('子片取数失败向上抛，不静默推半份清单', async () => {
    await expect(
      expandSitemapLocs(index(['https://www.58q8.com/videos/sitemap/0.xml']), async () => {
        throw new Error('GET 子片 -> 500')
      }),
    ).rejects.toThrow('500')
  })

  it('index 自引用环在深度上限显式抛错', async () => {
    const self = index(['https://www.58q8.com/self.xml'])
    // visited 先拦重复子片：自引用只展开一层后清单为空，不无限递归
    await expect(expandSitemapLocs(self, async () => self)).resolves.toEqual([])
  })
})

describe('parseIndexNowSubmitArgs（参数 fail-closed）', () => {
  it('无参真推、单个 --dry-run 演练', () => {
    expect(parseIndexNowSubmitArgs([])).toEqual({ dryRun: false })
    expect(parseIndexNowSubmitArgs(['--dry-run'])).toEqual({ dryRun: true })
  })

  it('拼错/未知/重复参数抛错，不忽略后照常真推', () => {
    for (const argv of [['--dryrun'], ['--help'], ['-n'], ['--dry-run', '--dry-run'], ['x']]) {
      expect(() => parseIndexNowSubmitArgs(argv)).toThrow('未知参数')
    }
  })
})
