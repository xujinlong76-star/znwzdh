/**
 * HomeQuickDock 默认 tab（D-W3-Tier1，选项 ii 钉选优先）+ 最近 tab 相对时间 meta。
 *
 * 仓库 vitest 是 node 环境、无 jsdom：组件无法挂载，effect 不跑。
 * 因此规则拆成纯函数单测 + SSR 首帧断言 + 源码接线守卫：
 *  - 纯函数半：resolveDefaultDockTab / recentVisitMeta 直接单测；
 *  - SSR 半：renderToString 首帧仍是「极速置顶」选中（自动切「最近」只发生在
 *    客户端回填后，不污染 SSR/首帧）；空站表仍渲染为空串；
 *  - 守卫半：默认 tab effect 只做一次、手动切 tab 后不再覆盖、最近分支用
 *    recentVisitMeta、数字角标只在极速置顶分支、三 tab 顺序固定。
 * 真浏览器挂载后的行为（回填后 tab 自动切到「最近」、首屏无闪跳、focus 回填
 * 不中途翻 tab）无法在 node 环境测，缺口如实记在这里，等 E2E/人工验收。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import {
  HomeQuickDock,
  dramaVisitCount,
  recentVisitMeta,
  resolveDefaultDockTab,
  visibleRecentVisits,
} from '../src/components/home-quick-dock'
import { formatRelativeTime } from '../src/lib/format-relative-time'
import { mergeRecentVisit } from '../src/lib/offline-recent'
import type { DialSite } from '../src/lib/number-dial'
import type { RecentVisit } from '../src/lib/offline-recent'

const HERE = dirname(fileURLToPath(import.meta.url))
const DOCK_SRC = readFileSync(join(HERE, '..', 'src', 'components', 'home-quick-dock.tsx'), 'utf8')

const NOW = Date.now()
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

function visit(id: string, visitedAt: number): RecentVisit {
  return { id, title: id, href: `https://${id}.example.com/`, icon: null, visitedAt, count: 1 }
}

function site(id: string): DialSite {
  return { id, title: `${id}站`, href: `https://${id}.example.com/`, icon: null }
}

describe('默认 tab 规则（选项 ii 钉选优先）：只有无钉选回访用户才默认「最近」', () => {
  it('无钉选 + 有最近访问 → recent', () => {
    expect(resolveDefaultDockTab(0, 1)).toBe('recent')
    expect(resolveDefaultDockTab(0, 9)).toBe('recent')
  })

  it('钉选过 → speed（首屏不变，显式选择不被覆盖）', () => {
    expect(resolveDefaultDockTab(1, 9)).toBe('speed')
    expect(resolveDefaultDockTab(9, 9)).toBe('speed')
  })

  it('无最近访问 → speed（新用户首屏不受影响）', () => {
    expect(resolveDefaultDockTab(0, 0)).toBe('speed')
    expect(resolveDefaultDockTab(3, 0)).toBe('speed')
  })
})

describe('最近 tab meta：合法时间给相对时间，非法值留空（不渲染“—”或 1970 年）', () => {
  it('合法 visitedAt → 相对时间', () => {
    expect(recentVisitMeta(visit('a', NOW - 30_000))).toBe('刚刚')
    expect(recentVisitMeta(visit('a', NOW - 5 * MIN))).toBe('5分钟前')
    expect(recentVisitMeta(visit('a', NOW - 2 * HOUR))).toBe('2小时前')
    expect(recentVisitMeta(visit('a', NOW - 3 * DAY))).toBe('3天前')
  })

  it('非法 visitedAt → undefined（脏数据不进 meta）', () => {
    for (const bad of [Number.NaN, Infinity, -Infinity, 0, -1000]) {
      expect(recentVisitMeta(visit('a', bad)), `visitedAt=${bad}`).toBeUndefined()
    }
    expect(recentVisitMeta({ ...visit('a', NOW), visitedAt: null as unknown as number })).toBeUndefined()
    expect(recentVisitMeta({ ...visit('a', NOW), visitedAt: undefined as unknown as number })).toBeUndefined()
  })

  it('formatRelativeTime 本身：0 / 负数返回“—”，合法值不受影响', () => {
    expect(formatRelativeTime(0, NOW)).toBe('—')
    expect(formatRelativeTime(-1, NOW)).toBe('—')
    expect(formatRelativeTime(null, NOW)).toBe('—')
    expect(formatRelativeTime(NOW - 3 * DAY, NOW)).toBe('3天前')
  })
})

describe('SSR 半：首帧仍默认「极速置顶」，空站表仍为空串', () => {
  it('有站表 → 首帧触发器＝「极速置顶」，菜单未展开', () => {
    const html = renderToString(
      createElement(HomeQuickDock, {
        // P2-14（main 线）：速拨顺序由父级算好经 speedSites 透传；测试按新契约传参。
        // U-358：allSites/activeWorkspace 已从 HomeQuickDockProps 删除（坞内从未使用）。
        speedSites: [site('site-a'), site('site-b'), site('site-c')],
      }),
    )
    expect(html).toContain('id="quick-access-tray"')
    // 2026-11-25 P0-2 / A′：三页签折叠为单个模式触发器（DropdownMenu）。
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('快捷坞模式：极速置顶，点击切换')
    // 关闭态不渲染菜单内容：模式项不进首帧 DOM
    expect(html).not.toContain('role="menuitemradio"')
    for (const s of ['site-a', 'site-b', 'site-c']) expect(html).toContain(`${s}站`)
  })

  it('空站表 → 渲染为空串（整坞不存在）', () => {
    const html = renderToString(
      createElement(HomeQuickDock, { speedSites: [] }),
    )
    expect(html).toBe('')
  })
})

describe('接线守卫：默认 tab 只做一次、手动选择不被覆盖、角标不越 tab', () => {
  it('默认 tab 用规则函数算，且只在首次回填后决定一次', () => {
    expect(DOCK_SRC).toContain('useState<DockTab>(\'speed\')')
    expect(DOCK_SRC).toContain('resolveDefaultDockTab(speedDialPinnedIds.length, recentVisits.length)')
    expect(DOCK_SRC).toContain('if (!mounted || !recentLoaded || defaultTabAppliedRef.current) return')
    expect(DOCK_SRC).toContain('defaultTabAppliedRef.current = true')
    expect(DOCK_SRC).toContain('[mounted, recentLoaded, recentVisits, speedDialPinnedIds]')
    expect(DOCK_SRC).toContain('setRecentLoaded(true)')
  })

  it('手动切模式记下来：单选组走 chooseTab，不再直接 setActiveTab', () => {
    // A′：三个页签折叠为一个 RadioGroup（role=menuitemradio），切换统一走 chooseTab。
    expect(DOCK_SRC).toContain('onValueChange={(v) => chooseTab(v as DockTab)}')
    expect(DOCK_SRC).toContain('userChoseTabRef.current = true')
    expect(DOCK_SRC).toContain('if (userChoseTabRef.current) return')
    // setActiveTab( 只剩两处：chooseTab 内 + 默认 tab effect 内，不再有直接写死 tab 的调用
    expect(DOCK_SRC.match(/setActiveTab\(/g)?.length).toBe(2)
    expect(DOCK_SRC).not.toContain("setActiveTab('speed')")
    // 旧的三按钮写法不得回潮
    expect(DOCK_SRC).not.toContain('role="tablist"')
  })

  it('最近分支 meta 走 recentVisitMeta；数字角标只在极速置顶分支', () => {
    expect(DOCK_SRC).toContain('meta: recentVisitMeta(v)')
    expect(DOCK_SRC).toContain('digit: dialDigitById?.get(s.id)')
    expect(DOCK_SRC.match(/digit: undefined as number \| string \| undefined/g)?.length).toBe(2)
  })

  it('三模式顺序固定：极速置顶 / 常用 / 最近', () => {
    const speedAt = DOCK_SRC.indexOf('value="speed"')
    const frequentAt = DOCK_SRC.indexOf('value="frequent"')
    const recentAt = DOCK_SRC.indexOf('value="recent"')
    expect(speedAt).toBeGreaterThan(0)
    expect(speedAt).toBeLessThan(frequentAt)
    expect(frequentAt).toBeLessThan(recentAt)
  })
})

/**
 * 回访钩子 v1：短剧角标计数与过滤（纯函数半）。
 * 组件无法在 node 环境挂载，toggle 的渲染与点击走源码守卫 + E2E；
 * 计数与过滤的语义（只认 id、顺序不变、关后恢复）在此单测。
 */
const DRAMA_IDS = new Set(['nav-557388e01d50', 'nav-536bfabaa406'])

function mixedVisits(): RecentVisit[] {
  return [
    visit('nav-557388e01d50', NOW - 5 * MIN),
    visit('nav-c6c24bd6dc9e', NOW - 10 * MIN),
    visit('nav-536bfabaa406', NOW - 20 * MIN),
  ]
}

describe('回访钩子 v1：短剧计数与过滤', () => {
  it('dramaVisitCount：只数当前最近列表里的短剧条目（不是全库 18 站）', () => {
    expect(dramaVisitCount(mixedVisits(), DRAMA_IDS)).toBe(2)
    expect(dramaVisitCount([visit('nav-c6c24bd6dc9e', NOW)], DRAMA_IDS)).toBe(0)
    expect(dramaVisitCount(mixedVisits(), undefined)).toBe(0)
    expect(dramaVisitCount([], DRAMA_IDS)).toBe(0)
  })

  it('visibleRecentVisits：过滤开启只留短剧、顺序仍按 visitedAt 倒序；关闭恢复原顺序', () => {
    const all = mixedVisits()
    expect(visibleRecentVisits(all, DRAMA_IDS, true).map((v) => v.id)).toEqual([
      'nav-557388e01d50',
      'nav-536bfabaa406',
    ])
    expect(visibleRecentVisits(all, DRAMA_IDS, false)).toEqual(all)
    expect(visibleRecentVisits(all, undefined, true)).toEqual([])
  })

  it('in-site:* 记录不进短剧计数与过滤', () => {
    const visits = [
      { id: 'in-site:exam:guokao:准考证打印', title: '国考 · 准考证打印', href: '/exam', icon: null, visitedAt: NOW - MIN, count: 1 },
      visit('nav-557388e01d50', NOW - 2 * MIN),
    ]
    expect(dramaVisitCount(visits, DRAMA_IDS)).toBe(1)
    expect(visibleRecentVisits(visits, DRAMA_IDS, true).map((v) => v.id)).toEqual(['nav-557388e01d50'])
  })
})

describe('回访钩子 v1：/exam 快照去重（复用 mergeRecentVisit，零新代码）', () => {
  const examId = 'in-site:exam:guokao:准考证打印'
  const examVisit = (visitedAt: number): RecentVisit => ({
    id: examId,
    title: '国考 · 准考证打印',
    href: '/exam',
    icon: null,
    visitedAt,
    count: 1,
  })

  it('重复点同一节点：仍为 1 条、count 累加、visitedAt 取第二次时间、位置在最前', () => {
    const first = mergeRecentVisit([], examVisit(NOW - 10 * MIN))
    expect(first).toHaveLength(1)
    expect(first[0]?.count).toBe(1)
    const second = mergeRecentVisit(first, examVisit(NOW))
    expect(second).toHaveLength(1)
    expect(second[0]?.count).toBe(2)
    expect(second[0]?.visitedAt).toBe(NOW)
  })

  it('点不同 label 产生不同 id 的两条；旧数据无 count 按 1 起计', () => {
    const list = mergeRecentVisit([], { ...examVisit(NOW - 10 * MIN), count: undefined })
    const next = mergeRecentVisit(list, {
      id: 'in-site:exam:cet:笔试准考证打印',
      title: '四六级 · 笔试准考证打印',
      href: '/exam',
      icon: null,
      visitedAt: NOW,
      count: 1,
    })
    expect(next).toHaveLength(2)
    expect(next[0]?.id).toBe('in-site:exam:cet:笔试准考证打印')
    expect(next[1]?.count).toBe(1)
  })
})

describe('回访钩子 v1 接线守卫：角标、过滤 toggle、快照触发点', () => {
  it('坞收 dramaSiteIds prop 并透传给全部弹窗；toggle 只在「最近」且有短剧时渲染', () => {
    expect(DOCK_SRC).toContain('dramaSiteIds?: ReadonlySet<string>')
    expect(DOCK_SRC).toContain('dramaSiteIds={dramaSiteIds}')
    expect(DOCK_SRC).toContain("activeTab === 'recent' && dramaCount > 0")
    expect(DOCK_SRC).toContain('aria-pressed={dramaOnly}')
    expect(DOCK_SRC).toContain('短剧 ({dramaCount})')
  })

  it('角标 pill 只认 isDrama，文案只用「短剧」', () => {
    expect(DOCK_SRC).toContain('isDrama: isDramaVisit(v, dramaSiteIds)')
    expect(DOCK_SRC).toMatch(/>\s*短剧\s*\n\s*<\/span>/)
    // pill 加 shrink-0，防横向滚动区挤压换行
    expect(DOCK_SRC).toContain('shrink-0 rounded border bg-rose-500/10 px-1 text-[10px]')
  })

  it('过滤 state 独立于 setActiveTab：切 tab 重置过滤，不新增 setActiveTab 调用', () => {
    expect(DOCK_SRC).toContain('const [dramaOnly, setDramaOnly] = useState(false)')
    expect(DOCK_SRC).toContain('setDramaOnly(false)')
    expect(DOCK_SRC.match(/setActiveTab\(/g)?.length).toBe(2)
  })

  it('SSR 首帧仍是「极速置顶」，不渲染短剧角标与 toggle（最近访问未回填）', () => {
    const html = renderToString(
      createElement(HomeQuickDock, {
        speedSites: [site('site-a')],
        dramaSiteIds: DRAMA_IDS,
      }),
    )
    expect(html).toContain('快捷坞模式：极速置顶，点击切换')
    expect(html).not.toContain('短剧')
  })
})

describe('回访钩子 v1 接线守卫：tracker 与父级透传', () => {
  const TRACKER_SRC = readFileSync(
    join(HERE, '..', 'src', 'app', 'exam', 'my-exam-tracker.tsx'),
    'utf8',
  )
  const NAV_SRC = readFileSync(
    join(HERE, '..', 'src', 'components', 'navigation-content.tsx'),
    'utf8',
  )

  it('tracker 两处官方链接都记快照：id 与 href 定死，不用 node.url / portalUrl', () => {
    expect(TRACKER_SRC).toContain("import { recordOfflineVisit } from '@/lib/offline-recent'")
    expect(TRACKER_SRC.match(/in-site:exam:\$\{exam\.id\}:\$\{node\.label\}/g)?.length).toBe(2)
    expect(TRACKER_SRC).toContain("href: '/exam'")
    expect(TRACKER_SRC).toContain('`${exam.shortName} · ${node.label}`')
  })

  it('父级一次算好短剧判定集并透传给坞', () => {
    expect(NAV_SRC).toContain("import { buildDramaSiteIdSet } from '@/lib/drama-sites'")
    expect(NAV_SRC).toContain('buildDramaSiteIdSet(navigationData.navigationItems)')
    expect(NAV_SRC).toContain('dramaSiteIds={dramaSiteIds}')
  })
})
