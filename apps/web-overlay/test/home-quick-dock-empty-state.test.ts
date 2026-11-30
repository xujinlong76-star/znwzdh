/**
 * HomeQuickDock 空态兜底（回访坞零数据兜底，a 档）。
 *
 * 仓库 vitest 是 node 环境、无 jsdom：组件无法挂载，effect 不跑。
 * 因此拆成三半断言：
 *  - 纯函数半：dockEmptyStateCopy 给 frequent/recent 各有文案，speed 无文案；
 *  - SSR 半：renderToString 首帧不含空态文案（mounted=false 门控），
 *    空站表仍渲染为空串（外壳 return null 未动）；
 *  - 守卫半：常用/最近菜单项挂载后可点（disabled 只剩 !mounted），
 *    空态只在挂载且快照读完后出现，外壳 return null 与两行
 *    return null 均未动。
 * 真浏览器挂载后的行为（空 tab 点开见指引、回填后指引消失、
 * 360px/深色视觉）无法在 node 环境测，缺口如实记在这里，等 E2E/人工验收。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import {
  HomeQuickDock,
  dockEmptyStateCopy,
} from '../src/components/home-quick-dock'
import type { DialSite } from '../src/lib/number-dial'

const HERE = dirname(fileURLToPath(import.meta.url))
const DOCK_SRC = readFileSync(join(HERE, '..', 'src', 'components', 'home-quick-dock.tsx'), 'utf8')
const FREQUENT_SRC = readFileSync(
  join(HERE, '..', 'src', 'components', 'home-frequent-visits.tsx'),
  'utf8',
)
const RECENT_SRC = readFileSync(
  join(HERE, '..', 'src', 'components', 'home-recent-visits.tsx'),
  'utf8',
)

function site(id: string): DialSite {
  return { id, title: `${id}站`, href: `https://${id}.example.com/`, icon: null }
}

describe('空态文案纯函数：只讲机制、不编数据、不补推荐', () => {
  it('frequent → 常用空态文案，recent → 最近空态文案', () => {
    expect(dockEmptyStateCopy('frequent')).toBe('还没有常用站点 — 常点的站会出现在这里')
    expect(dockEmptyStateCopy('recent')).toBe('还没有最近访问 — 点开的站会出现在这里，仅保存在本机')
  })

  it('speed → 无文案（速拨空时整坞由外壳 return null 处理）', () => {
    expect(dockEmptyStateCopy('speed')).toBeUndefined()
  })

  it('文案不含推荐、不含假数据', () => {
    for (const tab of ['frequent', 'recent'] as const) {
      const copy = dockEmptyStateCopy(tab)!
      expect(copy).not.toContain('推荐')
      expect(copy).not.toContain('热门')
    }
  })
})

describe('SSR 半：首帧不含空态文案，空站表仍为空串', () => {
  it('有站表 → 首帧只有极速置顶项，无空态文案（mounted=false 门控）', () => {
    const html = renderToString(
      createElement(HomeQuickDock, {
        speedSites: [site('site-a'), site('site-b')],
      }),
    )
    expect(html).toContain('id="quick-access-tray"')
    for (const s of ['site-a', 'site-b']) expect(html).toContain(`${s}站`)
    expect(html).not.toContain('还没有常用站点')
    expect(html).not.toContain('还没有最近访问')
  })

  it('关闭态空站表 → 整坞不存在（外壳 return null 未动）', () => {
    const html = renderToString(createElement(HomeQuickDock, { speedSites: [] }))
    expect(html).toBe('')
    expect(DOCK_SRC).toContain(
      'if (!allDialogOpen && speedSites.length === 0 && frequentVisits.length === 0 && recentVisits.length === 0)',
    )
  })
})

describe('接线守卫：空 tab 可点开、空态只在读完后出现、锁死的 return null 未动', () => {
  it('常用/最近菜单项挂载后可点：disabled 只剩 !mounted，不再按空清单禁用', () => {
    expect(DOCK_SRC.match(/disabled=\{!mounted\}/g)?.length).toBe(2)
    expect(DOCK_SRC).not.toContain('disabled={!mounted || frequentVisits.length === 0}')
    expect(DOCK_SRC).not.toContain('disabled={!mounted || recentVisits.length === 0}')
  })

  it('空态只在挂载且快照读完、当前 tab 为空时出现（读完前不闪“暂无”）', () => {
    expect(DOCK_SRC).toContain('mounted && recentLoaded && activeItems.length === 0')
    expect(DOCK_SRC).toContain('dockEmptyStateCopy(activeTab)')
    expect(DOCK_SRC).toContain('{emptyStateCopy ? (')
  })

  it('两行 return null 未动：空清单的行仍整行不存在', () => {
    expect(FREQUENT_SRC).toContain('if (visits.length === 0) return null')
    expect(RECENT_SRC).toContain('if (visits.length === 0) return null')
  })
})
