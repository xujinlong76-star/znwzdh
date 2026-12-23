import { describe, expect, it } from 'vitest'

import {
  DEFAULT_MARKETPLACE_SORT,
  MARKETPLACE_KIND_LABELS,
  MARKETPLACE_KINDS,
  countSortDegenerateKind,
  isCountSortDegenerate,
  marketplaceSortLabel,
  marketplaceKindLabel,
} from '../src/lib/plugins/marketplace-filters'

/**
 * 计数型排序退化判定（Phase 2 批 A）：
 * 种子 install/star/review 全 0 时，安装 / 星标 / 评分 / 飙升四种排序键全部相等、
 * 只剩 created_at 倒序兜底，与「最新发布」同序——页面须如实注明，不得编假数据
 * 让排序看起来分化。判定只看已加载项：排序把最大值放最前，首屏全 0 即全局全 0。
 */
describe('isCountSortDegenerate（排序退化注明）', () => {
  const zero = { installCount: 0, starCount: 0, reviewCount: 0 }
  const zeroNoReview = { installCount: 0, starCount: 0 }

  it('四种计数型排序在全 0 时退化', () => {
    for (const sort of ['popular', 'stars', 'rating', 'trending'] as const) {
      expect(isCountSortDegenerate(sort, [zero, zeroNoReview])).toBe(true)
    }
  })

  it('最新发布 / 最近更新是时间排序本身，不退化、不注明日', () => {
    expect(isCountSortDegenerate('new', [zero])).toBe(false)
    expect(isCountSortDegenerate('updated', [zero])).toBe(false)
  })

  it('每种排序只看自己的键：别家计数非 0 不影响本排序退化', () => {
    // :3001 实测（2026-11-17）：安装 2 次、星标 2 次、评价全 0。
    // 旧断言「任一计数非 0 即不退化」是共享谓词的误判：rating 的键只有评价，
    // 评价全 0 时 rating 已退化、必须注明；popular/stars 同理只看自己的键。
    // 旧断言已按新行为改写（守卫断言只可按新行为改写，不删除）。
    expect(isCountSortDegenerate('popular', [zero, { installCount: 0, starCount: 2, reviewCount: 1 }])).toBe(true)
    expect(isCountSortDegenerate('popular', [zero, { installCount: 1, starCount: 0, reviewCount: 0 }])).toBe(false)
    expect(isCountSortDegenerate('stars', [zero, { installCount: 1, starCount: 0, reviewCount: 0 }])).toBe(true)
    expect(isCountSortDegenerate('stars', [zero, { installCount: 0, starCount: 2, reviewCount: 0 }])).toBe(false)
    expect(isCountSortDegenerate('rating', [zero, { installCount: 1, starCount: 2, reviewCount: 0 }])).toBe(true)
    expect(isCountSortDegenerate('rating', [zero, { installCount: 0, starCount: 0, reviewCount: 1 }])).toBe(false)
    expect(isCountSortDegenerate('trending', [zero, { installCount: 1, starCount: 0, reviewCount: 0 }])).toBe(false)
    expect(isCountSortDegenerate('trending', [zero, { installCount: 0, starCount: 2, reviewCount: 0 }])).toBe(false)
    expect(isCountSortDegenerate('trending', [zero, { installCount: 0, starCount: 0, reviewCount: 1 }])).toBe(false)
  })

  it('退化时报出是哪个键（板面文案只说该键，不再三键并提）', () => {
    expect(countSortDegenerateKind('popular', [zero])).toBe('install')
    expect(countSortDegenerateKind('stars', [zero])).toBe('star')
    expect(countSortDegenerateKind('rating', [zero])).toBe('review')
    expect(countSortDegenerateKind('trending', [zero])).toBe('trending')
    expect(countSortDegenerateKind('new', [zero])).toBeNull()
    expect(countSortDegenerateKind('popular', [{ installCount: 1, starCount: 0, reviewCount: 0 }])).toBeNull()
  })

  it('trending 下任一举报非 0 即撤注明（飙升分含 -report_count*10，与 new 分叉）', () => {
    const reported = { installCount: 0, starCount: 0, reviewCount: 0, reportCount: 1 }
    expect(isCountSortDegenerate('trending', [zero, reported])).toBe(false)
    expect(isCountSortDegenerate('trending', [reported])).toBe(false)
  })

  it('popular / stars / rating 下举报非 0 仍注明（排序键不含 report_count）', () => {
    const reported = { installCount: 0, starCount: 0, reviewCount: 0, reportCount: 3 }
    for (const sort of ['popular', 'stars', 'rating'] as const) {
      expect(isCountSortDegenerate(sort, [zero, reported])).toBe(true)
    }
  })

  it('空列表不注明（0 命中走空态，不叠加两条提示）', () => {
    expect(isCountSortDegenerate('popular', [])).toBe(false)
    expect(isCountSortDegenerate('trending', [])).toBe(false)
  })

  it('DEFAULT_MARKETPLACE_SORT 是 trending，首屏默认即计数型排序', () => {
    expect(DEFAULT_MARKETPLACE_SORT).toBe('trending')
  })

  it('退化时排序标签诚实化：无数据不叫飙升榜/星标最多（假榜诚实化）', () => {
    // 旧行为：全 0 时下拉仍写「🔥 7天飙升榜」，只有下方小字注明退化，
    // 标题本身仍在宣称一个不存在的榜。标签须随退化改口。
    expect(marketplaceSortLabel('trending', 'trending')).toBe('最新发布（暂无飙升数据）')
    expect(marketplaceSortLabel('stars', 'star')).toBe('最新发布（暂无星标）')
    expect(marketplaceSortLabel('popular', 'install')).toBe('最新发布（暂无安装）')
    expect(marketplaceSortLabel('rating', 'review')).toBe('最新发布（暂无评价）')
  })

  it('未退化时标签不变，退化种类与排序不匹配时不改口', () => {
    expect(marketplaceSortLabel('trending', null)).toBe('🔥 7天飙升榜')
    expect(marketplaceSortLabel('stars', null)).toBe('星标最多')
    expect(marketplaceSortLabel('new', null)).toBe('最新发布')
    expect(marketplaceSortLabel('trending', 'star')).toBe('🔥 7天飙升榜')
  })
})

describe('marketplaceKindLabel（深测 1217：kind 标题显示原始 slug）', () => {
  // 公网实测 ?kind=workspace-preset 的 title 是「插件市场 · workspace-preset」：
  // generateMetadata 直接拼原始 kind。标签表须与板面下拉同一份、覆盖全部 kind。
  it('全部 kind 都有中文标签，workspace-preset 不再露 slug', () => {
    for (const kind of MARKETPLACE_KINDS) {
      expect(MARKETPLACE_KIND_LABELS[kind]).toBeTruthy()
      expect(marketplaceKindLabel(kind)).toBe(MARKETPLACE_KIND_LABELS[kind])
    }
    expect(marketplaceKindLabel('workspace-preset')).toBe('工作台预设')
  })
  it('未知 kind 回退原始值（不编标签）', () => {
    expect(marketplaceKindLabel('not-a-kind')).toBe('not-a-kind')
    expect(marketplaceKindLabel('')).toBe('')
  })
})

describe('无效 kind 不静默回退全量（深测 1223 N3）', () => {
  // 公网实测 ?kind=nonexistent-kind-xyz 返回 200 全量 79 条、无提示，
  // 与无参一致——用户以为在看该类型，实际是全量。无效 kind 须被显式
  // 保留为 invalidKind，页面据此出空态/提示，不冒充全量结果。
  it('parse 保留无效 kind 于 invalidKind，kind 本身为空', async () => {
    const { parseMarketplaceFilters } = await import('../src/lib/plugins/marketplace-filters')
    const s = parseMarketplaceFilters('?kind=nonexistent-kind-xyz')
    expect(s.kind).toBe('')
    expect(s.invalidKind).toBe('nonexistent-kind-xyz')
  })
  it('合法 kind 与无 kind 时 invalidKind 为空', async () => {
    const { parseMarketplaceFilters } = await import('../src/lib/plugins/marketplace-filters')
    expect(parseMarketplaceFilters('?kind=site-pack').invalidKind).toBe('')
    expect(parseMarketplaceFilters('').invalidKind).toBe('')
    expect(parseMarketplaceFilters('?kind=').invalidKind).toBe('')
  })
  it('buildMarketplaceQuery 回写无效 kind，地址栏不被静默抹掉', async () => {
    const { parseMarketplaceFilters, buildMarketplaceQuery } = await import(
      '../src/lib/plugins/marketplace-filters'
    )
    const s = parseMarketplaceFilters('?kind=nonexistent-kind-xyz')
    expect(buildMarketplaceQuery(s)).toContain('kind=nonexistent-kind-xyz')
  })
  it('页面与板面据 invalidKind 出提示且不取全量（源码守卫）', async () => {
    const { readFileSync } = await import('node:fs')
    const page = readFileSync(
      new URL('../src/app/marketplace/page.tsx', import.meta.url),
      'utf8',
    )
    const board = readFileSync(
      new URL('../src/components/plugin-market-board.tsx', import.meta.url),
      'utf8',
    )
    expect(page).toContain('invalid-kind-notice')
    expect(page).toContain('initialInvalidKind')
    expect(board).toContain('initialInvalidKind')
  })
})
