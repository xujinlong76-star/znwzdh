/**
 * TodayAndTasksView 单测（C 线：任务视图）。
 *
 * 写法按仓库既有先例（search-hotwords.test.ts）：node 环境、无 jsdom，
 * 用 react-dom/server 的 renderToStaticMarkup 真渲染后断言 HTML 字符串。
 * 测试文件落点 apps/web-overlay/test/，执行面为 mirror:web 生成的
 * apps/web/test/ 镜像（vitest include 只收 *.test.ts，故本文件为 .ts，
 * 用 createElement 而不用 JSX）。
 *
 * 覆盖：P0-1 新手第 6 天（缺失兜底 + 数字常显）、每日/每周已完成沉底、
 * 联动徽标（单主标签 +N / 已完成隐藏）、倍率口径（固定 +10、无 +12）、
 * 热力图月份锚点与移动端默认折叠、60/40 双栏与 data-testid、
 * task-actions.ts CTA 动词分化（w1/w5 不再撞链）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TodayAndTasksView } from '../src/components/growth/TodayAndTasksView'
import {
  EVENT_METRIC_ACTIONS,
  TASK_ACTIONS,
} from '../src/components/growth/task-actions'
import type {
  HeatmapCell,
  OnboardingDayNode,
  TaskItem,
} from '../src/lib/growth.types'

afterEach(() => {
  vi.restoreAllMocks()
})

function onboardingNode(day: number, completed: boolean): OnboardingDayNode {
  return {
    day,
    title: `第 ${day} 天成长目标`,
    completed,
    href: '/',
    ctaLabel: '去看看 →',
  }
}

/** 全部 7 天都在，第 6 天已完成——模拟打开成长页后 rookiePanelSeen=true 的状态。 */
function fullOnboardingNodes(): OnboardingDayNode[] {
  return [1, 2, 3, 4, 5, 6, 7].map((day) => onboardingNode(day, day <= 6))
}

function dailyTasks(): TaskItem[] {
  return [
    {
      id: 'sh-brief',
      title: '晨读简报',
      current: 1,
      target: 1,
      baseXp: 10,
      completed: true,
      href: '/brief?from=growth_task',
      ctaLabel: '去读简报 →',
      tracks: ['新手第1天', '本周任务'],
    },
    {
      id: 'core-ai-find',
      title: 'AI 寻站',
      current: 0,
      target: 1,
      baseXp: 10,
      completed: false,
      href: '/?from=growth_task&focus=search&hint=ai&scene=make-ppt',
      ctaLabel: '去用 AI 找站 →',
      tracks: ['新手第2天'],
    },
    {
      id: 'st-fav',
      title: '留个记号',
      current: 0,
      target: 1,
      baseXp: 10,
      completed: false,
      href: '/?from=growth_task&highlight=favorite_site',
      ctaLabel: '去收藏 1 个站 →',
      tracks: ['新手第1天', '新手第5天', '本周任务'],
    },
  ]
}

function weeklyTasks(): TaskItem[] {
  return [
    {
      id: 'w5',
      title: '满格一天',
      current: 120,
      target: 120,
      baseXp: 40,
      completed: true,
      href: '#daily-tasks',
      ctaLabel: '去做今日任务 →',
      tracks: ['新手第7天'],
    },
    {
      id: 'w1',
      title: '五日同行',
      current: 2,
      target: 5,
      baseXp: 40,
      completed: false,
      href: '/?from=growth_task&highlight=explore_sites',
      ctaLabel: '去逛新站点 →',
      tracks: ['新手第7天'],
    },
  ]
}

function heatmapCells(): HeatmapCell[] {
  return Array.from({ length: 28 }, (_, idx) => {
    const day = idx + 1
    return {
      isoDate: `2026-11-${String(day).padStart(2, '0')}`,
      dayOfMonth: day,
      ...(day === 1 ? { monthLabel: '11/1' } : {}),
      level: (day % 4) as HeatmapCell['level'],
    }
  })
}

/** 真实 16 周格子（2026-08-10–2026-11-29，共 112 格；每月 1 日带 monthLabel）。 */
function heatmapCells16(): HeatmapCell[] {
  return Array.from({ length: 112 }, (_, idx) => {
    const dt = new Date(2026, 7, 10 + idx)
    const month = dt.getMonth() + 1
    const day = dt.getDate()
    const mm = String(month).padStart(2, '0')
    const dd = String(day).padStart(2, '0')
    return {
      isoDate: `2026-${mm}-${dd}`,
      dayOfMonth: day,
      ...(day === 1 ? { monthLabel: `${month}/1` } : {}),
      level: (day % 4) as HeatmapCell['level'],
    }
  })
}

function render(props: Partial<Parameters<typeof TodayAndTasksView>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(TodayAndTasksView, {
      currentOnboardingDay: 6,
      onboardingNodes: fullOnboardingNodes(),
      dailyTasks: dailyTasks(),
      dailyBonusXp: 20,
      multiplier: 1.2,
      weeklyTasks: weeklyTasks(),
      heatmapMonthRange: '2026年11月',
      heatmapCells: heatmapCells(),
      ...props,
    }),
  )
}

describe('P0-1 新手一周第 6 天', () => {
  it('缺 day:6 的输入下仍渲染 7 格 + console.warn 上报 + 兜底节点', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const html = render({
      onboardingNodes: [1, 2, 3, 4, 5, 7].map((day) => onboardingNode(day, false)),
    })
    for (let day = 1; day <= 7; day++) {
      expect(html).toContain(`data-testid="onboarding-day-${day}"`)
    }
    expect(warn).toHaveBeenCalledWith('[Growth] Missing onboarding config for day 6')
    // 当前日为第 6 天时，兜底节点标题成为今日破冰
    expect(html).toContain('第 6 天成长目标')
  })

  it('已完成的第 6 天仍显示数字 6（✓ 只作后缀，不顶替数字）', () => {
    const html = render()
    expect(html).toMatch(/data-testid="onboarding-day-6"[^>]*>6 ✓</)
    // 7 个数字全部在场：1–7 无一被 ✓ 顶掉
    for (let day = 1; day <= 7; day++) {
      expect(html).toContain(`data-testid="onboarding-day-${day}"`)
    }
    expect(html).toContain('6 / 7 已完成')
  })
})

describe('任务排序与完成态', () => {
  it('每日任务已完成沉底（已完成标题排在未完成之后）', () => {
    const html = render()
    expect(html.indexOf('AI 寻站')).toBeLessThan(html.indexOf('晨读简报'))
    expect(html.indexOf('留个记号')).toBeLessThan(html.indexOf('晨读简报'))
    expect(html).toContain('已完成 ✓')
    expect(html).toContain('全清宝箱 1/3 · 额外 +20 XP')
  })

  it('每周任务已完成沉底且呈绿底弱化「已达成」', () => {
    const html = render()
    expect(html.indexOf('五日同行')).toBeLessThan(html.indexOf('满格一天'))
    expect(html).toContain('已达成')
  })

  it('未完成的满格一天渲染 #daily-tasks 锚点 CTA（已完成态无链接，只显「已达成」）', () => {
    const html = render({
      weeklyTasks: [
        {
          id: 'w5',
          title: '满格一天',
          current: 86,
          target: 120,
          baseXp: 40,
          completed: false,
          href: '#daily-tasks',
          ctaLabel: '去做今日任务 →',
        },
      ],
    })
    expect(html).toContain('href="#daily-tasks"')
    expect(html).toContain('去做今日任务 →')
  })
})

describe('联动徽标', () => {
  it('多轨任务只显 1 个主标签 +N 后缀，tooltip 列出全部轨道', () => {
    const html = render()
    expect(html).toContain('同步 · 新手第1天 +2')
    expect(html).toContain('同步 · 新手第2天')
    expect(html).toContain('完成此动作将同步推进：新手第1天、新手第5天、本周任务')
  })

  it('已完成任务隐藏徽标（带 tracks 也不渲染）', () => {
    const html = render()
    // 已完成的「晨读简报」带 tracks，但其徽标「同步 · 新手第1天」只应出现一次
    // （来自未完成的「留个记号」）；若已完成也渲染，会出现两次
    expect(html.match(/同步 · 新手第1天/g)?.length).toBe(1)
  })

  it('每周行同样渲染联动徽标（与每日行同规则：单主标签、已完成隐藏）', () => {
    const html = render()
    // 未完成的 w1「五日同行」带 tracks ['新手第7天']；已完成的 w5 同样带该轨，
    // 但隐藏徽标，故「同步 · 新手第7天」在全页只出现一次（只在每周卡内）。
    expect(html).toContain('同步 · 新手第7天')
    expect(html.match(/同步 · 新手第7天/g)?.length).toBe(1)
    // 每周行徽标与每日行同款式、同 tooltip 公式
    expect(html).toContain('完成此动作将同步推进：新手第7天')
    // 每行最多 1 个主标签：每周卡内徽标总数 = 未完成且有轨的每周任务数（仅 w1）
    const weeklySection = html.slice(html.indexOf('data-testid="weekly-tasks-card"'))
    expect(weeklySection.match(/同步 · /g)?.length).toBe(1)
  })
})

describe('倍率口径（裁决 1）', () => {
  it('倍率 1.2 下任务行仍展示固定 +10 XP，绝无 +12 XP', () => {
    const html = render()
    expect(html).toContain('+10 XP')
    expect(html).not.toContain('+12 XP')
    expect(html).toContain('任务奖励固定，不吃倍率；倍率只放大使用类经验与专注浏览')
  })

  it('每周任务奖励同样固定（+40 XP，无 ×1.2 放大）', () => {
    const html = render()
    expect(html).toContain('奖励 +40 XP')
    expect(html).not.toContain('+48 XP')
  })
})

describe('热力图与布局', () => {
  it('带月份锚点、每月 1 日格显示 monthLabel', () => {
    const html = render()
    expect(html).toContain('2026年11月')
    expect(html).toContain('>11/1<')
  })

  it('移动端默认折叠（hidden lg:block），带展开按钮', () => {
    const html = render()
    expect(html).toContain('hidden lg:block')
    expect(html).toContain('展开 ▾')
  })

  it('16 周展开：默认 4 周 28 格 + 切换按钮，传入 16 周数据后默认仍不自动展开', () => {
    const html = render({ heatmapCells16: heatmapCells16(), heatmapMonthRange16: '2026年8–11月' })
    expect(html).toContain('近 4 周活跃日历')
    expect(html).toContain('2026年11月')
    expect(html).not.toContain('近 16 周活跃日历')
    expect(html).not.toContain('2026年8–11月')
    // 切换按钮在场（data-testid 定位；文案刻意避开「展开/收起」，见组件注释）
    expect(html).toContain('data-testid="heatmap-weeks-toggle"')
    expect(html).toContain('近 16 周 ▾')
    // 默认只渲染 4 周格子：11/1 在场（4 周窗口内），9/1 只在 16 周窗口内、不得出现
    expect(html).toContain('>11/1<')
    expect(html).not.toContain('>9/1<')
    expect(html).not.toContain('>10/1<')
  })

  it('16 周展开：未传入 heatmapCells16 时不渲染切换按钮', () => {
    const html = render()
    expect(html).not.toContain('data-testid="heatmap-weeks-toggle"')
    expect(html).not.toContain('近 16 周 ▾')
  })

  it('data-testid 齐全、60/40 双栏、每日任务卡带 w5 锚点 id', () => {
    const html = render()
    for (const id of [
      'onboarding-week-card',
      'daily-tasks-card',
      'weekly-tasks-card',
      'activity-heatmap-card',
    ]) {
      expect(html).toContain(`data-testid="${id}"`)
    }
    expect(html).toContain('lg:grid-cols-12')
    expect(html).toContain('lg:col-span-7')
    expect(html).toContain('lg:col-span-5')
    expect(html).toContain('id="daily-tasks"')
  })
})

describe('task-actions.ts CTA 动词分化', () => {
  it('w1 与 w5 不再撞链：文案与 href 均不同', () => {
    expect(TASK_ACTIONS.w1?.cta).toBe('去逛新站点 →')
    expect(TASK_ACTIONS.w5?.cta).toBe('去做今日任务 →')
    expect(TASK_ACTIONS.w5?.href).toBe('#daily-tasks')
    expect(TASK_ACTIONS.w1?.href).not.toBe(TASK_ACTIONS.w5?.href)
    expect(TASK_ACTIONS.w1?.cta).not.toBe(TASK_ACTIONS.w5?.cta)
    // w4 保留原「去逛逛 →」，与新 w1 不再同文案
    expect(TASK_ACTIONS.w4?.cta).toBe('去逛逛 →')
  })

  it('搜索/AI 类统一「去用 AI 找站 →」', () => {
    for (const id of ['core-ai-find', 'd2', 's5']) {
      expect(TASK_ACTIONS[id]?.cta).toBe('去用 AI 找站 →')
    }
    expect(EVENT_METRIC_ACTIONS.ai_find_days?.cta).toBe('去用 AI 找站 →')
  })

  it('收藏类统一「去收藏 1 个站 →」', () => {
    for (const id of ['st-fav', 's2', 'd5', 'r3']) {
      expect(TASK_ACTIONS[id]?.cta).toBe('去收藏 1 个站 →')
    }
    expect(EVENT_METRIC_ACTIONS.fav_adds?.cta).toBe('去收藏 1 个站 →')
  })
})
