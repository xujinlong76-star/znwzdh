/**
 * C 线：预览局部开关 + Diff 的纯函数单测。
 *
 * 只测 `lib/modular/preview-toggles.ts`；UI 行为（折叠展开、B 键对比、
 * 采用提交）走真机验证。开关计数的铁律：数字永远从过滤后的 draft
 * 重算，关掉的模块数进 droppedWidgets、关空的看板进 emptiedBoards，
 * 全部关掉时 ok=false 且 draft 回落为 base 深拷贝。
 */
import { describe, expect, it } from 'vitest'
import { computePreviewDraft } from '@/lib/modular/preview-draft'
import { applyPreviewToggles, diffPreviewBoards } from '@/lib/modular/preview-toggles'
import type { PresetInstallInput } from '@/lib/modular/layout-import-plan'
import type { WorkspaceState } from '@/lib/modular/use-modular-layout'

const KNOWN_TYPES = ['clock', 'weather', 'quick-notes']
const isKnownType = (type: string) => KNOWN_TYPES.includes(type)

function widget(id: string, type: string, extra: Record<string, unknown> = {}) {
  return { id, type, colSpan: 4, rowSpan: 1, config: {}, createdAt: 1780000000000, ...extra }
}

function baseState(): WorkspaceState {
  return {
    version: 2,
    activeBoardId: 'board-home',
    boards: [
      {
        id: 'board-home',
        name: '我的工作台',
        widgets: [widget('w-home-1', 'clock'), widget('w-home-2', 'weather')],
      },
      { id: 'board-focus', name: '专注', widgets: [widget('w-focus-1', 'quick-notes')] },
    ],
  }
}

const PRESET: PresetInstallInput = {
  boards: [
    {
      name: '预设看板 1',
      widgets: [
        { type: 'clock', colSpan: 3 },
        { type: 'weather', colSpan: 4 },
        { type: 'retired-widget', colSpan: 4 },
      ],
    },
    { name: '预设看板 2', widgets: [{ type: 'quick-notes', colSpan: 6, customTitle: '随手记' }] },
  ],
}

describe('applyPreviewToggles', () => {
  it('append：关掉 1 个新增模块，计数同步变化，base 板纹丝不动', () => {
    const base = baseState()
    const { draft, report } = computePreviewDraft(PRESET, base, 'append', isKnownType)
    expect(report.importedWidgets).toBe(3)
    // 原台账已丢 1 个下线模块（retired-widget）
    expect(report.droppedWidgets).toBe(1)

    const target = draft.boards[2]!.widgets[0]!.id
    const out = applyPreviewToggles({
      draft,
      report,
      base,
      mode: 'append',
      disabledWidgetIds: new Set([target]),
    })
    expect(out.report.importedWidgets).toBe(2)
    expect(out.report.importedBoards).toBe(2)
    expect(out.report.droppedWidgets).toBe(2)
    expect(out.report.emptiedBoards).toBe(report.emptiedBoards)
    expect(out.report.ok).toBe(true)
    expect(out.draft.boards).toHaveLength(4)
    // base 两板原样保留，连 widget 顺序都不动
    expect(out.draft.boards[0]).toEqual(base.boards[0])
    expect(out.draft.boards[1]).toEqual(base.boards[1])
    expect(out.draft.boards[2]!.widgets).toHaveLength(1)
    expect(out.draft.activeBoardId).toBe(draft.boards[2]!.id)
    // 原始 draft 与 base 都没被改写
    expect(draft.boards[2]!.widgets).toHaveLength(2)
  })

  it('关空一整板：该板整块消失，emptiedBoards +1，activeBoardId 不悬空', () => {
    const base = baseState()
    const { draft, report } = computePreviewDraft(PRESET, base, 'append', isKnownType)
    const board2Ids = new Set(draft.boards[3]!.widgets.map((w) => w.id))
    const out = applyPreviewToggles({ draft, report, base, mode: 'append', disabledWidgetIds: board2Ids })
    expect(out.report.importedBoards).toBe(1)
    expect(out.report.importedWidgets).toBe(2)
    expect(out.report.emptiedBoards).toBe(report.emptiedBoards + 1)
    expect(out.draft.boards.map((b) => b.name)).toEqual(['我的工作台', '专注', '预设看板 1'])
    expect(out.draft.activeBoardId).toBe(draft.boards[2]!.id)
  })

  it('关掉第一块新板的全部模块：activeBoardId 顺延到下一块新板', () => {
    const base = baseState()
    const { draft, report } = computePreviewDraft(PRESET, base, 'append', isKnownType)
    const board1Ids = new Set(draft.boards[2]!.widgets.map((w) => w.id))
    const out = applyPreviewToggles({ draft, report, base, mode: 'append', disabledWidgetIds: board1Ids })
    expect(out.report.importedBoards).toBe(1)
    expect(out.draft.activeBoardId).toBe(draft.boards[3]!.id)
  })

  it('全部关掉：ok=false，draft 回落为 base 深拷贝，reason 有交代', () => {
    const base = baseState()
    const { draft, report } = computePreviewDraft(PRESET, base, 'append', isKnownType)
    const allNew = new Set(draft.boards.slice(2).flatMap((b) => b.widgets.map((w) => w.id)))
    const out = applyPreviewToggles({ draft, report, base, mode: 'append', disabledWidgetIds: allNew })
    expect(out.report.ok).toBe(false)
    expect(out.report.reason).not.toBeNull()
    expect(out.report.importedBoards).toBe(0)
    expect(out.report.importedWidgets).toBe(0)
    expect(out.report.droppedWidgets).toBe(report.droppedWidgets + 3)
    expect(JSON.stringify(out.draft)).toBe(JSON.stringify(base))
    // 改回落的 draft 不影响 base
    out.draft.boards[0]!.name = '改过'
    expect(base.boards[0]!.name).toBe('我的工作台')
  })

  it('replace：关模块后 draft 只有剩下的新板；base 板 id 在 disabled 里也被忽略', () => {
    const base = baseState()
    const { draft, report } = computePreviewDraft(PRESET, base, 'replace', isKnownType)
    const target = draft.boards[0]!.widgets[0]!.id
    const out = applyPreviewToggles({
      draft,
      report,
      base,
      mode: 'replace',
      // w-home-1 是 base 板的模块：即使误进集合，也不得把 base 板算进来
      disabledWidgetIds: new Set([target, 'w-home-1']),
    })
    expect(out.report.importedWidgets).toBe(2)
    expect(out.draft.boards).toHaveLength(2)
    expect(out.draft.boards.map((b) => b.name)).toEqual(['预设看板 1', '预设看板 2'])
  })

  it('开关可逆：同一份原始 draft + 空集合即还原，过滤是幂等的', () => {
    const base = baseState()
    const { draft, report } = computePreviewDraft(PRESET, base, 'append', isKnownType)
    const target = draft.boards[2]!.widgets[0]!.id
    const off = applyPreviewToggles({ draft, report, base, mode: 'append', disabledWidgetIds: new Set([target]) })
    expect(off.report.importedWidgets).toBe(2)
    const on = applyPreviewToggles({ draft, report, base, mode: 'append', disabledWidgetIds: new Set() })
    expect(on.report.importedWidgets).toBe(3)
    expect(on.draft.boards).toHaveLength(4)
    // 对已过滤的 draft 再调一次同一集合，结果不变（不重复计 dropped）
    const again = applyPreviewToggles({
      draft: off.draft,
      report: off.report,
      base,
      mode: 'append',
      disabledWidgetIds: new Set([target]),
    })
    expect(again.report.droppedWidgets).toBe(off.report.droppedWidgets)
  })
})

describe('diffPreviewBoards', () => {
  it('append：added 是 2 块新板，kept 是 base 两板，removed 为空', () => {
    const base = baseState()
    const { draft } = computePreviewDraft(PRESET, base, 'append', isKnownType)
    const diff = diffPreviewBoards(base, draft)
    expect(diff.added.map((b) => b.name)).toEqual(['预设看板 1', '预设看板 2'])
    expect(diff.kept.map((b) => b.name)).toEqual(['我的工作台', '专注'])
    expect(diff.removed).toEqual([])
  })

  it('replace：added 是 2 块新板，removed 是 base 两板（将被替换），kept 为空', () => {
    const base = baseState()
    const { draft } = computePreviewDraft(PRESET, base, 'replace', isKnownType)
    const diff = diffPreviewBoards(base, draft)
    expect(diff.added.map((b) => b.name)).toEqual(['预设看板 1', '预设看板 2'])
    expect(diff.removed.map((b) => b.name)).toEqual(['我的工作台', '专注'])
    expect(diff.kept).toEqual([])
  })

  it('开关后 Diff 同步：关空的板不再出现在 added 里', () => {
    const base = baseState()
    const { draft, report } = computePreviewDraft(PRESET, base, 'append', isKnownType)
    const board2Ids = new Set(draft.boards[3]!.widgets.map((w) => w.id))
    const toggled = applyPreviewToggles({ draft, report, base, mode: 'append', disabledWidgetIds: board2Ids })
    const diff = diffPreviewBoards(base, toggled.draft)
    expect(diff.added.map((b) => b.name)).toEqual(['预设看板 1'])
    expect(diff.kept.map((b) => b.name)).toEqual(['我的工作台', '专注'])
  })
})
