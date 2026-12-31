// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEnhancedSiteData } from '../../../packages/core/src/ecosystem.ts'
import { SiteDetailView } from '../src/components/site-detail-view'
import type { HubSite, HubSiteRelation } from '../src/lib/navhub-api/types'
import { directSubLinks, sortSubLinks } from '../src/lib/site-sub-links'

// 首屏走真实详情、子站和决策卡；补拉只替换数据源，不替换分区或计数逻辑。
const feed = vi.hoisted(() => ({ tags: [] as HubSite[], knn: [] as HubSite[], fallback: [] as HubSite[] }))
vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/site/home' }))
vi.mock('@/lib/navhub-api/catalog', () => ({
  fetchSimilar: async () => feed.knn, fetchSimilarByTags: async () => feed.tags,
}))
vi.mock('@/lib/navhub-api/collections', () => ({
  fetchSiteAlternatives: async () => feed.fallback, fetchSiteCollections: async () => [],
  fetchSiteHealthHistory: async () => [],
}))
vi.mock('@/components/footer', () => ({ Footer: () => null }))
vi.mock('@/components/similar-sites-explorer', () => ({ SimilarSitesExplorer: () => null }))
vi.mock('@/components/save-annotation-panel', () => ({ SaveAnnotationPanel: () => null }))
vi.mock('@/components/favorite-button', () => ({ FavoriteButton: () => null }))
vi.mock('@/hooks/useFavorites', () => ({ useFavorites: () => ({}), useIsFavorite: () => false }))
afterAll(() => { vi.resetModules() })

const now = 1_800_000_000_000
const site = (id: string, url = `https://example.org/${id}`): HubSite => ({
  id, url, title: `站点-${id}`, status: 'active', tags: [], categoryId: 'cat',
})
const action = (id: string, urlTemplate = site(id).url) => ({ id, label: `入口-${id}`, urlTemplate })
const home = { ...site('home'), actions: [action('sub')] }
const broken: HubSite = { ...home, status: 'broken' }
const edge = (id: string, targetUrl: string, relationType: HubSiteRelation['relationType'] = 'alternative'): HubSiteRelation => ({
  id, relationType, sourceSiteId: home.id, targetUrl, targetSiteId: id, targetTitle: `关系-${id}`,
})
const decision = {
  categoryRank: { rank: 1, total: 1, percentile: null }, pricing: null, favoritesCount: 0,
  health: { ok: null, httpStatus: null, latencyMs: null, lastCheckedAt: null, checks: 0, okRate: null, trend: null },
  screenshotKey: null, visitCount: 0,
}
type Props = Partial<ComponentProps<typeof SiteDetailView>>
const view = (props: Props) => createElement(SiteDetailView, {
  id: home.id, initialSite: home, initialRelations: [], initialDecision: decision, serverNowMs: now, ...props,
})
const ssr = (props: Props) => new DOMParser().parseFromString(renderToStaticMarkup(view(props)), 'text/html')
const related = (el: ParentNode) => Array.from(el.querySelectorAll('[aria-labelledby="related-sites-heading"] li a[href^="/site/"]'), a => a.getAttribute('href'))
let root: Root | undefined
async function mount(props: Props) {
  const el = document.createElement('div')
  root = createRoot(el)
  await act(async () => root!.render(view(props)))
  return el
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false })))
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  feed.tags = []; feed.knn = []; feed.fallback = []
  vi.unstubAllGlobals()
})

describe('详情实际展示口径', () => {
  it('十站 202 个有效入口：Google 89，折叠项计入；可见 FAQ 与 JSON-LD 同总数、只举前八例', () => {
    const counts = { 'google.com': 89, 'baidu.com': 13, 'taobao.com': 6, 'tmall.com': 1, 'microsoft.com': 19,
      'alibaba.com': 17, '360.cn': 13, 'tencent.com': 19, 'bytedance.com': 15, 'chatgpt.com': 10 }
    let total = 0
    for (const [domain, count] of Object.entries(counts)) {
      const url = `https://${domain}/`
      const actions = getEnhancedSiteData(url).actions ?? []
      const links = sortSubLinks(directSubLinks(actions, { selfUrl: url }))
      expect(links, domain).toHaveLength(count)
      total += links.length
      const doc = ssr({ initialSite: { ...home, url, actions }, initialRelated: [site('folded', links.at(-1)!.urlTemplate)] })
      const answer = `的 ${count} 个子站/常用入口，包括：${links.slice(0, 8).map(a => a.label).join('、')}${count > 8 ? '等' : ''}。`
      const faq = [...doc.querySelectorAll('script[type="application/ld+json"]')].find(s => s.textContent?.includes('FAQPage'))
      expect(faq?.textContent, domain).toContain(answer)
      doc.querySelectorAll('script').forEach(s => s.remove())
      expect(doc.body.textContent, domain).toContain(answer)
      expect(doc.querySelector('#related-sites-heading')).toBeNull()
    }
    expect(total).toBe(202)
  })

  it('FAQ 与直达区同源：排除自链、模板、非法、归一重复，先选首条再排序，不按同域合并', () => {
    const actions = [action('self', home.url), action('query', 'https://example.org/?q={q}'), action('bad', 'about:blank'),
      action('first'), { ...action('dup', 'http://www.example.org/FIRST/#x'), popularity: 100 }, { ...action('top'), popularity: 99 }]
    const doc = ssr({ initialSite: { ...home, actions } })
    expect(doc.body.textContent).toContain('的 2 个子站/常用入口，包括：入口-top、入口-first。')
  })

  it('异址同名不减入口数，示例去重；没有直达入口不生成子站问答', () => {
    const actions = [action('one'), { ...action('two'), label: '入口-one' }]
    expect(ssr({ initialSite: { ...home, actions } }).body.textContent).toContain('的 2 个子站/常用入口，包括：入口-one等。')
    const invalid = [action('self', home.url), action('bad', 'about:blank')]
    expect(ssr({ initialSite: { ...home, actions: invalid } }).body.textContent).not.toContain('有哪些子站或常用入口')
  })

  it('本页、子站、平替、生态、相关依次占键；区内保首条，查询换序等价但换值不同', () => {
    const shared = 'https://example.org/path?a=1&b=2'
    const alias = 'http://www.example.org/PATH/?b=2&a=1#x'
    const doc = ssr({ initialRelations: [edge('self', home.url), edge('sub', site('sub').url), edge('bad', 'about:blank'),
      edge('win', shared), edge('dup', alias), edge('other', alias, 'ecosystem'), edge('eco', site('eco').url, 'part_of')],
      initialRelated: [site('lost', alias), site('eco'), site('first', shared + '0'), site('last', shared + '0'), site('bad', 'not-url')] })
    expect(doc.body.textContent).not.toMatch(/关系-(self|sub|dup|bad|other)/)
    expect(doc.querySelector('#alternatives-section')?.textContent).toContain('1 个平替方案')
    expect(doc.body.textContent).toContain('关系-eco')
    expect(related(doc)).toEqual(['/site/first'])
    expect(doc.body.textContent).toContain('已去重 3 项')
  })

  it('先滤再截，按来源保序补满六席；超额不算重复且不挤占 KNN', async () => {
    const six = Array.from({ length: 6 }, (_, i) => site(`r${i}`))
    feed.tags = [six[5], site('spare')]
    feed.knn = [site('cross', six[5].url), { ...site('knn', site('spare').url), slug: 'spare-target' }]
    const el = await mount({ initialRelated: [site('sub'), ...six.slice(0, 5)] })
    expect(related(el)).toEqual(six.map(s => `/site/${s.id}`))
    expect(el.textContent).toContain('含共享标签相似')
    expect(el.textContent).toContain('已去重 1 项')
    expect(el.querySelector('a[href="/site/spare-target"]')?.textContent).toContain('站点-knn')
    expect(el.querySelector('a[aria-label="访问 站点-knn 官网"]')?.getAttribute('href')).toBe(site('spare').url)
    expect(el.textContent).not.toContain('站点-cross')
  })

  it('首六项全被子站占用时仍能补第七条', async () => {
    const six = Array.from({ length: 6 }, (_, i) => site(`s${i}`))
    feed.tags = [{ ...site('extra'), slug: 'extra-target' }]
    const el = await mount({ initialSite: { ...home, actions: six.map(s => action(s.id)) }, initialRelated: six })
    expect(related(el)).toEqual(['/site/extra-target'])
    expect(el.textContent).toContain('已去重 6 项')
  })

  it.each([null, { slug: 'parent', count: 25, title: '父类' }])('无卡片不显示空壳、对比或承诺；仅保留真实分类入口 %j', async relatedCategory => {
    feed.tags = [{ ...site('sub'), health: { ok: true, httpStatus: 200, latencyMs: 10, lastCheckedAt: now } }]
    const el = await mount({ initialSite: broken, category: { id: 'cat', slug: 'cat', title: '原分类' }, canLinkCategory: true, relatedCategory })
    expect(el.querySelector('#related-sites-heading')).toBeNull()
    expect(el.querySelector('[aria-labelledby="related-sites-heading"]')).toBeNull()
    // 分类 FAQ 会合法提及「查看同类站点」，真正的跳转按钮只能在有卡片时出现。
    expect(el.textContent).toContain('可在本站分类页 /category/cat 查看同类站点')
    const controls = Array.from(el.querySelectorAll('button,a,[role="button"],[role="link"]'), e => e.textContent)
    expect(controls.join(' ')).not.toMatch(/查看同类站点|可横向对比/)
    expect(el.textContent).not.toMatch(/含共享标签相似|可横向对比|下方有同类站点|仍可正常使用|已去重/)
    expect(Boolean(el.querySelector('a[href="/category/parent"]'))).toBe(Boolean(relatedCategory))
  })

  it('失效页有实显相关卡时启用同类跳转与对比按钮，不凭未检卡承诺可用', () => {
    const doc = ssr({ initialSite: broken, initialRelated: [site('target')] })
    expect(related(doc)).toEqual(['/site/target'])
    const buttons = Array.from(doc.querySelectorAll('button'), b => b.textContent?.trim())
    expect(buttons).toEqual(expect.arrayContaining(['查看同类站点', '可横向对比']))
    expect(doc.body.textContent).not.toContain('仍可正常使用')
  })

  it.each([broken, { ...home, health: { ok: false, httpStatus: 410, consecutiveFailures: 2, lastCheckedAt: now, latencyMs: null } }])('无实显平替才启用兜底，兜底优先于生态、相关和 KNN：$status', async initialSite => {
    feed.fallback = [site('sub'), site('fallback'), site('repeat', site('fallback').url)]
    feed.knn = [site('knn', site('fallback').url)]
    const el = await mount({ initialSite, initialRelations: [edge('sub', site('sub').url), edge('eco', site('fallback').url, 'ecosystem')],
      initialRelated: [site('related', site('fallback').url)] })
    expect(el.querySelector('#alternatives-section')?.textContent).toContain('站点-fallback')
    expect(el.textContent).not.toMatch(/站点-(sub|repeat|knn|related)|关系-(sub|eco)/)
    expect(el.querySelector('#related-sites-heading')).toBeNull()
  })

  it('健康站不启用兜底，KNN 保留自己的首条，淘汰被其他区占用的候选', async () => {
    feed.fallback = [site('hidden')]
    feed.knn = [site('sub'), site('home'), site('dup', site('eco').url), site('keep', site('hidden').url), site('later', site('hidden').url)]
    const el = await mount({ initialRelations: [edge('eco', site('eco').url, 'ecosystem')] })
    expect(el.querySelector('#alternatives-section')).toBeNull()
    expect(el.textContent).toContain('1 个推荐项')
    expect(el.textContent).toContain('站点-keep')
    expect(el.textContent).not.toMatch(/站点-(hidden|later|dup)/)
  })

  it('有真平替时隐藏兜底不占 KNN、不借其健康状态作可用承诺', async () => {
    feed.fallback = [{ ...site('hidden'), health: { ok: true, httpStatus: 200, latencyMs: 10, lastCheckedAt: now } }]
    feed.knn = [site('knn', site('hidden').url)]
    const el = await mount({ initialSite: broken, initialRelations: [edge('win', site('win').url)] })
    expect(el.textContent).toContain('查看平替方案 (1)')
    expect(el.textContent).toContain('站点-knn')
    expect(el.textContent).not.toMatch(/站点-hidden|仍可正常使用/)
  })
})
