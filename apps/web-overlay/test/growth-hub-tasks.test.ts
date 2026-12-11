/**
 * /me 成长系统体验重构（evo/me-growth-1120）断言：
 *  - 追剧分支设门：无短剧历史的档案，核心槽主选与备选均为 AI 任务且互不相同；
 *    有短剧历史的档案，短剧任务可作为主选或备选出现。
 *  - 一键直达映射完整性：每个任务 id 要么有映射，要么在明确的无按钮清单
 *    （s1/d6/d7）内；每个 href 均为已核实的站内真实路由（唯一例外：w5
 *   「满格一天」按 2026-11-30 CTA 动词分化改为页内锚点 #daily-tasks，
 *    锚点目标由 TodayAndTasksView 的 id="daily-tasks" 承接，见下）。
 *  - 展示层守卫：挂机大段文案已弱化为注脚、宝箱概率已折叠进 Popover、
 *    新手一周为横向步骤条、GrowthHubTab 别名导出存在。
 * 时间全部用注入的 now 控制，不依赖真实时钟。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  assignDailySlots,
  dailyTaskStatus,
  emptyProfile,
  growthDayKey,
  type GrowthDay,
  type GrowthProfile,
} from '../src/lib/growth'
import {
  EVENT_METRIC_ACTIONS,
  TASK_ACTIONS,
  eventMetricAction,
  taskAction,
} from '../src/components/growth/task-actions'

const HERE = dirname(fileURLToPath(import.meta.url))
const OVERLAY = resolve(HERE, '..', '..', 'web-overlay')

function overlayFile(rel: string): string {
  const p = resolve(OVERLAY, rel)
  if (!existsSync(p)) throw new Error('overlay 缺少文件 ' + rel)
  return readFileSync(p, 'utf8')
}

/** 本地时间构造：2026 年 11 月 20 日正午（避开 04:00 切日平移） */
function at(month: number, day: number, hour = 12): Date {
  return new Date(2026, month - 1, day, hour)
}

function key(month: number, day: number): string {
  return growthDayKey(at(month, day))
}

/** 造一个指定 counts 的日子（直接写状态，绕过逐日调用） */
function dayWithCounts(counts: GrowthDay['counts']): GrowthDay {
  return {
    xp: 40,
    seasonXp: 0,
    visitGranted: true,
    usageXp: 40,
    counts,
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
}

const AI_IDS = new Set(['core-ai-find', 'core-search'])
const DRAMA_IDS = new Set(['core-drama-progress', 'core-drama-new'])
/** 已核实的站内真实路由基准路径（允许带语义引导 query 参数，如 ?from=growth_task&...） */
const REAL_PATHNAMES = new Set(['/', '/brief', '/hot', '/search', '/me/watchlist', '/category/duanju', '/submit'])
function pathnameOf(href: string): string {
  const q = href.indexOf('?')
  return q === -1 ? href : href.slice(0, q)
}
/** 完成动作就在当前面板内、无需跳转的任务 */
const NO_BUTTON_IDS = new Set(['s1', 'd6', 'd7'])

describe('追剧分支设门（assignDailySlots）', () => {
  it('无短剧历史：核心槽主选与备选均为 AI 任务且互不相同', () => {
    const p = emptyProfile(at(11, 20))
    const slots = assignDailySlots(p, key(11, 20))
    expect(AI_IDS.has(slots.coreA)).toBe(true)
    expect(AI_IDS.has(slots.coreB)).toBe(true)
    expect(slots.coreB).not.toBe(slots.coreA)
    expect(DRAMA_IDS.has(slots.coreA)).toBe(false)
    expect(DRAMA_IDS.has(slots.coreB)).toBe(false)
  })

  it('无短剧历史：dailyTaskStatus 的核心槽 id 也是 AI 任务', () => {
    const p = emptyProfile(at(11, 20))
    const { slots } = dailyTaskStatus(p, at(11, 20))
    const core = slots.find((s) => s.slot === 'core')
    expect(core).toBeDefined()
    expect(AI_IDS.has(core!.id)).toBe(true)
  })

  it('有短剧历史（dramaDates）：备选可为短剧任务', () => {
    const p = emptyProfile(at(11, 20))
    p.dramaDates = [key(11, 18)]
    const slots = assignDailySlots(p, key(11, 20))
    // AI 仍为主轨（近 7 日无行为时 aiOps == dramaOps == 0 → aiMain），备选为短剧
    expect(AI_IDS.has(slots.coreA)).toBe(true)
    expect(DRAMA_IDS.has(slots.coreB)).toBe(true)
  })

  it('近 7 日短剧行为多于 AI：短剧可作主选', () => {
    const p: GrowthProfile = emptyProfile(at(11, 20))
    p.days[key(11, 19)] = dayWithCounts({ drama_visit: 2 })
    p.dramaDates = [key(11, 19)]
    const slots = assignDailySlots(p, key(11, 20))
    expect(DRAMA_IDS.has(slots.coreA)).toBe(true)
    expect(AI_IDS.has(slots.coreB)).toBe(true)
  })

  it('同一天多次计算结果一致（确定性不受设门影响）', () => {
    const p = emptyProfile(at(11, 20))
    expect(assignDailySlots(p, key(11, 20))).toEqual(assignDailySlots(p, key(11, 20)))
  })
})

describe('一键直达映射完整性（task-actions）', () => {
  const ALL_TASK_IDS = [
    // 每日三件事
    'sh-brief', 'sh-sites', 'sh-hot',
    'core-ai-find', 'core-search', 'core-drama-progress', 'core-drama-new',
    'st-fav', 'st-cat', 'st-custom',
    // 本周任务
    'w1', 'w2', 'w3', 'w4', 'w5',
    // 赛季任务
    's1', 's2', 's3', 's4', 's5', 's6', 's7', 's8',
    // 新手一周
    'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7',
    // 回归包
    'r1', 'r2', 'r3',
  ]

  it('每个任务 id 要么有映射，要么在明确的无按钮清单内', () => {
    for (const id of ALL_TASK_IDS) {
      const hasAction = taskAction(id) !== undefined
      const noButton = NO_BUTTON_IDS.has(id) || id === 'd3'
      expect(hasAction || noButton).toBe(true)
    }
  })

  it('d3（设为首页）无 href：它是面板内动作（切到图鉴 Tab），不走路由', () => {
    expect(taskAction('d3')).toBeUndefined()
  })

  it('每个映射的 href 均为已核实的站内真实路由（且携带 from=growth_task 语义上下文）', () => {
    for (const [id, a] of Object.entries(TASK_ACTIONS)) {
      // 例外（2026-11-30 C 线 CTA 动词分化，按派单裁决）：w5「满格一天」不再
      // 撞链去首页，改为页内锚点 #daily-tasks（聚焦未完成今日任务）。锚点
      // 不是路由、不进 REAL_PATHNAMES，也不带 from=growth_task（本页内跳转
      // 无需跨页语义上下文）；但锚点目标必须真实存在——TodayAndTasksView
      // 的每日任务卡带 id="daily-tasks"，此处断言锁住该配对，锚点悬空即失败。
      if (id === 'w5') {
        expect(a.href).toBe('#daily-tasks')
        expect(overlayFile('src/components/growth/TodayAndTasksView.tsx')).toContain(
          'id="daily-tasks"',
        )
      } else {
        expect(REAL_PATHNAMES.has(pathnameOf(a.href))).toBe(true)
        expect(a.href).toContain('from=growth_task')
      }
      expect(a.cta.length).toBeGreaterThan(0)
    }
    for (const [_metric, a] of Object.entries(EVENT_METRIC_ACTIONS)) {
      expect(REAL_PATHNAMES.has(pathnameOf(a.href))).toBe(true)
      expect(a.href).toContain('from=growth_task')
      expect(a.cta.length).toBeGreaterThan(0)
    }
  })

  it('季中事件 6 个指标全部有映射', () => {
    for (const m of ['fav_adds', 'distinct_categories', 'brief_days', 'watchlist_progress', 'drama_days', 'ai_find_days']) {
      expect(eventMetricAction(m)).toBeDefined()
    }
  })
})

describe('展示层守卫（去抽卡感 + 2026-11-21 UX 全面重构）', () => {
  // 2026-11-30 组装线：旧档案大卡（含 MetricHelpTip「专注浏览换算规则」）已由
  // GrowthHeroBar 取代；专注规则改由两处承接——Hero 专注卡按真实倍率计满额奖励
  // （focusRewardXp，公式与 awardIdleMinute 的每分钟 floor(1×倍率) 一致），
  // 完整换算文字收进图鉴 Tab「成长规则」折叠区。断言按新行为改写。
  it('主界面无「挂机陪伴：前台浏览每分钟 +1 经验」大段文案，专注规则收进图鉴 Tab 成长规则、Hero 专注卡按真实倍率计奖励', () => {
    const s = overlayFile('src/components/user-center/growth-panel.tsx')
    expect(s).not.toContain('挂机陪伴：前台浏览每分钟 +1 经验')
    expect(s).toContain('挂机陪伴（无上限）：前 {IDLE_DAILY_CAP_MINUTES} 分钟每分钟')
    expect(s).toContain('focusRewardXp')
    expect(s).toContain('focusMinutes')
  })

  // 深扫轮二（2026-12-10）：growth-tasks.tsx 已被 TodayAndTasksView +
  // growth-panel 宝箱区取代且零引用，以下三条断言改指现行实现，死组件已删除。
  it('宝箱入口在成长面板：全清后可开、已领禁用、结果消息原地展示', () => {
    const s = overlayFile('src/components/user-center/growth-panel.tsx')
    expect(s).toContain("data-chest-ready={daily.chestAvailable ? 'true' : 'false'}")
    expect(s).toContain('打开宝箱')
    expect(s).toContain('今日已领')
    expect(s).toContain('chestMsg')
    // 保底规则的事实源在 growth.ts（连空 3 次第 4 个必出卡），UI 不另抄一份
    const lib = overlayFile('src/lib/growth.ts')
    expect(lib).toContain('连空 3 次第 4 个必出卡')
  })

  it('新手一周为横向 7 天步骤条，现行实现由 TodayAndTasksView 渲染、面板供真实 rookie 状态', () => {
    const s = overlayFile('src/components/growth/TodayAndTasksView.tsx')
    expect(s).toContain('data-testid="onboarding-week-card"')
    expect(s).toContain('新手一周 · 第 {currentOnboardingDay} 天')
    expect(s).toContain('grid grid-cols-7 gap-1.5')
    const panel = overlayFile('src/components/user-center/growth-panel.tsx')
    expect(panel).toContain('rookieStatus(profile)')
    expect(panel).toContain('currentOnboardingDay={rookie.chainDay}')
  })

  // 2026-11-30 组装线：旧档案大卡（data-growth-profile-card）与分段控制器
  // （data-growth-segmented-control）已按派单移除——顶部改为 GrowthHeroBar，
  // 二级 Tab 改为下划线式；里程碑预告大卡亦已删除。断言按新行为改写。
  it('成长面板导出 GrowthHubTab 别名，Hero 挂载在前、二级 Tab 为下划线式且在其后，里程碑预告卡已删', () => {
    const s = overlayFile('src/components/user-center/growth-panel.tsx')
    expect(s).toContain('export const GrowthHubTab = GrowthPanel')
    expect(s).toContain('export function GrowthPanel')
    expect(s).toContain('<GrowthHeroBar')
    // 「今日与任务」Tab id 为 tasks（曾误用 today 作默认态而 Tab 列表是
    // tasks，点回后内容空白；round9 统一为 tasks，断言随新行为改写）
    expect(s).toContain("compact={activeTab !== 'tasks'}")
    expect(s).toContain('border-b-2')
    expect(s).not.toContain('data-growth-profile-card="true"')
    expect(s).not.toContain('data-growth-segmented-control="true"')
    expect(s).not.toContain('data-next-milestone-card')
    // 二级 Tab 必须在 Hero 挂载之后
    const heroIdx = s.indexOf('<GrowthHeroBar')
    const tablistIdx = s.indexOf('role="tablist"')
    expect(heroIdx).toBeGreaterThan(-1)
    expect(tablistIdx).toBeGreaterThan(heroIdx)
  })

  it('每日任务未完成在前排序、未完成行有直达 CTA、已完成行显示完成徽标，本周任务区同在', () => {
    const s = overlayFile('src/components/growth/TodayAndTasksView.tsx')
    expect(s).toContain('sortedDailyTasks')
    expect(s).toContain('Number(a.completed) - Number(b.completed)')
    expect(s).toContain('safeHref(task.href)')
    expect(s).toContain('已完成 ✓')
    expect(s).toContain('本周任务')
  })
})
