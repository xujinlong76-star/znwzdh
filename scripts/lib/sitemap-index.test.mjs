import { describe, expect, it } from 'vitest'
import {
  collectSitemapEntries,
  collectSitemapLocs,
  isSitemapIndex,
  parseSitemapIndexLocs,
} from './sitemap-index.mjs'

/**
 * sitemap index 递归守卫（#1547 分片下游适配）。
 * 主 sitemap 与 videos sitemap 现均为 <sitemapindex>：下游三链
 * （IndexNow / 百度推送 / ISR 检查+capture）若只解析入口 XML，
 * 拿到的是子片 URL 或 0 条 entries，主动推送与 ISR 抽查静默降级。
 * 本文件钉住共享递归层的口径，fetch 全部注入 mock，不发真请求。
 */

const ORIGIN = 'https://www.58q8.com'

const indexXml = (children) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  children
    .map((c) => `  <sitemap>\n    <loc>${c}</loc>\n    <lastmod>2026-12-26T00:00:00.000Z</lastmod>\n  </sitemap>`)
    .join('\n') +
  `\n</sitemapindex>`

const urlsetXml = (urls) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
  urls.map((u) => `  <url><loc>${u}</loc></url>`).join('\n') +
  `\n</urlset>`

/** 按 URL 表 mock fetchText；表外 URL 抛错并记录全部请求，断言抓取面。 */
function mockFetch(table) {
  const requested = []
  const fetchText = async (url) => {
    requested.push(url)
    if (!(url in table)) throw new Error(`HTTP 404`)
    return table[url]
  }
  return { fetchText, requested }
}

describe('isSitemapIndex / parseSitemapIndexLocs', () => {
  it('判别 index 与 urlset，子片 loc 解实体去空白', () => {
    const xml = indexXml([`${ORIGIN}/sitemap/core.xml`, ` ${ORIGIN}/sitemap/sites-1.xml?a=1&amp;b=2 `])
    expect(isSitemapIndex(xml)).toBe(true)
    expect(isSitemapIndex(urlsetXml([`${ORIGIN}/`]))).toBe(false)
    expect(parseSitemapIndexLocs(xml)).toEqual([
      `${ORIGIN}/sitemap/core.xml`,
      `${ORIGIN}/sitemap/sites-1.xml?a=1&b=2`,
    ])
  })

  it('urlset 输入 parseSitemapIndexLocs 返回空（不把页面 loc 当子片）', () => {
    expect(parseSitemapIndexLocs(urlsetXml([`${ORIGIN}/site/1`]))).toEqual([])
  })
})

describe('collectSitemapLocs', () => {
  it('index 入口递归合并两子片的真实页面 URL，不含子片 URL 本身', async () => {
    const { fetchText, requested } = mockFetch({
      [`${ORIGIN}/sitemap.xml`]: indexXml([
        `${ORIGIN}/sitemap/core.xml`,
        `${ORIGIN}/sitemap/sites-1.xml`,
      ]),
      [`${ORIGIN}/sitemap/core.xml`]: urlsetXml([`${ORIGIN}/`, `${ORIGIN}/hot`]),
      [`${ORIGIN}/sitemap/sites-1.xml`]: urlsetXml([`${ORIGIN}/site/1`, `${ORIGIN}/site/2`]),
    })
    const locs = await collectSitemapLocs(`${ORIGIN}/sitemap.xml`, fetchText)
    expect(locs).toEqual([`${ORIGIN}/`, `${ORIGIN}/hot`, `${ORIGIN}/site/1`, `${ORIGIN}/site/2`])
    expect(requested).toEqual([
      `${ORIGIN}/sitemap.xml`,
      `${ORIGIN}/sitemap/core.xml`,
      `${ORIGIN}/sitemap/sites-1.xml`,
    ])
  })

  it('urlset 入口行为不变：只抓入口一次，loc 原样返回（含实体解码）', async () => {
    const { fetchText, requested } = mockFetch({
      [`${ORIGIN}/videos/sitemap.xml`]: urlsetXml([
        `${ORIGIN}/videos/1`,
        `${ORIGIN}/videos/2?a=1&amp;b=2`,
      ]),
    })
    const locs = await collectSitemapLocs(`${ORIGIN}/videos/sitemap.xml`, fetchText)
    expect(locs).toEqual([`${ORIGIN}/videos/1`, `${ORIGIN}/videos/2?a=1&b=2`])
    expect(requested).toEqual([`${ORIGIN}/videos/sitemap.xml`])
  })

  it('子片去重：index 里重复子片只抓一次', async () => {
    const { fetchText, requested } = mockFetch({
      [`${ORIGIN}/sitemap.xml`]: indexXml([
        `${ORIGIN}/sitemap/core.xml`,
        `${ORIGIN}/sitemap/core.xml`,
      ]),
      [`${ORIGIN}/sitemap/core.xml`]: urlsetXml([`${ORIGIN}/`]),
    })
    expect(await collectSitemapLocs(`${ORIGIN}/sitemap.xml`, fetchText)).toEqual([`${ORIGIN}/`])
    expect(requested).toEqual([`${ORIGIN}/sitemap.xml`, `${ORIGIN}/sitemap/core.xml`])
  })

  it('子片抓取失败抛错且带子片 URL，不静默跳过', async () => {
    const { fetchText } = mockFetch({
      [`${ORIGIN}/sitemap.xml`]: indexXml([`${ORIGIN}/sitemap/core.xml`, `${ORIGIN}/sitemap/gone.xml`]),
      [`${ORIGIN}/sitemap/core.xml`]: urlsetXml([`${ORIGIN}/`]),
    })
    await expect(collectSitemapLocs(`${ORIGIN}/sitemap.xml`, fetchText)).rejects.toThrow(
      `${ORIGIN}/sitemap/gone.xml`,
    )
  })

  it('深度上限 2：子片再是 index 抛错，不无限递归', async () => {
    const { fetchText } = mockFetch({
      [`${ORIGIN}/sitemap.xml`]: indexXml([`${ORIGIN}/sitemap/nested.xml`]),
      [`${ORIGIN}/sitemap/nested.xml`]: indexXml([`${ORIGIN}/sitemap/core.xml`]),
      [`${ORIGIN}/sitemap/core.xml`]: urlsetXml([`${ORIGIN}/`]),
    })
    await expect(collectSitemapLocs(`${ORIGIN}/sitemap.xml`, fetchText)).rejects.toThrow(
      /nested\.xml/,
    )
  })

  it('子片异 host：不跟随异 host 抓取，按入口 origin 同路径抓（ISR 本地 base 场景）', async () => {
    // sitemap 子片 loc 用 canonical origin 生成；ISR 检查的 base 常是
    // http://localhost:3000。跟随异 host 会从 CI 抓生产，抛错/丢弃会让
    // 抽样空转——唯一正确口径是取子片路径、在入口 origin 上抓。
    const { fetchText, requested } = mockFetch({
      'http://localhost:3000/sitemap.xml': indexXml([`${ORIGIN}/sitemap/core.xml`]),
      'http://localhost:3000/sitemap/core.xml': urlsetXml([`${ORIGIN}/site/1`]),
    })
    const locs = await collectSitemapLocs('http://localhost:3000/sitemap.xml', fetchText)
    expect(locs).toEqual([`${ORIGIN}/site/1`])
    expect(requested).toEqual([
      'http://localhost:3000/sitemap.xml',
      'http://localhost:3000/sitemap/core.xml',
    ])
  })

  it('相对子片 loc 按入口 URL 解析', async () => {
    const { fetchText, requested } = mockFetch({
      [`${ORIGIN}/videos/sitemap.xml`]: indexXml(['/videos/sitemap/1.xml']),
      [`${ORIGIN}/videos/sitemap/1.xml`]: urlsetXml([`${ORIGIN}/videos/1`]),
    })
    expect(await collectSitemapLocs(`${ORIGIN}/videos/sitemap.xml`, fetchText)).toEqual([
      `${ORIGIN}/videos/1`,
    ])
    expect(requested[1]).toBe(`${ORIGIN}/videos/sitemap/1.xml`)
  })

  it('调用方注入 parseLocs 时子片与 urlset 入口都用它（两份旧解析不合并）', async () => {
    const seen = []
    const parseLocs = (xml) => {
      seen.push(xml)
      return ['parsed']
    }
    const { fetchText } = mockFetch({
      [`${ORIGIN}/sitemap.xml`]: indexXml([`${ORIGIN}/sitemap/core.xml`]),
      [`${ORIGIN}/sitemap/core.xml`]: urlsetXml([`${ORIGIN}/`]),
    })
    expect(await collectSitemapLocs(`${ORIGIN}/sitemap.xml`, fetchText, parseLocs)).toEqual([
      'parsed',
    ])
    expect(seen).toHaveLength(1)
  })
})

describe('collectSitemapEntries', () => {
  // ISR 侧的 parseEntries 形态：<url> 块 → { path, search, lastmod }
  const parseEntries = (xml) =>
    [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => ({
      loc: /<loc>([^<]+)<\/loc>/.exec(m[1])?.[1] ?? '',
      lastmod: /<lastmod>[^<]+<\/lastmod>/.test(m[1]),
    }))

  it('index 入口递归后 entries 的 loc+lastmod 齐全', async () => {
    const shard =
      `<urlset><url><loc>${ORIGIN}/site/1</loc><lastmod>2026-12-20T00:00:00.000Z</lastmod></url>` +
      `<url><loc>${ORIGIN}/category/a</loc></url></urlset>`
    const { fetchText } = mockFetch({
      [`${ORIGIN}/sitemap.xml`]: indexXml([`${ORIGIN}/sitemap/sites-1.xml`]),
      [`${ORIGIN}/sitemap/sites-1.xml`]: shard,
    })
    const entries = await collectSitemapEntries(`${ORIGIN}/sitemap.xml`, fetchText, parseEntries)
    expect(entries).toEqual([
      { loc: `${ORIGIN}/site/1`, lastmod: true },
      { loc: `${ORIGIN}/category/a`, lastmod: false },
    ])
  })

  it('urlset 入口直接解析 entries，只抓一次', async () => {
    const { fetchText, requested } = mockFetch({
      [`${ORIGIN}/sitemap.xml`]: urlsetXml([`${ORIGIN}/site/1`]),
    })
    const entries = await collectSitemapEntries(`${ORIGIN}/sitemap.xml`, fetchText, parseEntries)
    expect(entries).toEqual([{ loc: `${ORIGIN}/site/1`, lastmod: false }])
    expect(requested).toEqual([`${ORIGIN}/sitemap.xml`])
  })
})
