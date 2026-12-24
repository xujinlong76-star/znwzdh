import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 卡片 → 站内站点详情（/site/{id}）。
 *
 * 改的是什么：卡片此前只有「整卡直达外站」一条路，用户想看收录详情
 * （标签、平替、健康度）必须自己拼 URL。现在标题是站内内链，卡片主体
 * 仍开外站。
 *
 * 棘手的约束是键盘模型：整卡只能有一个 Tab 停留点。标题内链因此
 * tabIndex=-1，键盘用户经 → 进入操作区后，用共用的「详情」按钮到达同一目标；
 * 三个密度变体必须各接一次，漏一个就有一种密度键盘不可达。
 */

const SRC = join(import.meta.dirname, '..', 'src')
const code = readFileSync(join(SRC, 'components', 'navigation-card.tsx'), 'utf8')
const controller = readFileSync(join(SRC, 'components', 'site-item-shell.tsx'), 'utf8')

describe('卡片标题站内详情内链', () => {
  // S2 迁移（2026-11-26）：标准档标题内链经 SiteCard href/titleLinkProps 传
  // （href={hasSiteDetail ? siteDetailHref : undefined} 形态），紧凑/富卡不变。
  it('三种密度都渲染 /site/{id} 标题内链', () => {
    // 2026-12-24 slug 化：内链走 siteDetailPath（slug 优先、缺失退 id）
    expect(code).toContain('const siteDetailHref = siteDetailPath(item)')
    // 3 处标题内链 + detailAction() 里 1 处共用操作入口。
    // W31：WIP 把标准/富卡/紧凑三档标题统一走 SiteCard 的 href 条件 prop，
    // 且多带一个编辑态守卫（编辑态不渲染内链），形态由
    // `href={siteDetailHref}` 变成 `href={hasSiteDetail && !isEditingLayout ? siteDetailHref : undefined}`。
    // 断不变量：两种形态合计 4 处，其中 detailAction 1 处无守卫、三档标题各 1 处带守卫。
    const hrefs =
      code.match(
        /href=\{siteDetailHref\}|href=\{hasSiteDetail(?: && !isEditingLayout)? \? siteDetailHref : undefined\}/g,
      ) ?? []
    expect(hrefs.length).toBe(4)
    expect((code.match(/href=\{siteDetailHref\}/g) ?? []).length).toBe(1)
    expect(
      (code.match(/href=\{hasSiteDetail(?: && !isEditingLayout)? \? siteDetailHref : undefined\}/g) ?? []).length,
    ).toBe(3)
  })

  it('标题内链与详情入口都不新增 Tab 停留点（tabIndex=-1）', () => {
    // S2–S4 迁移后：detailAction 1 处 JSX 形态 + 三档 href 条件 prop 形态，合计 4。
    const matches = [
      ...code.matchAll(
        /href=\{(?:siteDetailHref|hasSiteDetail(?: && !isEditingLayout)? \? siteDetailHref : undefined)\}[\s\S]{0,700}?>/g,
      ),
    ]
    expect(matches.length).toBe(4)
    // 三档 tabIndex 经 titleLinkProps 对象字面量传（tabIndex: -1），detailAction 仍是 JSX 属性。
    for (const m of matches) expect(m[0]).toMatch(/tabIndex=\{-1\}|tabIndex: -1/)
  })

  it('自定义合成站点不渲染详情内链（/site/{id} 会 404）', () => {
    expect(code).toContain("const hasSiteDetail = !item.id.startsWith('custom_site_')")
    // 三变体都有守卫：S2–S4 迁移后三档全走 SiteCard href 条件 prop（quoted 形态）；
    // detailAction() 的条件是箭头函数体（无大括号），不计入本断言。
    expect((code.match(/\{hasSiteDetail \? \(/g) ?? []).length).toBe(0)
    expect(
      (code.match(/href=\{hasSiteDetail(?: && !isEditingLayout)? \? siteDetailHref : undefined\}/g) ?? []).length,
    ).toBe(3)
  })

  it('多选模式下标题点击与整卡同语义：不导航，只切换选中', () => {
    // 点击语义已收进共享 controller，调用方通过 onTitleClick / detailAction 复用。
    const idx = controller.indexOf('const handleDetailClick')
    expect(idx).toBeGreaterThan(-1)
    const body = controller.slice(idx, controller.indexOf('const handleTagClick', idx))
    expect(body).toContain('if (!selectable) return')
    expect(body.indexOf('if (!selectable) return')).toBeLessThan(body.indexOf('preventDefault', body.indexOf('if (!selectable) return')))
    expect(body).toContain('onToggleSelect?.(item.id)')
    expect(code).toContain('onTitleClick={handleDetailClick}')
  })

  it('操作区有键盘可达的详情入口（共用 detailAction，三变体各用一次）', () => {
    expect(code).toContain('data-card-action=""')
    expect(code).toContain('title="查看站点详情"')
    expect(code.match(/detailAction\(/g)?.length).toBe(3)
    expect(code).toContain('aria-label={`查看站点详情：${item.title}`}')
  })

  it('外链覆盖层有可读名称，且禁止原生链接拖拽（不劫持 DIY 拖拽）', () => {
    // 多选态 label 带「按空格切换选中」（580b963 键盘批量整理有意加的读屏提示：
    // 多选态 Space/Enter 只切换选中、永不 Peek/导航，见 navigation-card handleKeyDown）；
    // 标准档 S2 后经 overlayProps 传（对象字面量形态）。
    expect(code).toContain("'aria-label': selectable ? `选择站点：${item.title}，按空格切换选中` : `访问 ${item.title}`")
    // W31：SiteCard 迁移后每个卡片变体拆成「覆盖层锚点」+「标题内链」两处，
    // 两处都必须禁原生拖拽（否则 HTML5 DnD 会抢 dnd-kit 的手势）。原断言按
    // 旧骨架数 5 处，新骨架 9 处——数量变了但每个覆盖层/标题链接都覆盖到。
    // 断不变量：draggable=false 出现次数 >= 覆盖层数（3 个 overlayProps + 1 Bento + 1 缩略图），
    // 且三处 overlayProps 块内都带 draggable: false。
    const draggable =
      (code.match(/draggable=\{false\}/g) ?? []).length + (code.match(/draggable: false,/g) ?? []).length
    expect(draggable).toBeGreaterThanOrEqual(5)
    const overlayBlocks = [...code.matchAll(/overlayProps=\{\{[\s\S]{0,900}?\n\s*\}\}/g)]
    expect(overlayBlocks.length).toBe(3)
    for (const b of overlayBlocks) expect(b[0]).toContain('draggable: false,')
  })
})
