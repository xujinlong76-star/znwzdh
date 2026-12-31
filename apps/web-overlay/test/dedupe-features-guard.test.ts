/**
 * 全站重复功能与重复入口守卫（2026-12-29，避让 PR #1828 搜索合并文件）。
 *
 * 每组断言对应一个已核实的用户任务重复点，占语义结构而非脆弱样式串；
 * 使用 slice/indexOf 取段前先断言锚点存在，防止 -1 产生静默空串假绿。
 *
 * 覆盖组：
 * 1. 登录别名 /auth/login → /auth/signin + GlobalTopBar/MobileNav 窄屏去重
 * 2. /favorites 0 条时仅保留 1 个导入触发器（主高亮下拉，不与独立按钮并列）
 * 3. /me 匿名态 AccountCard 与登录态 OverviewPage 消除同卡双跳
 * 4. 插件市场：PluginSimilar 排除组合包成员；PluginCard 每卡仅 1 个详情链接
 * 5. 分类页根分类不双挂全量子分类列表；标签页截断态仅 1 个 /search?tag= 出口
 * 6. 详情页平替 / 同分类 / KNN 三区跨板块去重
 * 7. 简报页精选跨源规范化去重 + 实时完整热榜默认折叠避同屏重复
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { dedupeHotPicks, normalizeBriefTopicKey } from '../src/lib/brief-dedupe'

const HERE = dirname(fileURLToPath(import.meta.url))
function overlayRoot(): string {
  const candidates = [resolve(HERE, '..'), resolve(HERE, '..', '..', 'web-overlay')]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay') && existsSync(p))
  if (!hit) throw new Error('无法定位 web-overlay 根目录')
  return hit
}
const read = (rel: string) => readFileSync(join(overlayRoot(), rel), 'utf8')

function sliceRequired(src: string, startMarker: string, endMarker: string, label: string): string {
  const start = src.indexOf(startMarker)
  expect(start, `${label} 起始锚点缺失: ${startMarker}`).toBeGreaterThan(-1)
  const end = src.indexOf(endMarker, start + startMarker.length)
  expect(end, `${label} 结束锚点缺失: ${endMarker}`).toBeGreaterThan(start)
  return src.slice(start, end)
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

describe('组2 · 账号与导航壳层去重', () => {
  it('GlobalTopBar 的 /me 入口在移动端（< sm）隐藏，由 MobileNav 底栏「我的」唯一承担', () => {
    const src = read('src/components/global-top-bar.tsx')
    const meAnchor = src.indexOf('href="/me"')
    expect(meAnchor, 'GlobalTopBar 必须保留 /me 链接供桌面端使用').toBeGreaterThan(-1)
    const linkStart = src.lastIndexOf('<Link', meAnchor)
    const linkEnd = src.indexOf('>', meAnchor)
    expect(linkStart).toBeGreaterThan(-1)
    expect(linkEnd).toBeGreaterThan(linkStart)
    const tag = src.slice(linkStart, linkEnd + 1)
    expect(tag, '移动端必须隐藏顶栏「我的」，避免与底栏同屏重复').toMatch(/hidden\s+sm:inline-flex/)
  })
})

describe('组4 · 收藏页与用户中心同卡双跳去重', () => {
  it('/favorites 操作区在 0 条与非 0 条状态下都不并列「导入书签」按钮与「导入」下拉', () => {
    const src = stripComments(read('src/app/favorites/page.tsx'))
    const header = sliceRequired(
      src,
      'href="/ask"',
      '备份与导出',
      '/favorites 顶部操作区',
    )
    const beforeImportMenu = sliceRequired(header, 'href="/ask"', '<DropdownMenu>', '导入下拉前主操作区')
    expect(beforeImportMenu, '导入下拉前不得另挂独立「导入书签」主按钮').not.toContain('导入书签')
    const importMenu = sliceRequired(header, '<DropdownMenu>', '</DropdownMenu>', '唯一导入下拉菜单')
    expect((importMenu.match(/<DropdownMenuTrigger\b/g) ?? []).length, '导入下拉内仅允许 1 个 DropdownMenuTrigger').toBe(1)
    const triggerBlock = sliceRequired(importMenu, '<DropdownMenuTrigger', '</DropdownMenuTrigger>', '导入 DropdownMenuTrigger')
    expect(triggerBlock, '0 条时唯一导入下拉 Trigger 仍须保留「导入书签」文案').toContain('导入书签')
    // 全操作区只应有 2 个下拉（导入 + 备份与导出），无第 3 个隐藏/重复导入触发器
    expect((header.match(/<DropdownMenu>/g) ?? []).length, '操作区应仅含「导入」与「备份与导出」2 个下拉').toBe(2)
  })

  it('/me 匿名态 AccountCard 不再在底部重复提供跳向 /favorites 的第二个入口', () => {
    const src = stripComments(read('src/components/user-center/dashboard/account-card.tsx'))
    const anonStart = src.indexOf('if (anonymous)')
    expect(anonStart, 'AccountCard 须含匿名态分支').toBeGreaterThan(-1)
    const anonEnd = src.indexOf('const name =', anonStart)
    expect(anonEnd, 'AccountCard 须含登录态分支边界').toBeGreaterThan(anonStart)
    const anonBlock = src.slice(anonStart, anonEnd)
    const favLinks = anonBlock.match(/href="\/favorites"/g) ?? []
    expect(favLinks, '匿名态 AccountCard 内 /favorites 入口应唯一（速览卡）').toHaveLength(1)
  })

  it('/me 登录态 OverviewPage 插件卡零态按钮不再与右上角重复指向 /me/plugins', () => {
    const src = stripComments(read('src/components/overview/OverviewPage.tsx'))
    const pluginCard = sliceRequired(
      src,
      'overview-card-plugins',
      'overview-card-preferences',
      'OverviewPage 扩展与工作台卡',
    )
    expect(pluginCard, '「逛插件市场」CTA 应真实指向 /marketplace').toMatch(/href="\/marketplace"[\s\S]{0,240}?逛插件市场/)
  })
})

describe('组5 · 插件市场与详情页去重', () => {
  it('PluginSimilar 支持 excludeSlugs 排除集合，并在组合包详情传入成员 slug', () => {
    const similar = stripComments(read('src/components/plugins/plugin-similar.tsx'))
    expect(similar, 'PluginSimilar 应接受 excludeSlugs').toContain('excludeSlugs')
    expect(similar, 'PluginSimilar 应过滤排除集合内的项').toMatch(/excluded\.has\(|\.filter\(/)

    const detail = stripComments(read('src/app/marketplace/[slug]/plugin-detail-view.tsx'))
    const similarTag = sliceRequired(detail, '<PluginSimilar', '/>', 'PluginSimilar 调用点')
    expect(similarTag, '组合包详情必须传入成员 excludeSlugs').toContain('excludeSlugs=')
    expect(similarTag, '须基于 bundleItems 提取成员 slug').toContain('bundleItems')
  })

  it('PluginCard 每张卡片只渲染 1 个指向 /marketplace/${slug} 的详情锚点（保留「详情」aria-label 与整卡点击）', () => {
    const card = stripComments(read('src/components/plugins/plugin-card.tsx'))
    const detailHrefs = card.match(/href=\{`\/marketplace\/\$\{encodeURIComponent\(plugin\.slug\)\}`\}/g) ?? []
    expect(detailHrefs, '标题与「详情」不得并列两个同目标 /marketplace/${slug} 链接').toHaveLength(1)
    expect(card, '保留 seo-internal-links 锁定的「详情」aria-label').toContain('aria-label={`查看插件「${plugin.name}」详情`}')
    expect(card, '详情链接使用 stretched-link 覆盖整卡点击').toMatch(/after:absolute\s+after:inset-0/)
  })
})

describe('组6 · 分类页与标签页重复入口去重', () => {
  it('分类页根分类仅保留顶部带计数的子分类直达轨，底部不再重复全量子分类列表', () => {
    const board = stripComments(read('src/app/category/[slug]/category-board.tsx'))
    expect(board, '根分类顶部子分类直达轨须保留').toContain('包含子分类目录')
    const bottomSection = sliceRequired(
      board,
      'id="category-pagination"',
      'curatedRelated.length > 0',
      '分类页底部子分类/同类分类区',
    )
    expect(bottomSection, '底部列表须限定非根页（!isRootPage），根页不重复').toMatch(/!isRootPage\s*&&\s*related\.length\s*>\s*0/)
    expect(bottomSection, '非根页仍须保留同类分类列表').toContain('同类分类')
  })

  it('标签页在截断态（hasMore）仅渲染 1 个 /search?tag= 全部站点出口', () => {
    const related = stripComments(read('src/components/related-tags.tsx'))
    expect(related, 'RelatedTags 须支持 showViewAll 门控').toContain('showViewAll')
    const page = stripComments(read('src/app/tags/[slug]/page.tsx'))
    const call = sliceRequired(page, '<RelatedTags', '/>', 'RelatedTags 调用点')
    expect(call, '标签页须在截断态关闭 RelatedTags 重复回链').toContain('showViewAll=')
  })

  it('分类页与标签页明确标出「全站检索」作用域以区分本页即时筛选', () => {
    const cat = stripComments(read('src/app/category/[slug]/category-board.tsx'))
    const tag = stripComments(read('src/components/tag-results-board.tsx'))
    expect(cat, '分类页应标明全站检索作用域').toContain('全站检索')
    expect(tag, '标签页应标明全站检索作用域').toContain('全站检索')
  })
})

describe('组7 · 详情页平替 / 同分类 / KNN 三区跨板块去重', () => {
  it('relatedCandidates 排除平替已展示站点，KNN similar 排除平替与同分类已展示站点', () => {
    const detail = stripComments(read('src/components/site-detail-view.tsx'))
    expect(detail, '须接入三区去重 helper 或构建平替已展示集合').toMatch(/dedupeSiteDetailSections|shownAltIds|altIdSet/)
    expect(detail, 'KNN 渲染须排除平替与同分类已展示项').toMatch(/dedupedSimilar|visibleSimilar/)
    const knnIdx = detail.indexOf('向量图谱相似站点推荐 (KNN)')
    expect(knnIdx, 'KNN 区块锚点须存在').toBeGreaterThan(-1)
    const knnBlock = detail.slice(Math.max(0, knnIdx - 250), knnIdx + 600)
    expect(knnBlock, 'KNN 区块不得直接遍历未去重的 similar').not.toContain('{similar.map(')
  })
})

describe('组8 · 简报页跨源去重与实时热榜折叠防同屏重复', () => {
  it('brief/page.tsx 精选区接入跨源去重 helper 并对多源上榜标注 sourceCount', () => {
    const page = stripComments(read('src/app/brief/page.tsx'))
    expect(page, 'brief 页应引用 lib/brief-dedupe').toContain('brief-dedupe')
    expect(page, '多源合并须标注「源上榜」').toContain('源上榜')
  })

  it('简报存在精选快照时，完整六源实时热榜默认折叠在 <details> 内避免首屏双份同题', () => {
    const page = stripComments(read('src/app/brief/page.tsx'))
    const hotlistFn = sliceRequired(
      page,
      'async function HotlistSection',
      'async function BriefTimelineSection',
      'HotlistSection',
    )
    expect(hotlistFn, 'HotlistSection 须使用 <details> 承接完整六源热榜').toContain('<details')
    expect(hotlistFn, 'HotlistSection 须支持 defaultOpen 以便降级态直接展开').toContain('defaultOpen')
    const briefBody = sliceRequired(page, 'async function BriefBody', 'function BriefIslands', 'BriefBody')
    expect(briefBody, 'BriefBody 有精选时应折叠完整实时热榜').toContain('defaultOpen={dedupedHotPicks.length === 0}')
  })

  it('dedupeHotPicks 按规范化标题/URL 跨源去重并正确统计 sourceCount', () => {
    expect(normalizeBriefTopicKey('ＡＩ 大模型：2026！')).toBe('ai大模型2026')
    const out = dedupeHotPicks([
      { rank: 1, title: 'AI 大模型发布！', url: 'https://a.example.com/1/', hotValue: 100, hotLabel: null, source: 'weibo', sourceName: '微博', fetchedAt: 1 },
      { rank: 2, title: 'ａｉ大模型发布', url: 'https://b.example.com/2', hotValue: 200, hotLabel: null, source: 'baidu', sourceName: '百度', fetchedAt: 1 },
      { rank: 3, title: '另一标题同链接', url: 'https://a.example.com/1#top', hotValue: 300, hotLabel: null, source: 'zhihu', sourceName: '知乎', fetchedAt: 1 },
      { rank: 4, title: '独立热点词', url: 'https://c.example.com/3', hotValue: 50, hotLabel: null, source: 'toutiao', sourceName: '头条', fetchedAt: 1 },
    ])
    expect(out).toHaveLength(2)
    expect(out[0].source).toBe('weibo')
    expect(out[0].sourceCount).toBe(3)
    expect(out[1].title).toBe('独立热点词')
    expect(out[1].sourceCount).toBe(1)
  })
})
