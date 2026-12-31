/**
 * 详情页同类对比入口守卫测试（Batch 4 Phase 1 第 3 项）。
 *
 * 环境：仓库 vitest 是 node 环境、无 jsdom / @testing-library——组件挂载
 * 测不了（见 handoff-card.test.ts 同款说明），接线与空态纪律走源码守卫体例。
 * pick 上限的纯函数行为见 compare-logic.test.ts（toggleComparePick）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = dirname(fileURLToPath(import.meta.url))

/** 定位并读取 overlay 里的文件；镜像副本（apps/web/test）不会被误当成源 */
function overlaySource(rel: string): string {
  const candidates = [resolve(HERE, '..', rel), resolve(HERE, '..', '..', 'web-overlay', rel)]
  const hit = candidates.find((p) => p.replace(/\\/g, '/').includes('/web-overlay/') && existsSync(p))
  if (!hit) throw new Error('无法定位 overlay 文件 ' + rel + '（候选：' + candidates.join(' | ') + '）')
  return readFileSync(hit, 'utf8')
}

/** 去掉块注释与行注释：守卫断言的是「代码真的用了」，不是「注释里提到了」 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|\s)\/\/.*$/gm, '$1')
}

const detail = overlaySource('src/components/site-detail-view.tsx')
// 2026-12-04 巨型模块拆分批二：navhub-api 按域拆至 src/lib/navhub-api/catalog.ts（fetchSimilarByTags 所在域），读入口+子模块合并源码，断言意图不变。
const api = overlaySource('src/lib/navhub-api.ts') + overlaySource('src/lib/navhub-api/catalog.ts')
const compareLib = overlaySource('src/lib/compare.ts')

describe('同类文案可点击', () => {
  it('“可横向对比”是按钮，点击滚动到相关站点区', () => {
    const code = stripComments(detail)
    expect(code).toContain('可横向对比')
    expect(code).toContain('onClick={scrollToRelated}')
    expect(code).toContain("document.getElementById('related-sites-heading')")
    // 不再是纯文本句子的一部分
    expect(code).not.toContain('个同类条目可横向对比`')
  })
})

describe('候选来源：共享标签 /similar + alternative 关系边，不用 KNN', () => {
  it('navhub-api 有 fetchSimilarByTags，走 GET /api/sites/:id/similar', () => {
    const code = stripComments(api)
    expect(code).toContain('export async function fetchSimilarByTags')
    expect(code).toContain("'/api/sites/' + encodeURIComponent(siteId) + '/similar?limit='")
  })

  it('详情页用 fetchSimilarByTags 取候选，并与服务端相关区合并去重', () => {
    const code = stripComments(detail)
    expect(code).toContain('fetchSimilarByTags')
    expect(code).toContain('mergeCompareCandidates(id, initialRelated, similarByTags)')
  })

  it('候选合并里不用 KNN：merge 调用不含 KNN 的 similar 状态', () => {
    const code = stripComments(detail)
    const mergeAt = code.indexOf('mergeCompareCandidates(id, initialRelated, similarByTags)')
    expect(mergeAt).toBeGreaterThan(-1)
    expect(code.slice(mergeAt, mergeAt + 80)).not.toContain('fetchSimilar(')
    // KNN 仍只供它自己的“向量图谱相似推荐”区用，不进候选
    expect(code).toContain('fetchSimilar(id, 6')
  })

  it('alternative 关系边进候选：平替卡片按 targetSiteId 参与点选', () => {
    const code = stripComments(detail)
    expect(code).toContain("relations.filter((r) => r.relationType === 'alternative')")
    expect(code).toContain('alt.targetSiteId')
  })
})

describe('pick-state（U-7 去门槛）：候选人人可勾，选择态存本机，上限 4 个（含本站）', () => {
  it('候选不再过收藏门槛：三区无 isFavorite 分支、无“收藏后可加入对比”', () => {
    const code = stripComments(detail)
    expect(code).not.toContain('收藏后可加入对比')
    expect(code).not.toContain('favorites.isFavorite(s.id)')
    expect(code).not.toContain('favorites.isFavorite(alt.targetSiteId)')
    expect(code).not.toContain('favorites.isFavorite(alt.id)')
  })

  it('三区勾选按钮恒在：相关区、平替区、兜底平替区各一处 aria 完整的勾选钮', () => {
    const code = stripComments(detail)
    const occurrences = code.split('aria-label={`加入对比：').length - 1
    expect(occurrences).toBe(3)
    expect(code).toContain('加入对比（不用登录）')
  })

  it('上限 4 个：本站占 1 席，容量预检超限明说（本机选择态口径）', () => {
    const code = stripComments(detail)
    expect(code).toContain('useCompareSelection')
    expect(code).toContain('compareSelection.length + needed > MAX_COMPARE_SITES')
    expect(code).toContain('一次最多对比 ${MAX_COMPARE_SITES} 个站点（含本站），请先取消一个再选。')
    expect(code).toContain('已选 {compareEffectiveCount}/4')
    expect(code).toContain('comparePickNote')
    expect(stripComments(compareLib)).toContain('一次最多对比 ${MAX_COMPARE_SITES} 个站点，请先取消一个再选。')
  })

  it('标题恢复导航、勾选走按钮：三区切换处理同源，外链仍是真外链', () => {
    const code = stripComments(detail)
    expect(code).toContain('handleToggleComparePick(s.id)')
    expect(code).toContain('handleToggleComparePick(alt.targetSiteId as string)')
    expect(code).toContain('handleToggleComparePick(alt.id)')
    // 外链图标仍是真外链（safeHref），不被拦截
    // A8 后外链走 SiteOutboundLink 统一组件，aria 文案经 ariaLabel prop 传入（组件内落 aria-label）
    expect(code).toContain("ariaLabel={`访问 ${s.title} 官网`}")
  })

  it('勾选后跳 /compare?siteIds=：本站在首位 + 本机选择态，凑满 2 个才可用', () => {
    const code = stripComments(detail)
    expect(code).toContain('buildCompareHref([id, ...compareSelection.map((e) => e.id)])')
    expect(code).toContain('buildCompareHref(compareSelection.map((e) => e.id))')
    expect(code).toContain('disabled={compareEffectiveCount < 2}')
  })

  it('详情页挂对比托盘：跨页选择态在详情页可见可达', () => {
    const code = stripComments(detail)
    expect(code).toContain('<CompareTray />')
  })
})

describe('N5：pick 栏共享，平替区就地可见出口', () => {
  it('pick 栏抽成共享渲染函数，三处共用同一份', () => {
    const code = stripComments(detail)
    expect(code).toContain('const renderComparePickBar = () => (')
    expect(code).toContain('已选 {compareEffectiveCount}/4')
    // 定义不带 ()，调用点恰好 3 处：平替区、兜底平替区、相关区
    const calls = code.split('renderComparePickBar()').length - 1
    expect(calls).toBe(3)
  })

  it('平替区顶部挂 pick 栏，选完就地可见出口', () => {
    const code = stripComments(detail)
    const start = code.indexOf('id="alternatives-section"')
    const end = code.indexOf('alternativesFallback.length > 0', start)
    expect(start).toBeGreaterThan(-1)
    expect(code.slice(start, end)).toContain('renderComparePickBar()')
  })

  it('死链兜底平替区与主平替区一致：顶部 pick 栏 + 卡片 pick-state', () => {
    const code = stripComments(detail)
    const start = code.indexOf('alternativesFallback.length > 0')
    const end = code.indexOf('ecosystemRelations.length > 0', start)
    expect(start).toBeGreaterThan(-1)
    const section = code.slice(start, end)
    expect(section).toContain('renderComparePickBar()')
    expect(section).toContain('handleToggleComparePick(alt.id)')
    // U-7：兜底平替区同样人人可勾，无收藏门槛文案
    expect(section).not.toContain('收藏后可加入对比')
    expect(section).toContain('aria-label={`加入对比：${alt.title}`}')
  })

  it('相关区仍用同一份 pick 栏', () => {
    const code = stripComments(detail)
    const start = code.indexOf('id="related-sites-heading"')
    expect(start).toBeGreaterThan(-1)
    expect(code.slice(start)).toContain('renderComparePickBar()')
  })
})

describe('N7：对比入口按钮只在相关区实际存在时出现', () => {
  it('hasRelatedSection 与相关区渲染条件同源', () => {
    const code = stripComments(detail)
    // 分类入口可单独展示，但不能据此承诺有可勾选卡片或提供无目标的跳转。
    expect(code).toMatch(/const\s+hasRelatedSection\s*=\s*relatedCandidates\.length\s*>\s*0\s*;?\s*$/m)
    expect(code).toMatch(/\{hasRelatedSection\s*&&\s*\(\s*<section\s+aria-labelledby="related-sites-heading"/)
    expect(code).toMatch(/<\/section>\s*\)\}\s*\{relatedCategory\s*&&\s*\(\s*<Link\s+href=\{`\/category\/\$\{encodeURIComponent\(relatedCategory\.slug\)/)
  })

  it('按钮由 hasRelatedSection 门控，不再只看 categoryCount > 1', () => {
    const code = stripComments(detail)
    const btnAt = code.indexOf('可横向对比')
    expect(btnAt).toBeGreaterThan(-1)
    // 按钮前的最近门控是 hasRelatedSection，且 categoryCount 的计数句已在其前闭合
    const gateAt = code.lastIndexOf('hasRelatedSection && (', btnAt)
    const countAt = code.lastIndexOf('categoryCount > 1', btnAt)
    expect(gateAt).toBeGreaterThan(-1)
    expect(countAt).toBeGreaterThan(-1)
    expect(countAt).toBeLessThan(gateAt)
  })

  it('档案句只陈述同类条目数，不暗示 N 个全部可比', () => {
    const code = stripComments(detail)
    expect(code).toContain('该分类下另有 {categoryCount - 1} 个同类条目')
    // U-7：按钮 title 讲明人人可勾、不用登录
    expect(code).toContain('去相关站点区勾选同类站点，横向对比（不用登录）')
  })
})
