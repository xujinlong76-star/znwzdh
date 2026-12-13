import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { collectionPageLd, pluginItemListLd, siteEntityLd } from '../src/lib/seo/json-ld'
import { homeMetaDescription, tagMetaDescription } from '../src/lib/seo/site-description'
import {
  categoryKeywords,
  homeKeywords,
  joinKeywords,
  sceneKeywords,
  siteKeywords,
  tagKeywords,
} from '../src/lib/seo/keywords'

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

describe('SEO 优化守卫（2026-12-13）', () => {
  it('首页 description 不再暴露内部数据库表名「sites 表」，且保留双口径要素', () => {
    const d = homeMetaDescription({
      brand: '山羊胡导航',
      rawDescription: '兜底',
      totalCollected: 6636,
      curatedNavigable: 6647,
      rootCount: 14,
    })
    expect(d).not.toContain('sites 表')
    expect(d).toContain('在架活跃口径')
    expect(d).toContain('目录导航口径')
  })

  it('siteEntityLd 输出合规 WebApplication 实体，不编造评分/价格', () => {
    const ld = siteEntityLd(
      'https://www.58q8.com',
      { id: 'abc', title: 'Cursor', url: 'https://cursor.com', description: 'AI 代码编辑器' },
      'AI 编程助手',
    )
    expect(ld['@type']).toBe('WebApplication')
    expect(ld.name).toBe('Cursor')
    expect(ld.url).toBe('https://www.58q8.com/site/abc')
    expect(ld.sameAs).toBe('https://cursor.com')
    expect(ld.applicationCategory).toBe('AI 编程助手')
    expect(ld).not.toHaveProperty('aggregateRating')
    expect(ld).not.toHaveProperty('offers')
  })

  it('pluginItemListLd 与 collectionPageLd 输出合法 URL 与类型', () => {
    const pl = pluginItemListLd('https://www.58q8.com/', [
      { slug: 'ai-pack', name: 'AI 精选包' },
    ])
    expect(pl['@type']).toBe('ItemList')
    expect(pl.numberOfItems).toBe(1)
    expect((pl.itemListElement as Array<{ url: string }>)[0]?.url).toBe('https://www.58q8.com/marketplace/ai-pack')

    const cp = collectionPageLd('https://www.58q8.com', {
      name: '短剧专区',
      path: '/drama',
      description: '热门短剧平台聚合',
    })
    expect(cp['@type']).toBe('CollectionPage')
    expect(cp.url).toBe('https://www.58q8.com/drama')
  })

  it('marketplace/layout.tsx 使用 title.template，不截断子路由品牌名后缀', () => {
    const src = read('../src/app/marketplace/layout.tsx')
    expect(src).toMatch(/template:\s*`%s - \$\{siteName\}`/)
  })

  it('/drama、/videos、/weather、/marketplace、/tags/[slug]、/site/[id] 具备完整 canonical 与 JSON-LD', () => {
    const drama = read('../src/app/drama/page.tsx')
    expect(drama).toContain("canonical: \"/drama\"")
    expect(drama).toContain('audienceCount > 0')
    expect(drama).toContain('collectionPageLd')

    const dramaLazy = read('../src/app/drama/drama-content-lazy.tsx')
    expect(dramaLazy).toContain('<h1')

    const tagBoard = read('../src/components/tag-results-board.tsx')
    const h1Match = tagBoard.match(/<h1[\s\S]*?<\/h1>/)
    expect(h1Match?.[0]).toBeTruthy()
    expect(h1Match?.[0]).not.toContain('本页列出')

    const tagPage = read('../src/app/tags/[slug]/page.tsx')
    expect(tagPage).toContain('itemListLd')

    const videos = read('../src/app/videos/page.tsx')
    expect(videos).toContain('collectionPageLd')
    expect(videos).not.toContain("keywords: 'Bilibili, YouTube, Videos'")

    const weather = read('../src/app/weather/page.tsx')
    expect(weather).toContain("canonical: '/weather'")
    expect(weather).toContain('breadcrumbLd')

    const market = read('../src/app/marketplace/page.tsx')
    expect(market).toContain('pluginItemListLd')

    const sitePage = read('../src/app/site/[id]/page.tsx')
    expect(sitePage).toContain('siteEntityLd')
    expect(sitePage).toContain('siteKeywords(')
  })

  it('关键词矩阵纯函数去重控量，覆盖首页/分类/标签/站点/场景', () => {
    expect(joinKeywords(['AI工具', 'ai工具', '  ', 'a'.repeat(40), '网址导航'], 5)).toBe('AI工具,网址导航')
    expect(homeKeywords('山羊胡导航')).toContain('AI工具导航')
    expect(categoryKeywords({ name: 'AI 工具', childNames: ['AI 写作'], topSiteTitles: ['ChatGPT'] })).toContain('AI 工具网站大全')
    expect(tagKeywords({ name: '开源', relatedNames: ['自托管'], topSiteTitles: ['GitHub'] })).toContain('开源网站推荐')
    const sk = siteKeywords({ title: 'Cursor', categoryName: 'AI 编程助手', tags: ['IDE', '代码'] })
    expect(sk).toContain('Cursor官网')
    expect(sk).toContain('Cursor平替')
    expect(sceneKeywords({ title: '做 PPT', stepLabels: ['找模板'], topSiteTitles: ['Canva'] })).toContain('做 PPT网站')
  })

  it('tagMetaDescription 为无人工描述的标签页合成含真实代表站点与关联主题的唯一摘要', () => {
    const curated = '开源软件与自托管方案合集，覆盖开发工具、效率软件、设计素材与系统工具，多数可自行部署。'
    expect(tagMetaDescription({ name: '开源', rawDescription: curated, siteCount: 100 })).toBe(curated)

    const synth = tagMetaDescription({
      name: 'AI绘图',
      rawDescription: null,
      siteCount: 42,
      topSiteTitles: ['Midjourney', '即梦', 'Flux'],
      relatedNames: ['设计素材', '提示词'],
    })
    expect(synth).toContain('收录 42 个优质网站')
    expect(synth).toContain('Midjourney、即梦、Flux')
    expect(synth).toContain('设计素材、提示词')
    expect(synth.length).toBeLessThanOrEqual(160)
  })
})
