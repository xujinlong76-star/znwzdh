/**
 * 成就徽章图标 D 风格（2026-12-01）断言：
 * emoji → lucide 字形 + 极简线条章体（透明底细线圆环 + 墨色字形，阶梯只靠
 * 环线宽/环色与盘下圆点）。只锁设计字段（icon/tier/rank/rankMax）
 * 与渲染契约；获得条件（earned / 进度）一字未改，另由 rich 档案回归 32/33。
 *
 * 逐枚图标改写（2026-12-01 18:10 William 令）：图标按每枚徽章具体内容
 * 逐枚设计（29 个 lucide 字形 + 4 枚手绘，见
 * ~/workspace/verify-logs/growth-badge-pericon-1201/01-design.md），
 * BadgeIconId 由 14 个家族键扩为 33 枚逐枚键。故原「同家族同字形」断言
 * 按新行为改写为「33 枚逐枚对照表」断言（每枚的 icon/tier/rank/rankMax
 * 逐项锁定，覆盖面不减反增）；其余断言（获得逻辑、渲染契约、圆点、
 * 未解锁态）一字未删，仅把已退役的家族键示例换成现行逐枚键。
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import {
  deriveBadges,
  emptyProfile,
  growthDayKey,
  type Badge,
  type BadgeTier,
  type GrowthProfile,
} from '../src/lib/growth'
import { BADGE_ICON_IDS, BadgeIcon } from '../src/components/user-center/badge-icon'

function at(month: number, day: number, hour = 12): Date {
  return new Date(2026, month - 1, day, hour)
}

/** 造满格档案：除绝版「初代传说」外 32/33 应点亮 */
function richProfile(): GrowthProfile {
  const p = emptyProfile(at(11, 9))
  const feat = (count: number) => ({ count, firstDate: '2026-08-01' })
  // 100 个不同日子：前 30 天含 ai_find，全 100 天含 brief_read
  for (let i = 0; i < 100; i += 1) {
    const d = new Date(2026, 7, 1 + i, 12)
    const k = growthDayKey(d)
    p.days[k] = {
      ...p.days[k],
      xp: 40,
      seasonXp: 0,
      visitGranted: true,
      usageXp: 40,
      counts: { ai_find: i < 30 ? 1 : 0, brief_read: 1, site_open: 1 },
      idleMinutes: 0,
      sitesOpened: [],
      categoriesVisited: [],
      newCategories: [],
      searchTerms: [],
      pageVisits: [],
      favRewarded: 0,
      watchlistNew: 0,
      customSiteAdded: 0,
      dailySlots: null,
      dailyGranted: [],
      chestGranted: false,
      seasonZoneVisit: false,
      taskXp: 0,
    }
    p.activeDates.push(k)
  }
  p.features = {
    ai_find: feat(30),
    ai_chat: feat(1),
    scene_open: feat(24),
    category_visit: feat(14),
    search: feat(100),
    drama_visit: feat(3),
    site_open: feat(200),
    favorite_add: feat(60),
    watchlist_progress: feat(50),
    brief_read: feat(100),
  }
  p.scenes = Array.from({ length: 24 }, (_, i) => `scene-${i + 1}`)
  p.categories = Array.from({ length: 14 }, (_, i) => `cat-${i + 1}`)
  p.sitesOpened = Array.from({ length: 200 }, (_, i) => `site-${i + 1}`)
  p.dramaDates = ['2026-08-02', '2026-08-03', '2026-08-04']
  p.rewardedFavIds = Array.from({ length: 60 }, (_, i) => `fav-${i + 1}`)
  p.idleTotalMinutes = 3000
  p.longestStreak = 365
  p.pureLongestStreak = 365
  p.homepageClaimedAt = '2026-08-02T00:00:00.000Z'
  return p
}

const byId = (badges: Badge[], id: string): Badge => {
  const b = badges.find((x) => x.id === id)
  expect(b, `应有徽章 ${id}`).toBeDefined()
  return b!
}

describe('成就徽章图标重设计：33 枚全量设计字段', () => {
  it('33 枚、id 唯一、字形键合法、无 emoji 残留', () => {
    const badges = deriveBadges(emptyProfile(at(11, 9)), at(11, 9))
    expect(badges).toHaveLength(33)
    expect(new Set(badges.map((b) => b.id)).size).toBe(33)
    for (const b of badges) {
      expect(BADGE_ICON_IDS, `${b.id} 的 icon 应在字形表里`).toContain(b.icon)
      expect(['starter', 'bronze', 'silver', 'gold', 'legend'], `${b.id} 的 tier 非法`).toContain(b.tier)
      expect(b.rank, `${b.id} rank 应在 [1, rankMax]`).toBeGreaterThanOrEqual(1)
      expect(b.rank, `${b.id} rank 应在 [1, rankMax]`).toBeLessThanOrEqual(b.rankMax)
      expect(b.icon, `${b.id} 不得再用 emoji`).not.toMatch(/\p{Extended_Pictographic}/u)
    }
    // 33 枚逐枚字形键全部被用上且互不相同（零撞图、无死字形）
    expect(BADGE_ICON_IDS, '逐枚字形键应为 33 个').toHaveLength(33)
    expect(new Set(badges.map((b) => b.icon)).size).toBe(BADGE_ICON_IDS.length)
  })

  it('33 枚逐枚对照：每枚 icon/tier/rank/rankMax 与设计文档逐枚一致', () => {
    // 对照表源：growth-badge-pericon-1201/02-comparison.md（图标逐枚按内容设计，
    // 阶梯家族内字形逐阶递进而非同图；tier/rank/rankMax 与改前逐项相同）
    const badges = deriveBadges(emptyProfile(at(11, 9)), at(11, 9))
    const table: Array<[string, string, string, number, number]> = [
      ['first-step', 'footprints', 'starter', 1, 1],
      ['ai-navigator-1', 'navigation', 'bronze', 1, 3],
      ['ai-navigator-2', 'compass', 'silver', 2, 3],
      ['ai-navigator-3', 'radar', 'gold', 3, 3],
      ['cat-talk', 'cat-talk', 'starter', 1, 1],
      ['scene-roamer-1', 'map-pin', 'bronze', 1, 3],
      ['scene-roamer-2', 'map', 'silver', 2, 3],
      ['scene-roamer-3', 'globe', 'gold', 3, 3],
      ['category-roamer-1', 'grid-2x2', 'bronze', 1, 3],
      ['category-roamer-2', 'layout-grid', 'silver', 2, 3],
      ['category-roamer-3', 'layout-dashboard', 'gold', 3, 3],
      ['dual-habitat-1', 'dual-habitat-1', 'bronze', 1, 3],
      ['dual-habitat-2', 'dual-habitat-2', 'silver', 2, 3],
      ['dual-habitat-3', 'dual-habitat-3', 'gold', 3, 3],
      ['drama-fan', 'popcorn', 'starter', 1, 1],
      ['collector-1', 'bookmark', 'bronze', 1, 3],
      ['collector-2', 'star', 'silver', 2, 3],
      ['collector-3', 'gem', 'gold', 3, 3],
      ['treasure-1', 'binoculars', 'bronze', 1, 3],
      ['treasure-2', 'telescope', 'silver', 2, 3],
      ['treasure-3', 'orbit', 'gold', 3, 3],
      ['streak-3', 'flame', 'bronze', 1, 6],
      ['streak-7', 'calendar-check', 'silver', 2, 6],
      ['streak-30', 'calendar-days', 'gold', 3, 6],
      ['streak-100', 'flame-kindling', 'gold', 4, 6],
      ['streak-200', 'infinity', 'legend', 5, 6],
      ['streak-365', 'calendar-heart', 'legend', 6, 6],
      ['idle-buddy', 'timer', 'bronze', 1, 3],
      ['idle-2', 'hourglass', 'silver', 2, 3],
      ['idle-3', 'history', 'gold', 3, 3],
      ['homepage-guardian', 'shield-house', 'starter', 1, 1],
      ['catalog-master', 'cat', 'legend', 1, 1],
      ['pioneer-legend', 'crown', 'legend', 1, 1],
    ]
    expect(table, '对照表应覆盖全部 33 枚').toHaveLength(33)
    for (const [id, icon, tier, rank, rankMax] of table) {
      const b = byId(badges, id)
      expect(b.icon, `${id} 逐枚字形`).toBe(icon)
      expect(b.tier, `${id} 稀有度`).toBe(tier)
      expect(b.rank, `${id} 应为第 ${rank} 阶`).toBe(rank)
      expect(b.rankMax, `${id} 家族共 ${rankMax} 阶`).toBe(rankMax)
    }
  })

  it('未解锁态也有完整设计字段（图标不靠 earned 才存在）', () => {
    const badges = deriveBadges(emptyProfile(at(11, 9)), at(11, 9))
    expect(badges.every((b) => !b.earned), '空档案应全未解锁').toBe(true)
    for (const b of badges) expect(b.icon, `${b.id} 未解锁也应有字形`).toBeTruthy()
  })

  it('获得逻辑未变：满格档案 32/33，补绝版后 33/33', () => {
    const rich = richProfile()
    expect(deriveBadges(rich, at(11, 9)).filter((b) => b.earned)).toHaveLength(32)
    expect(byId(deriveBadges(rich, at(11, 9)), 'pioneer-legend').earned).toBe(false)
    rich.pioneerLegend = true
    expect(deriveBadges(rich, at(11, 9)).filter((b) => b.earned)).toHaveLength(33)
  })
})

describe('BadgeIcon 渲染契约（D 极简线条）', () => {
  it('已解锁金章：透明底细线环 2.6px + 墨色字形，无渐变无阴影；未解锁：浅灰虚线环 + 淡色字形', () => {
    const earned = renderToString(
      createElement(BadgeIcon, { icon: 'flame', tier: 'gold', rank: 3, rankMax: 6, earned: true }),
    )
    expect(earned, '应渲染 lucide svg').toContain('<svg')
    expect(earned, '金环应引 Token').toContain('var(--badge-line-gold)')
    expect(earned, '金环线宽 2.6px').toContain('2.6px solid var(--badge-line-gold)')
    expect(earned, '字形应为墨色').toContain('var(--badge-line-ink)')
    expect(earned, 'D 风格不得有渐变盘底').not.toContain('linear-gradient')
    expect(earned, 'D 风格不得有阴影辉光').not.toContain('box-shadow')
    expect(earned, 'D 风格不得引 A 版金属 Token').not.toContain('var(--badge-metal-')
    expect(earned, '章体应 aria-hidden（名称由卡片标题提供）').toContain('aria-hidden="true"')
    expect(earned, '字形应为细线 1.6').toContain('stroke-width="1.6"')
    const locked = renderToString(
      createElement(BadgeIcon, { icon: 'flame', tier: 'gold', rank: 3, rankMax: 6, earned: false }),
    )
    expect(locked, '未解锁应为虚线边').toContain('border-dashed')
    expect(locked, '未解锁环应为浅灰 Token').toContain('var(--badge-line-locked-ring)')
    expect(locked, '未解锁字形应为淡色').toContain('var(--badge-line-locked-ink)')
    expect(locked, '未解锁不得引本阶环色').not.toContain('var(--badge-line-gold)')
    expect(locked, '未解锁仍渲染 svg 字形').toContain('<svg')
  })

  it('环线宽按阶梯区分：铜 1.5 / 银 2 / 金 2.6 / 粉 2；传说双环（外环 1px offset 5px）', () => {
    const widths: Array<[BadgeTier, string]> = [
      ['bronze', '1.5px solid var(--badge-line-bronze)'],
      ['silver', '2px solid var(--badge-line-silver)'],
      ['gold', '2.6px solid var(--badge-line-gold)'],
      ['starter', '2px solid var(--badge-line-starter)'],
      ['legend', '2px solid var(--badge-line-legend)'],
    ]
    for (const [tier, border] of widths) {
      const html = renderToString(
        createElement(BadgeIcon, { icon: 'star', tier, rank: 1, rankMax: 1, earned: true }),
      )
      expect(html, `${tier} 环线宽`).toContain(border)
    }
    const legend = renderToString(
      createElement(BadgeIcon, { icon: 'cat', tier: 'legend', rank: 1, rankMax: 1, earned: true }),
    )
    expect(legend, '传说应有 1px 外环').toContain('outline:1px solid var(--badge-line-legend)')
    expect(legend, '传说外环 offset 5px').toContain('outline-offset:5px')
    const gold = renderToString(
      createElement(BadgeIcon, { icon: 'star', tier: 'gold', rank: 1, rankMax: 1, earned: true }),
    )
    expect(gold, '非传说不得有外环').not.toContain('outline:')
  })

  it('阶数圆点：rankMax 个点、已解锁前 rank 个实色、其余空心；单枚也画 1 个点', () => {
    const html = renderToString(
      createElement(BadgeIcon, { icon: 'star', tier: 'silver', rank: 2, rankMax: 3, earned: true }),
    )
    expect(html.match(/rounded-full/g)?.length ?? 0, '盘体 + 3 个圆点').toBe(4)
    expect(html, '已点亮的点应为环色实心').toContain('var(--badge-line-silver)')
    expect(html, '未点亮的点应为空心描边').toContain('var(--badge-line-dot-empty)')
    const single = renderToString(
      createElement(BadgeIcon, { icon: 'footprints', tier: 'starter', rank: 1, rankMax: 1, earned: true }),
    )
    expect(single.match(/rounded-full/g)?.length ?? 0, '单枚也应有 1 个圆点').toBe(2)
    expect(single, '单枚圆点应为粉色实心').toContain('var(--badge-line-starter)')
    const lockedSingle = renderToString(
      createElement(BadgeIcon, { icon: 'crown', tier: 'legend', rank: 1, rankMax: 1, earned: false }),
    )
    expect(lockedSingle.match(/rounded-full/g)?.length ?? 0, '未解锁单枚也应有 1 个圆点').toBe(2)
    expect(lockedSingle, '未解锁圆点应为空心').toContain('var(--badge-line-dot-empty)')
    expect(lockedSingle, '未解锁圆点不得引环色').not.toContain('var(--badge-line-legend)')
  })

  it('手绘 4 枚：猫耳气泡与双栖三阶 path 取设计文档最终版；33 键全渲染 svg', () => {
    const catTalk = renderToString(
      createElement(BadgeIcon, { icon: 'cat-talk', tier: 'starter', rank: 1, rankMax: 1, earned: true }),
    )
    expect(catTalk, '猫语应渲染手绘 svg').toContain('<svg')
    expect(catTalk, '猫语气泡尾巴 path').toContain('M8 16v4l5-4')
    expect(catTalk, '猫语眼点应单独加粗 2.2').toContain('stroke-width="2.2"')
    expect(catTalk, '猫语字形应为细线 1.6').toContain('stroke-width="1.6"')
    const dual1 = renderToString(
      createElement(BadgeIcon, { icon: 'dual-habitat-1', tier: 'bronze', rank: 1, rankMax: 3, earned: true }),
    )
    expect(dual1, '双栖·铜应有播放三角').toContain('M16 9.5v5l4-2.5z')
    expect(dual1, '双栖·铜无徽标圆').not.toContain('<circle')
    const dual2 = renderToString(
      createElement(BadgeIcon, { icon: 'dual-habitat-2', tier: 'silver', rank: 2, rankMax: 3, earned: true }),
    )
    expect(dual2, '双栖·银徽圆 r4.9').toContain('r="4.9"')
    expect(dual2, '双栖·银对勾 path').toContain('M16 5.5l1.7 1.7 2.7-3.1')
    expect(dual2, '双栖·银对勾应加粗 2.2').toContain('stroke-width="2.2"')
    const dual3 = renderToString(
      createElement(BadgeIcon, { icon: 'dual-habitat-3', tier: 'gold', rank: 3, rankMax: 3, earned: true }),
    )
    expect(dual3, '双栖·金应为实心星徽（无徽环）').toContain('fill="currentColor"')
    expect(dual3, '双栖·金星 path（R5.0 居中）').toContain('M12 0.9L13.23 4.2')
    expect(dual3, '双栖·金不得有徽圆').not.toContain('<circle')
    for (const icon of BADGE_ICON_IDS) {
      const html = renderToString(
        createElement(BadgeIcon, { icon, tier: 'bronze', rank: 1, rankMax: 1, earned: true }),
      )
      expect(html, `${icon} 应渲染 svg 字形`).toContain('<svg')
      expect(html, `${icon} 字形应为细线 1.6`).toContain('stroke-width="1.6"')
    }
  })
})
