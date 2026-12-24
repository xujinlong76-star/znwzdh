import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  directSubLinks,
  groupSubLinks,
  resolveSubLinkTemplate,
  sortSubLinks,
  subLinksDensityTier,
  subLinksTopCount,
  subLinkTemplateDefaultExpanded,
  SUB_LINK_GROUP_VOCAB,
  SUB_LINK_TEMPLATE_TITLES,
  type SiteSubLink,
} from '../src/lib/site-sub-links'

/**
 * 详情页「官网子站与快捷入口」样板守卫（2026-12-24，谷歌先行）：
 * 只增不删（现有 14 区块全保留）、知名度序、分组、展开=分组卡片墙、
 * DOM 全量 SSR（折叠只做视觉收起，不从 DOM 删链接）。
 */

const link = (over: Partial<SiteSubLink>): SiteSubLink => ({
  id: 'x',
  label: 'X',
  urlTemplate: 'https://example.com/',
  ...over,
})

describe('directSubLinks：只收直达子站，过滤搜索型微动作', () => {
  it('带 {q} 占位符与非 http(s) 的不进快捷入口', () => {
    const out = directSubLinks([
      link({ id: 'a', urlTemplate: 'https://mail.google.com/' }),
      link({ id: 'b', urlTemplate: 'https://www.google.com/search?q={q}' }),
      link({ id: 'c', urlTemplate: 'javascript:alert(1)' }),
      link({ id: 'd', urlTemplate: '' }),
    ])
    expect(out.map((l) => l.id)).toEqual(['a'])
  })
  it('无 actions / 空数组返回空（小站零影响，不渲染区块）', () => {
    expect(directSubLinks(undefined)).toEqual([])
    expect(directSubLinks([])).toEqual([])
  })
})

describe('sortSubLinks：知名度序', () => {
  it('popularity 降序；无分退化为策划序（稳定），不随机', () => {
    const out = sortSubLinks([
      link({ id: 'low', popularity: 10 }),
      link({ id: 'none1' }),
      link({ id: 'high', popularity: 90 }),
      link({ id: 'none2' }),
      link({ id: 'mid', popularity: 50 }),
    ])
    expect(out.map((l) => l.id)).toEqual(['high', 'mid', 'low', 'none1', 'none2'])
  })
})

describe('groupSubLinks：分组卡片墙', () => {
  it('组序按组内最高知名度，未分组归「更多」且垫底，组内知名度序', () => {
    const groups = groupSubLinks(
      [
        link({ id: 'a', group: '办公与创作', popularity: 30 }),
        link({ id: 'b', group: '常用', popularity: 80 }),
        link({ id: 'c', group: '办公与创作', popularity: 60 }),
        link({ id: 'd', popularity: 99 }),
        link({ id: 'e', group: '词表外组', popularity: 98 }),
      ],
      'ecosystem',
    )
    // 组序按词表固定序（设计方案 §1.3），词表外归「更多」垫底
    expect(groups.map((g) => g.group)).toEqual(['常用', '办公与创作', '更多'])
    expect(groups[1]!.links.map((l) => l.id)).toEqual(['c', 'a'])
    expect(SUB_LINK_GROUP_VOCAB.ecosystem).toEqual([
      '常用', '办公与创作', 'AI', '开发与云', '广告与站长', '账号与安全', '更多',
    ])
    expect(SUB_LINK_TEMPLATE_TITLES.ecosystem).toBe('旗下产品与服务')
  })
})

describe('站点类型模板（按网址特性选布局，不是千站一面）', () => {
  const many = Array.from({ length: 30 }, (_, i) =>
    link({ id: `l${i}`, group: ['常用', '办公与创作', '开发与云', 'AI'][i % 4] }),
  )
  it('显式 template 优先于分类推断', () => {
    expect(
      resolveSubLinkTemplate({ template: 'video', categoryTitle: '电商购物', links: many }),
    ).toBe('video')
  })
  it('分类/标签关键词匹配：电商/视频/开发/资讯社区/工具', () => {
    expect(resolveSubLinkTemplate({ categoryTitle: '电商购物', links: many })).toBe('ecommerce')
    expect(resolveSubLinkTemplate({ tags: ['视频', '直播'], links: many })).toBe('video')
    expect(resolveSubLinkTemplate({ categoryTitle: '开发工具', links: many })).toBe('dev')
    expect(resolveSubLinkTemplate({ categoryTitle: '新闻资讯', links: many })).toBe('news')
  })
  it('形态推断：子站多且分组多=生态型大站（谷歌），条数少=工具直达', () => {
    expect(resolveSubLinkTemplate({ links: many })).toBe('ecosystem')
    expect(resolveSubLinkTemplate({ links: many.slice(0, 5) })).toBe('tool')
  })
  it('默认展开态：生态型先露 Top 条（甲），其余直接全显（乙）', () => {
    expect(subLinkTemplateDefaultExpanded('ecosystem')).toBe(false)
    for (const t of ['ecommerce', 'video', 'tool', 'news', 'community', 'dev', 'gov', 'edu', 'generic'] as const) {
      expect(subLinkTemplateDefaultExpanded(t)).toBe(true)
    }
  })
})

describe('三阶数量自适应（Gemini 合成采纳）', () => {
  it('S≤6 / M 7–18 / L≥19', () => {
    expect(subLinksDensityTier(0)).toBe('S')
    expect(subLinksDensityTier(6)).toBe('S')
    expect(subLinksDensityTier(7)).toBe('M')
    expect(subLinksDensityTier(18)).toBe('M')
    expect(subLinksDensityTier(19)).toBe('L')
    expect(subLinksDensityTier(88)).toBe('L')
  })
})

describe('组件与插入点（源码守卫）', () => {
  const detail = readFileSync(
    fileURLToPath(new URL('../src/components/site-detail-view.tsx', import.meta.url)),
    'utf8',
  )
  const component = readFileSync(
    fileURLToPath(new URL('../src/components/site-sub-links.tsx', import.meta.url)),
    'utf8',
  )

  it('快捷入口插在展板之后、决策五件套之前，且只插入一行组件调用', () => {
    const sub = detail.indexOf('<SiteSubLinks')
    const kit = detail.indexOf('<SiteDecisionKit')
    const board = detail.indexOf('立即直达官方主站')
    expect(sub).toBeGreaterThan(board)
    expect(sub).toBeLessThan(kit)
    expect(detail.match(/<SiteSubLinks/g)).toHaveLength(1)
  })

  it('只增不删：现有区块标记逐项仍在', () => {
    for (const marker of [
      '立即直达官方主站', // 核心展板
      '<SiteDecisionKit', // 决策五件套
      '收录档案',
      '开源与对标平替 (Alternatives)',
      '推荐搭配与技术生态 (Ecosystem & Complementary)',
      '相关精选技术视频',
    ]) {
      expect(detail, marker).toContain(marker)
    }
  })

  it('Top 条长按知名度集中度自适应（下限8上限16，无分退回12）', () => {
    const concentrated = Array.from({ length: 40 }, (_, i) =>
      link({ id: `c${i}`, popularity: i < 6 ? 90 : 10 }),
    )
    expect(subLinksTopCount(concentrated)).toBe(8)
    const uniform = Array.from({ length: 40 }, (_, i) => link({ id: `u${i}`, popularity: 80 - i }))
    expect(subLinksTopCount(uniform)).toBe(16)
    expect(subLinksTopCount(Array.from({ length: 30 }, (_, i) => link({ id: `n${i}` })))).toBe(12)
  })

  it('甲=Top 条+展开全部，乙=展开后的分组卡片墙，单 DOM 全量不删链接', () => {
    expect(component).toContain('展开全部')
    expect(component).toContain('groupSubLinks')
    expect(component).toContain('aria-expanded')
    // 折叠只做视觉收起：不得按 expanded 条件从 DOM 移除整组链接
    expect(component).not.toMatch(/expanded\s*&&\s*\(?\s*<div[^>]*data-sub-links-wall/)
    expect(component).toContain('data-sub-links-wall')
    // 单 DOM：同一份链接两态排布，不重复 map 输出两份
    expect(component.match(/group\.links\.map/g)).toHaveLength(1)
    expect(component).not.toContain('data-sub-links-top')
  })

  it('无子站链接时整区不渲染', () => {
    expect(component).toMatch(/links\.length === 0\) return null/)
  })
})

describe('性能预算（设计方案 §4.3：SSR 增量 ≤30KB、DOM ≤400 节点）', () => {
  it('60 条 fixture 服务端渲染不超预算且链接单份全量', async () => {
    const React = await import('react')
    const { renderToString } = await import('react-dom/server')
    const { SiteSubLinks } = await import('../src/components/site-sub-links')
    const fixture = Array.from({ length: 60 }, (_, i) =>
      link({
        id: `f${i}`,
        label: `子站${i}`,
        urlTemplate: `https://sub${i}.example.com/`,
        group: ['常用', '办公与创作', 'AI', '开发与云', '广告与站长', '账号与安全'][i % 6],
        description: '一句话定位说明',
        popularity: 90 - i,
      }),
    )
    const html = renderToString(
      React.createElement(SiteSubLinks, {
        siteTitle: '样板站',
        actions: fixture,
        externalRel: 'noopener noreferrer',
        template: 'ecosystem',
      }),
    )
    expect(new TextEncoder().encode(html).length).toBeLessThanOrEqual(30 * 1024)
    expect((html.match(/<[a-z]/g) ?? []).length).toBeLessThanOrEqual(400)
    for (let i = 0; i < 60; i++) expect(html).toContain(`https://sub${i}.example.com/`)
    expect(html.match(/<a /g)).toHaveLength(60)
  })
})

describe('谷歌生态条目（样板数据源）', () => {
  it('google.com / www.google.com 首页命中，子页面与仿冒域不命中', async () => {
    const { getEnhancedSiteData } = await import('../../../packages/core/src/ecosystem.ts')
    for (const url of ['https://www.google.com/', 'https://google.com']) {
      const actions = getEnhancedSiteData(url).actions ?? []
      expect(actions.length, url).toBeGreaterThanOrEqual(20)
      // 全部是直达子站：无 {q} 占位、带分组与一句话描述、知名度序
      for (const a of actions) {
        expect(a.urlTemplate).not.toContain('{q}')
        expect(SUB_LINK_GROUP_VOCAB.ecosystem, a.id).toContain(a.group)
        expect(a.description, a.id).toBeTruthy()
      }
      const pops = actions.map((a) => a.popularity ?? 0)
      expect(pops).toEqual([...pops].sort((x, y) => y - x))
    }
    expect(getEnhancedSiteData('https://www.google.com/maps').actions).toBeUndefined()
    expect(getEnhancedSiteData('https://google.com.evil.com/').actions).toBeUndefined()
    expect(getEnhancedSiteData('https://mail.google.com/').actions).toBeUndefined()
  })
})

describe('推广第一批（2026-12-24：百度/淘宝/天猫验活种子 + 人工域名模板 + ItemList）', () => {
  it('三站首页命中验活子站，分组落在对应类型词表内，仿冒域不命中', async () => {
    const { getEnhancedSiteData } = await import('../../../packages/core/src/ecosystem.ts')
    const cases = [
      ['https://www.baidu.com/', 'ecosystem', 13],
      ['https://www.taobao.com/', 'ecommerce', 6],
      ['https://www.tmall.com/', 'ecommerce', 3],
    ] as const
    for (const [url, template, count] of cases) {
      const actions = getEnhancedSiteData(url).actions ?? []
      expect(actions.length, url).toBe(count)
      for (const a of actions) {
        expect(a.urlTemplate, a.id).not.toContain('{q}')
        expect(SUB_LINK_GROUP_VOCAB[template], a.id).toContain(a.group)
        expect(a.description, a.id).toBeTruthy()
      }
      // 人工域名模板优先于分类推断（百度条数<15、淘宝分类可能非电商词）
      expect(resolveSubLinkTemplate({ siteUrl: url, links: actions }), url).toBe(template)
    }
    expect(getEnhancedSiteData('https://baidu.com.evil.com/').actions).toBeUndefined()
    expect(getEnhancedSiteData('https://tieba.baidu.com/').actions).toBeUndefined()
  })

  it('subLinksItemListLd：与可见链接同源同序、上限100、不写评分', async () => {
    const { subLinksItemListLd } = await import('../src/lib/seo/json-ld')
    const links = Array.from({ length: 120 }, (_, i) => ({
      label: `子站${i}`,
      urlTemplate: `https://sub${i}.example.com/`,
    }))
    const ld = subLinksItemListLd('百度 旗下产品与服务', links) as {
      '@type': string
      numberOfItems: number
      itemListElement: Array<{ position: number; name: string; url: string }>
    }
    expect(ld['@type']).toBe('ItemList')
    expect(ld.numberOfItems).toBe(100)
    expect(ld.itemListElement[0]).toMatchObject({ position: 1, name: '子站0', url: 'https://sub0.example.com/' })
    expect(JSON.stringify(ld)).not.toContain('aggregateRating')
    expect(subLinksItemListLd('空', [])).toBeNull()
  })
})
