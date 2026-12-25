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
  recentVisitMeta,
  resolveDefaultDockTab,
} from '../src/components/home-quick-dock'
import { formatRelativeTime } from '../src/lib/format-relative-time'
import type { DialSite } from '../src/lib/number-dial'
import type { RecentVisit } from '../src/lib/offline-recent'

const HERE = dirname(fileURLToPath(import.meta.url))
const DOCK_SRC = readFileSync(join(HERE, '..', 'src', 'components', 'home-quick-dock.tsx'), 'utf8')
const NAV_SRC = readFileSync(join(HERE, '..', 'src', 'components', 'navigation-content.tsx'), 'utf8')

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

  it('关闭态空站表 → 整坞不存在；受控弹窗打开时保留宿主', () => {
    const html = renderToString(
      createElement(HomeQuickDock, { speedSites: [] }),
    )
    expect(html).toBe('')
    expect(DOCK_SRC).toContain('if (!allDialogOpen && speedSites.length === 0 && frequentVisits.length === 0 && recentVisits.length === 0)')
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

  it('模块隐藏时移动入口一起隐藏，并清掉可能残留的弹窗开关', () => {
    expect(NAV_SRC).toContain("const speedDialHidden = isModuleHidden('mod:speed-dial')")
    expect(NAV_SRC).toContain('if (speedDialHidden) setQuickDockOpen(false)')
    expect(NAV_SRC).toContain('onOpenQuickDock={speedDialHidden ? undefined : () => setQuickDockOpen(true)}')
    expect(NAV_SRC).toContain('{!speedDialHidden && (')
  })

  it('三模式顺序固定：极速置顶 / 常用 / 最近', () => {
    const speedAt = DOCK_SRC.indexOf('value="speed"')
    const frequentAt = DOCK_SRC.indexOf('value="frequent"')
    const recentAt = DOCK_SRC.indexOf('value="recent"')
    expect(speedAt).toBeGreaterThan(0)
    expect(speedAt).toBeLessThan(frequentAt)
    expect(frequentAt).toBeLessThan(recentAt)
  })

  it('点击走完整链路：记快照 + 上报点击（DS1204-C2a：合并坞曾丢 reportClick）', () => {
    // 与 site-item-shell（导航卡）同一路：recordOfflineVisit + reportClick(id, getIdentity())
    // 上报喂服务端点击统计（历史/热度），只记本地快照会让坞内点击对服务端不可见。
    expect(DOCK_SRC).toContain('reportClick(item.id, getIdentity())')
    const dialogSrc = readFileSync(
      join(HERE, '..', 'src', 'components', 'home-windows', 'quick-dock-all-dialog.tsx'),
      'utf8',
    )
    expect(dialogSrc).toContain('reportClick(site.id, getIdentity())')
    expect(dialogSrc.match(/reportClick\(visit\.id, getIdentity\(\)\)/g)?.length).toBe(2)
  })

  it('挂载位置与数据源（DS1204-C2b 自 frequent/recent 接线守卫移植）', () => {
    // navigation-content 在 mod:speed-dial 之后、分类网格之前挂载三合一坞
    expect(NAV_SRC).toMatch(/import\s*\{[^}]*\bHomeQuickDock\b[^}]*\}\s*from\s*'(?:@\/components\/home-quick-dock|\.\/navigation-content-lazy)'/)
    const rowAt = NAV_SRC.indexOf('<HomeQuickDock')
    const dockAt = NAV_SRC.indexOf('mod:speed-dial')
    const gridAt = NAV_SRC.indexOf('<DiyGridDragBoundary')
    expect(rowAt).toBeGreaterThan(dockAt)
    expect(rowAt).toBeLessThan(gridAt)
    // 常用页签读全量快照再按频次取前 12（不只读最近几条）
    expect(DOCK_SRC).toContain('readOfflineVisits(OFFLINE_RECENT_LIMIT)')
    expect(DOCK_SRC).toContain('topFrequentVisits(recentVisits, 12)')
  })
})
