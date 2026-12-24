import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  directSubLinks,
  groupSubLinks,
  resolveSubLinkIcon,
  resolveSubLinkTemplate,
  sortSubLinks,
  subLinkCategoryPills,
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
      '常用',
      '办公与创作',
      'AI与研究',
      '生活出行与消费',
      '娱乐媒体与社区',
      '账号支付与设备',
      '开发与云',
      '商家广告与站长',
      '公司与帮助',
      '更多',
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
        group: ['常用', '办公与创作', 'AI与研究', '生活出行与消费', '开发与云', '商家广告与站长'][i % 6],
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

describe('九类分类导航、真实图标与悬停说明守卫（2026-12-24 单D）', () => {
  const component = readFileSync(
    fileURLToPath(new URL('../src/components/site-sub-links.tsx', import.meta.url)),
    'utf8',
  )
  const publicDir = fileURLToPath(new URL('../public', import.meta.url))

  it('策展站谷歌88九类与百度13五类：更多=0、单组≤20、胶囊计数和=总数、说明与使用场景真实完整', async () => {
    const { getEnhancedSiteData } = await import('../../../packages/core/src/ecosystem.ts')

    const google = getEnhancedSiteData('https://www.google.com/').actions ?? []
    expect(google).toHaveLength(88)
    const googleGroups = groupSubLinks(google, 'ecosystem')
    const googleCounts = Object.fromEntries(googleGroups.map((g) => [g.group, g.links.length]))
    expect(googleCounts['更多'] ?? 0).toBe(0)
    expect(googleCounts).toEqual({
      常用: 8,
      办公与创作: 16,
      AI与研究: 9,
      生活出行与消费: 8,
      娱乐媒体与社区: 7,
      账号支付与设备: 11,
      开发与云: 14,
      商家广告与站长: 11,
      公司与帮助: 4,
    })
    for (const g of googleGroups) expect(g.links.length, g.group).toBeLessThanOrEqual(20)
    const googlePills = subLinkCategoryPills(googleGroups)
    expect(googlePills.map((p) => p.group)).toEqual(googleGroups.map((g) => g.group))
    expect(googlePills.reduce((sum, p) => sum + p.count, 0)).toBe(88)

    const baidu = getEnhancedSiteData('https://www.baidu.com/').actions ?? []
    expect(baidu).toHaveLength(13)
    const baiduGroups = groupSubLinks(baidu, 'ecosystem')
    const baiduCounts = Object.fromEntries(baiduGroups.map((g) => [g.group, g.links.length]))
    expect(baiduCounts['更多'] ?? 0).toBe(0)
    expect(baiduCounts).toEqual({
      常用: 6,
      办公与创作: 2,
      AI与研究: 2,
      娱乐媒体与社区: 2,
      开发与云: 1,
    })
    for (const g of baiduGroups) expect(g.links.length, g.group).toBeLessThanOrEqual(20)
    const baiduPills = subLinkCategoryPills(baiduGroups)
    expect(baiduPills.reduce((sum, p) => sum + p.count, 0)).toBe(13)

    // 淘宝6/天猫3：更多同样=0
    for (const url of ['https://www.taobao.com/', 'https://www.tmall.com/']) {
      const actions = getEnhancedSiteData(url).actions ?? []
      const groups = groupSubLinks(actions, 'ecommerce')
      expect(groups.find((g) => g.group === '更多')?.links.length ?? 0, url).toBe(0)
    }

    // 全部 88+13 条均具备非空说明与使用说明（供 hover/focus/点按弹窗展示），不编造评分/徽标
    for (const a of [...google, ...baidu]) {
      expect(a.description?.trim(), a.id).toBeTruthy()
      expect(a.usage?.trim(), a.id).toBeTruthy()
      expect(a.popularity, a.id).toBeUndefined()
    }
  })

  it('resolveSubLinkIcon：本地图标真实存在且无重复通用占位哈希，缺省走同源图标代理且禁用第三方', async () => {
    const { getEnhancedSiteData } = await import('../../../packages/core/src/ecosystem.ts')
    const google = getEnhancedSiteData('https://www.google.com/').actions ?? []
    const baidu = getEnhancedSiteData('https://www.baidu.com/').actions ?? []
    const taobao = getEnhancedSiteData('https://www.taobao.com/').actions ?? []
    const tmall = getEnhancedSiteData('https://www.tmall.com/').actions ?? []

    const hashOwner = new Map<string, string>()
    for (const a of [...google, ...baidu, ...taobao, ...tmall]) {
      const src = resolveSubLinkIcon(a)
      expect(src, a.id).toBeTruthy()
      expect(src, a.id).not.toContain('google.com/s2/favicons')
      expect(src, a.id).not.toContain('icons.duckduckgo.com')
      if (src.startsWith('/brand-icons/')) {
        const fp = join(publicDir, src.slice(1))
        expect(existsSync(fp), `${a.id} -> ${src}`).toBe(true)
        const digest = createHash('sha256').update(readFileSync(fp)).digest('hex').slice(0, 12)
        expect(hashOwner.has(digest), `${a.id} 与 ${hashOwner.get(digest)} 撞同一本地占位图标 ${src}`).toBe(false)
        hashOwner.set(digest, a.id)
      } else {
        expect(src, a.id).toMatch(/^\/api\/hub\/assets\/icon\?(url|domain)=/)
      }
    }
    // 禁止把第三方 favicon 服务透传出去
    expect(resolveSubLinkIcon(link({ id: 'evil', icon: 'https://www.google.com/s2/favicons?domain=x.com' }))).toMatch(
      /^\/api\/hub\/assets\/icon\?(url|domain)=/,
    )
  })

  it('SSR 分类胶囊只导航不过滤、小站保留分组标题、单 DOM 且真实谷歌88/百度13不超预算', async () => {
    const React = await import('react')
    const { renderToString } = await import('react-dom/server')
    const { SiteSubLinks } = await import('../src/components/site-sub-links')
    const { getEnhancedSiteData } = await import('../../../packages/core/src/ecosystem.ts')

    const google = getEnhancedSiteData('https://www.google.com/').actions ?? []
    const gHtml = renderToString(
      React.createElement(SiteSubLinks, {
        siteTitle: 'Google',
        siteUrl: 'https://www.google.com/',
        actions: google,
        externalRel: 'noopener noreferrer',
      }),
    )
    expect(gHtml).toContain('data-sub-links-nav')
    expect(gHtml).not.toContain('data-sub-links-pill="更多"')
    const gPillCounts = [...gHtml.matchAll(/data-sub-links-pill="[^"]+"[^>]*data-count="(\d+)"/g)].map((m) =>
      Number(m[1]),
    )
    expect(gPillCounts).toHaveLength(9)
    expect(gPillCounts.reduce((a, b) => a + b, 0)).toBe(88)
    expect(gHtml.match(/<a /g)).toHaveLength(88)
    expect(new TextEncoder().encode(gHtml).length).toBeLessThanOrEqual(30 * 1024)
    expect((gHtml.match(/<[a-z]/g) ?? []).length).toBeLessThanOrEqual(400)
    expect(gHtml).not.toContain('aggregateRating')

    const baidu = getEnhancedSiteData('https://www.baidu.com/').actions ?? []
    const bHtml = renderToString(
      React.createElement(SiteSubLinks, {
        siteTitle: '百度',
        siteUrl: 'https://www.baidu.com/',
        actions: baidu,
        externalRel: 'noopener noreferrer',
      }),
    )
    expect(bHtml).toContain('data-sub-links-nav')
    expect(bHtml).not.toContain('data-sub-links-pill="更多"')
    const bPillCounts = [...bHtml.matchAll(/data-sub-links-pill="[^"]+"[^>]*data-count="(\d+)"/g)].map((m) =>
      Number(m[1]),
    )
    expect(bPillCounts).toHaveLength(5)
    expect(bPillCounts.reduce((a, b) => a + b, 0)).toBe(13)
    expect(bHtml.match(/<a /g)).toHaveLength(13)
    expect(new TextEncoder().encode(bHtml).length).toBeLessThanOrEqual(30 * 1024)
    expect((bHtml.match(/<[a-z]/g) ?? []).length).toBeLessThanOrEqual(400)

    // 小站（S 档 ≤6）不渲染胶囊条，保留分组标题分类
    const taobao = getEnhancedSiteData('https://www.taobao.com/').actions ?? []
    const tHtml = renderToString(
      React.createElement(SiteSubLinks, {
        siteTitle: '淘宝',
        siteUrl: 'https://www.taobao.com/',
        actions: taobao,
        externalRel: 'noopener noreferrer',
      }),
    )
    expect(tHtml).not.toContain('data-sub-links-nav')
    expect(tHtml).toContain('<h3')
    expect(tHtml.match(/<a /g)).toHaveLength(6)
  })

  it('交互守卫：hover/focus/点按共享单弹窗、Esc关闭、分类导航不隐藏其他分组', () => {
    const outbound = readFileSync(
      fileURLToPath(new URL('../src/components/site-outbound-link.tsx', import.meta.url)),
      'utf8',
    )
    expect(component).toContain('data-sub-links-nav')
    expect(component).toContain('onPointerEnter')
    expect(component).toContain('onPointerLeave')
    expect(component).toContain('onFocus')
    expect(component).toContain('onBlur')
    expect(component).toContain('Escape')
    expect(component).toContain('ariaDescribedBy')
    expect(outbound).toContain('aria-describedby={ariaDescribedBy}')
    expect(component).toContain('data-sub-links-popover')
    expect(component).toContain('scrollIntoView')
    expect(component).toMatch(/pointerType\s*===\s*'touch'/)
    // 禁止用胶囊状态过滤掉其他分组的链接
    expect(component).not.toMatch(/groups\.filter\(/)
    expect(component.match(/group\.links\.map/g)).toHaveLength(1)
    expect(component).not.toContain('aggregateRating')
  })
})

describe('181 ISSUES 修复守卫：sheet 焦点管理 + 触摸出站上报（2026-12-24 单212）', () => {
  const component = readFileSync(
    fileURLToPath(new URL('../src/components/site-sub-links.tsx', import.meta.url)),
    'utf8',
  )
  const detail = readFileSync(
    fileURLToPath(new URL('../src/components/site-detail-view.tsx', import.meta.url)),
    'utf8',
  )

  it('aria-modal sheet 必须焦点移入、Tab 陷阱、关闭后焦点归还触发卡片', () => {
    expect(component).toContain('aria-modal="true"')
    // 对话框容器可编程聚焦且打开时移入焦点（读屏播报 aria-label）
    expect(component).toMatch(/ref=\{sheetRef\}[\s\S]{0,300}tabIndex=\{-1\}/)
    expect(component).toMatch(/sheetRef\.current\?\.focus\(\)/)
    // Tab 在 sheet 内循环，不得走到遮罩后
    expect(component).toMatch(/e\.key !== 'Tab'|e\.key === 'Tab'/)
    expect(component).toContain('shiftKey')
    // 焦点落到 sheet 外（activeElement=body 等）时 Tab 必须被陷阱拉回 sheet 内（224 非阻断小瑕疵，229 补）
    expect(component).toMatch(/!root\.contains\(active\)/)
    // 触发卡片被记住，关闭（Esc/遮罩/按钮）后焦点归还
    expect(component).toMatch(/sheetTriggerRef\.current = e\.currentTarget/)
    expect(component).toMatch(/sheetTriggerRef\.current\?\.focus\(\)/)
  })

  it('触摸 sheet「前往官网」与桌面卡片同走 SiteOutboundLink 上报+最近访问', () => {
    // 详情页把收录站 id 贯穿进来，否则 SiteOutboundLink 无 siteId 不上报（桌面亦漏）
    expect(detail).toMatch(/<SiteSubLinks[^>]*siteId=\{site\.id\}/)
    // 卡片与 sheet 两处出站都带 siteId（reportClick + recordOfflineVisit 在组件内）
    expect(component.match(/siteId=\{siteId\}/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    expect(component.match(/<SiteOutboundLink/g)).toHaveLength(2)
    // sheet 内不得再有裸 <a> 出站
    expect(component).not.toMatch(/<a\s*\n\s*href=\{safeHref\(popup\.link\.urlTemplate\)\}/)
    expect(component).toContain('前往官网')
  })
})
