/**
 * 移动端「快捷坞」弹窗空态指引（1222 轮桌面坞空态的移动端对齐）：
 * 快照读完后，空的「我的常用 / 最近访问」分组露一行指引文案，
 * 不再是空白弹窗；未读完或读盘失败时不露文案（失败 ≠ 空）。
 *
 * 仓库 vitest 是 node 环境、无 jsdom：Radix Dialog 的 Content 只在
 * 浏览器挂载（Portal），renderToString(QuickDockAllDialog) 恒为 ''，
 * 因此弹窗内容断言只能走纯函数单测 + 源码接线守卫。
 * 真浏览器挂载后行为（空分组见指引、有数据后指引消失、360px/深色视觉）
 * 无法在 node 环境测，缺口如实记在这里，等 E2E/人工验收。
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { QuickDockAllDialog } from '../src/components/home-windows/quick-dock-all-dialog'
import { dockEmptyStateCopy } from '../src/lib/dock-empty-state'

const HERE = dirname(fileURLToPath(import.meta.url))
const DIALOG_SRC = readFileSync(
  join(HERE, '..', 'src', 'components', 'home-windows', 'quick-dock-all-dialog.tsx'),
  'utf8',
)
const DOCK_SRC = readFileSync(join(HERE, '..', 'src', 'components', 'home-quick-dock.tsx'), 'utf8')

describe('dockEmptyStateCopy：与桌面坞同款文案，只讲机制、不编数据', () => {
  it('常用文案逐字一致', () => {
    expect(dockEmptyStateCopy('frequent')).toBe('还没有常用站点 — 常点的站会出现在这里')
  })

  it('最近文案逐字一致', () => {
    expect(dockEmptyStateCopy('recent')).toBe('还没有最近访问 — 点开的站会出现在这里，仅保存在本机')
  })

  it('speed 组无文案', () => {
    expect(dockEmptyStateCopy('speed')).toBeUndefined()
  })

  it('文案不含推荐/热门/同步等编造口径', () => {
    for (const tab of ['frequent', 'recent'] as const) {
      const copy = dockEmptyStateCopy(tab) ?? ''
      expect(copy).not.toContain('推荐')
      expect(copy).not.toContain('热门')
      expect(copy).not.toContain('同步')
    }
  })
})

describe('弹窗接线守卫：空分组指引只在快照读完后出现', () => {
  it('弹窗 import 共享文案函数，不自造副本', () => {
    expect(DIALOG_SRC).toContain("import { dockEmptyStateCopy } from '@/lib/dock-empty-state'")
    expect(DIALOG_SRC).toContain("dockEmptyStateCopy('frequent')")
    expect(DIALOG_SRC).toContain("dockEmptyStateCopy('recent')")
    expect(DIALOG_SRC).not.toContain("dockEmptyStateCopy('speed')")
  })

  it('dataLoaded 是可选 prop，默认 false（不传即保持旧行为）', () => {
    expect(DIALOG_SRC).toContain('dataLoaded?: boolean')
    expect(DIALOG_SRC).toContain('dataLoaded = false,')
  })

  it('常用/最近分组的显隐门控含 dataLoaded', () => {
    expect(DIALOG_SRC).toContain(
      'const showFrequent = frequentVisits.length > 0 || (dataLoaded && frequentCopy !== undefined)',
    )
    expect(DIALOG_SRC).toContain(
      'const showRecent = recentVisits.length > 0 || (dataLoaded && recentCopy !== undefined)',
    )
    expect(DIALOG_SRC).toContain('{showFrequent ? (')
    expect(DIALOG_SRC).toContain('{showRecent ? (')
  })

  it('指引行用 aria-live="off"，不向读屏器播报', () => {
    expect(DIALOG_SRC.match(/aria-live="off"/g)?.length).toBe(2)
    expect(DIALOG_SRC).toContain('{frequentCopy}')
    expect(DIALOG_SRC).toContain('{recentCopy}')
  })

  it('极速置顶组未动：仍是 length > 0 才渲染，无空态分支', () => {
    expect(DIALOG_SRC).toContain('{speedSites.length > 0 ? (')
  })

  it('弹窗标题与说明未动', () => {
    expect(DIALOG_SRC).toContain('高频直达全集')
    expect(DIALOG_SRC).toContain('汇总你的极速置顶、本机高频访问与最近访问足迹。')
  })
})

describe('父级接线守卫：dataLoaded = 挂载且读完且未失败', () => {
  it('坞传 dataLoaded={mounted && recentLoaded && !recentError}', () => {
    expect(DOCK_SRC).toContain('dataLoaded={mounted && recentLoaded && !recentError}')
  })

  it('读盘失败记 recentError，成功清掉（失败 ≠ 空）', () => {
    expect(DOCK_SRC).toContain('setRecentError(true)')
    expect(DOCK_SRC).toContain('setRecentError(false)')
  })
})

describe('node 环境缺口（已知）：Radix Dialog 服务端不渲染', () => {
  it('renderToString(空弹窗) 为空串，内容断言须走源码守卫', () => {
    const html = renderToString(
      createElement(QuickDockAllDialog, {
        open: true,
        onOpenChange: () => {},
        speedSites: [],
        frequentVisits: [],
        recentVisits: [],
        dataLoaded: true,
      }),
    )
    expect(html).toBe('')
  })
})
