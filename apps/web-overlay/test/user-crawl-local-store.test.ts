import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildCrawlResultsBookmarksHtml,
  buildCrawlResultsCsv,
  buildCrawlResultsMarkdown,
  buildOpmlFromCrawlConfigs,
  mergeLocalCrawlResults,
  mergeUserCrawlConfigs,
  parseImportedCrawlResultsJson,
  parseKeywordInput,
  parseOpmlCrawlConfigs,
  USER_CRAWL_RESULTS_STORAGE_SCOPE,
  type UserCrawlConfig,
  type UserLocalCrawlResultItem,
} from '../src/lib/user-crawl-local-store'

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay') && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录')
  return hit
}

describe('用户个人采集本机存储与配置合并纯逻辑', () => {
  it('显式声明结果存储边界为 local-device-only', () => {
    expect(USER_CRAWL_RESULTS_STORAGE_SCOPE).toBe('local-device-only')
  })

  it('mergeUserCrawlConfigs 按 id 去重并保留较新 updatedAt，最多保留 20 条', () => {
    const cloud: UserCrawlConfig[] = [
      {
        id: 'c1', name: '旧名', url: 'https://a.example.com/rss', kind: 'rss',
        maxUrls: 10, intervalMinutes: 60, enabled: true, tags: [], createdAt: 100, updatedAt: 200,
      },
      {
        id: 'c2', name: '云端独有', url: 'https://b.example.com/rss', kind: 'rss',
        maxUrls: 10, intervalMinutes: 60, enabled: true, tags: [], createdAt: 100, updatedAt: 300,
      },
    ]
    const local: UserCrawlConfig[] = [
      {
        id: 'c1', name: '本机更新名', url: 'https://a.example.com/rss', kind: 'rss',
        maxUrls: 12, intervalMinutes: 120, enabled: false, tags: [], createdAt: 100, updatedAt: 500,
      },
    ]
    const merged = mergeUserCrawlConfigs(local, cloud)
    expect(merged).toHaveLength(2)
    expect(merged[0]).toMatchObject({ id: 'c1', name: '本机更新名', enabled: false })
    expect(merged[1]).toMatchObject({ id: 'c2', name: '云端独有' })
  })

  it('mergeLocalCrawlResults 按 canonicalUrl 去重、按采集时间降序并遵守上限', () => {
    const existing: UserLocalCrawlResultItem[] = [
      {
        canonicalUrl: 'https://a.example.com/1', url: 'https://a.example.com/1',
        title: '旧标题', description: null, icon: null, excerpt: '', tokenCount: 5,
        lang: 'zh', fetchedAt: 1000, configId: 'c1', configName: '源1', sourceUrl: 'https://a.example.com/rss',
        starred: true,
      },
    ]
    const incoming: UserLocalCrawlResultItem[] = [
      {
        canonicalUrl: 'https://a.example.com/1', url: 'https://a.example.com/1',
        title: '新标题', description: '更新简介', icon: null, excerpt: '正文', tokenCount: 10,
        lang: 'zh', fetchedAt: 2000, configId: 'c1', configName: '源1', sourceUrl: 'https://a.example.com/rss',
      },
      {
        canonicalUrl: 'https://b.example.com/2', url: 'https://b.example.com/2',
        title: '第二条', description: null, icon: null, excerpt: '', tokenCount: 8,
        lang: 'en', fetchedAt: 3000, configId: 'c1', configName: '源1', sourceUrl: 'https://a.example.com/rss',
      },
    ]
    const merged = mergeLocalCrawlResults(existing, incoming, 2000)
    expect(merged).toHaveLength(2)
    expect(merged[0]?.title).toBe('第二条')
    expect(merged[1]?.title).toBe('新标题')
    expect(merged[1]?.starred).toBe(true)
  })

  it('本机 JSON 备份安全解析、Markdown 列表生成与关键词规整', () => {
    expect(parseKeywordInput('AI, Rust，Next.js  AI')).toEqual(['AI', 'Rust', 'Next.js'])

    const imported = parseImportedCrawlResultsJson(
      JSON.stringify([
        { url: 'https://ok.example.com/a', title: '合法站', description: '简介', starred: true },
        { url: 'javascript:alert(1)', title: '危险脚本' },
      ]),
    )
    expect(imported).toHaveLength(1)
    expect(imported[0]).toMatchObject({ url: 'https://ok.example.com/a', title: '合法站', starred: true })
    expect(() => parseImportedCrawlResultsJson('{"not":"array"}')).toThrow()

    const md = buildCrawlResultsMarkdown(imported)
    expect(md).toBe('- [合法站](https://ok.example.com/a) — 简介')
  })

  it('OPML 2.0 订阅清单导入过滤危险地址并支持导出往返', () => {
    const opml = `<?xml version="1.0" encoding="UTF-8"?>
      <opml version="2.0"><body>
        <outline text="Tech">
          <outline type="rss" text="Hacker &amp; News" xmlUrl="https://news.ycombinator.com/rss" />
          <outline type="rss" title="本地危险源" xmlUrl="http://localhost:8080/feed.xml" />
          <outline type="rss" title="脚本注入" xmlUrl="javascript:alert(1)" />
        </outline>
      </body></opml>`
    const parsed = parseOpmlCrawlConfigs(opml, 20)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({
      name: 'Hacker & News',
      url: 'https://news.ycombinator.com/rss',
      kind: 'rss',
    })

    const exported = buildOpmlFromCrawlConfigs(parsed)
    expect(exported).toContain('<opml version="2.0">')
    expect(exported).toContain('xmlUrl="https://news.ycombinator.com/rss"')
    expect(exported).toContain('Hacker &amp; News')
  })

  it('CSV 与浏览器书签 HTML 导出格式正确且转义特殊字符', () => {
    const sample: UserLocalCrawlResultItem[] = [
      {
        canonicalUrl: 'https://x.example.com/?a=1&b=2',
        url: 'https://x.example.com/?a=1&b=2',
        title: '带"引号"与<尖括号>,逗号',
        description: '测试简介',
        icon: null,
        excerpt: '摘要',
        tokenCount: 12,
        lang: 'zh-CN',
        fetchedAt: 1700000000000,
        configId: 'c1',
        configName: '测试源',
        sourceUrl: 'https://x.example.com/rss',
      },
    ]
    const csv = buildCrawlResultsCsv(sample)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('"带""引号""与<尖括号>,逗号"')

    const html = buildCrawlResultsBookmarksHtml(sample)
    expect(html).toContain('NETSCAPE-Bookmark-file-1')
    expect(html).toContain('HREF="https://x.example.com/?a=1&amp;b=2"')
    expect(html).toContain('带&quot;引号&quot;与&lt;尖括号&gt;,逗号')
  })

  it('用户中心导航、概览入口组与 /me/crawl 页面地标接线完整', () => {
    const root = overlayRoot()
    const nav = readFileSync(join(root, 'src/components/user-center/user-center-nav.tsx'), 'utf8')
    const entries = readFileSync(join(root, 'src/components/user-center/dashboard/entry-groups.tsx'), 'utf8')
    const page = readFileSync(join(root, 'src/app/me/crawl/page.tsx'), 'utf8')

    expect(nav).toContain("href: '/me/crawl'")
    expect(entries).toContain("href: '/me/crawl'")
    expect(page).toContain('<main')
    expect(page).toContain('<UserCrawlView />')
  })
})
