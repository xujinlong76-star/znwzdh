/**
 * A 线：安装前预览草稿——`computePreviewDraft` 纯函数 + `PreviewSession` 会话机。
 * 只测 `lib/modular/preview-draft.ts`；渲染与安装弹窗接线是 B/C 线的活。
 * 用真实 JSON 跑 `LayoutImportReport` 不变式（append/replace、未知类型、
 * 超限、ok=false 时 base 不动、append 不碰撞）。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  PREVIEW_DRAFT_CHANGED_EVENT,
  cancelPreviewDraft,
  commitPreviewDraft,
  computePreviewDraft,
  getActivePreviewDraft,
  isPreviewDraftActive,
  startPreviewDraft,
} from '@/lib/modular/preview-draft'
import { applyPreviewToggles } from '@/lib/modular/preview-toggles'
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

/** 真实预设 JSON：2 块有效 + 1 块全下线（剔空）+ 1 个 null 板 + 未知类型样本 */
const PRESET_JSON = JSON.stringify({
  boards: [
    {
      name: '预设看板 1',
      widgets: [
        { type: 'clock', colSpan: 3 },
        { type: 'weather', colSpan: 4 },
        { type: 'retired-widget', colSpan: 4 },
        null,
      ],
    },
    { name: '预设看板 2', widgets: [{ type: 'quick-notes', colSpan: 6, customTitle: '随手记' }] },
    { name: '全下线看板', widgets: [{ type: 'gone-a' }, { type: 'gone-b' }] },
    null,
  ],
})

function presetFromJson(): PresetInstallInput {
  return JSON.parse(PRESET_JSON) as PresetInstallInput
}

afterEach(() => {
  cancelPreviewDraft()
  vi.restoreAllMocks()
  const g = globalThis as { window?: unknown }
  if (g.window && typeof g.window === 'object' && '__previewTestStub' in (g.window as object)) {
    delete g.window
  }
})

describe('computePreviewDraft', () => {
  it('append：新看板追加到 base 之后，base 原样不动，draft 是独立副本', () => {
    const base = baseState()
    const before = JSON.stringify(base)
    const { draft, report, droppedWidgets, renamedBoards } = computePreviewDraft(
      presetFromJson(),
      base,
      'append',
      isKnownType,
    )
    expect(report.ok).toBe(true)
    expect(report.declaredBoards).toBe(4)
    expect(report.importedBoards).toBe(2)
    expect(report.emptiedBoards).toBe(1)
    expect(report.invalidBoards).toBe(1)
    expect(report.importedWidgets).toBe(3)
    expect(droppedWidgets).toBe(report.droppedWidgets)
    // 下线 3 个（retired-widget、gone-a、gone-b）+ null 条目 1 个
    expect(report.droppedWidgets).toBe(4)
    expect(report.unknownTypes).toEqual(['retired-widget', 'gone-a', 'gone-b'])
    expect(report.legacySingleBoard).toBe(false)
    expect(renamedBoards).toBe(0)

    expect(draft.boards.map((b) => b.name)).toEqual(['我的工作台', '专注', '预设看板 1', '预设看板 2'])
    expect(draft.boards[0]!.id).toBe('board-home')
    expect(draft.activeBoardId).toBe(draft.boards[2]!.id)
    // draft 改了也不影响 base：深拷贝，不是引用共享
    draft.boards[0]!.name = '被改过'
    draft.boards[0]!.widgets[0]!.type = 'weather'
    expect(JSON.stringify(base)).toBe(before)
  })

  it('replace：draft 只有新看板，base 不动', () => {
    const base = baseState()
    const { draft, report } = computePreviewDraft(presetFromJson(), base, 'replace', isKnownType)
    expect(report.ok).toBe(true)
    expect(draft.boards.map((b) => b.name)).toEqual(['预设看板 1', '预设看板 2'])
    expect(draft.activeBoardId).toBe(draft.boards[0]!.id)
    expect(base.boards).toHaveLength(2)
  })

  it('ok=false：空预设 / 全下线 / null 预设时 draft 等于 base 深拷贝，activeBoardId 也不动', () => {
    const base = baseState()
    const before = JSON.stringify(base)
    for (const bad of [
      null,
      undefined,
      {},
      { boards: [] },
      { boards: [{ name: '空', widgets: [{ type: 'gone-a' }] }] },
    ]) {
      const { draft, report } = computePreviewDraft(
        bad as never,
        base,
        'append',
        isKnownType,
      )
      expect(report.ok).toBe(false)
      expect(report.reason).not.toBeNull()
      expect(JSON.stringify(draft)).toBe(before)
      expect(draft.activeBoardId).toBe('board-home')
    }
    expect(JSON.stringify(base)).toBe(before)
  })

  it('append 不碰撞：同毫秒内两次安装的 board-preset id 与同名看板都被重命名去重', () => {
    const FIXED_TS = 1780000000000
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_TS)
    const collidingId = `board-preset-${FIXED_TS}-0`
    const base: WorkspaceState = {
      version: 2,
      activeBoardId: collidingId,
      boards: [
        { id: collidingId, name: '预设看板 1', widgets: [widget(`widget-preset-${FIXED_TS}-0-0`, 'clock')] },
      ],
    }
    const { draft, report, renamedBoards } = computePreviewDraft(
      { boards: [{ name: '预设看板 1', widgets: [{ type: 'clock' }] }] },
      base,
      'append',
      isKnownType,
    )
    expect(report.ok).toBe(true)
    expect(renamedBoards).toBeGreaterThanOrEqual(2)
    const ids = draft.boards.map((b) => b.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(draft.boards[1]!.id).not.toBe(collidingId)
    expect(draft.boards[1]!.name).toBe('预设看板 1（2）')
    const widgetIds = draft.boards.flatMap((b) => b.widgets.map((w) => w.id))
    expect(new Set(widgetIds).size).toBe(widgetIds.length)
    expect(draft.boards[1]!.widgets[0]!.id).not.toBe(`widget-preset-${FIXED_TS}-0-0`)
  })

  it('replace 模式下同名新板之间也去重', () => {
    const { draft, renamedBoards } = computePreviewDraft(
      {
        boards: [
          { name: '同名', widgets: [{ type: 'clock' }] },
          { name: '同名', widgets: [{ type: 'weather' }] },
        ],
      },
      baseState(),
      'replace',
      isKnownType,
    )
    expect(draft.boards.map((b) => b.name)).toEqual(['同名', '同名（2）'])
    expect(renamedBoards).toBe(1)
  })

  it('replace：新板 id 与 base 板 id 相同也不丢板（对 base 去重后重命名）', () => {
    const FIXED_TS = 1780000000000
    vi.spyOn(Date, 'now').mockReturnValue(FIXED_TS)
    const collidingId = `board-preset-${FIXED_TS}-0`
    const base: WorkspaceState = {
      version: 2,
      activeBoardId: collidingId,
      boards: [{ id: collidingId, name: '旧工作台', widgets: [widget('w-old', 'clock')] }],
    }
    const { draft, report, renamedBoards } = computePreviewDraft(
      { boards: [{ name: '预设看板 1', widgets: [{ type: 'clock' }] }] },
      base,
      'replace',
      isKnownType,
    )
    expect(report.ok).toBe(true)
    expect(report.importedBoards).toBe(1)
    // plan 生成的首块新板 id 本是 board-preset-<ts>-0，与 base 撞上；
    // 去重后 draft 里仍有这块板（改了 id），不是被静默丢掉
    expect(draft.boards).toHaveLength(1)
    expect(draft.boards[0]!.id).toBe(`${collidingId}-dup-2`)
    expect(draft.boards[0]!.widgets).toHaveLength(1)
    expect(draft.activeBoardId).toBe(draft.boards[0]!.id)
    expect(renamedBoards).toBe(1)
    // 下游计入正确：applyPreviewToggles 以 id 判新板，重命名后这块板
    // 不再被当成 base 板跳过，importedBoards 仍为 1
    const toggled = applyPreviewToggles({
      draft,
      report,
      base,
      mode: 'replace',
      disabledWidgetIds: new Set(),
    })
    expect(toggled.report.ok).toBe(true)
    expect(toggled.report.importedBoards).toBe(1)
    expect(toggled.report.importedWidgets).toBe(1)
    expect(toggled.draft.boards).toHaveLength(1)
    expect(toggled.draft.boards[0]!.id).toBe(`${collidingId}-dup-2`)
  })
})

describe('PreviewSession', () => {
  it('start/cancel：会话记 draft+base+mode+pluginSlug+report；取消后 live state 无需恢复', () => {
    const base = baseState()
    const session = startPreviewDraft(presetFromJson(), base, 'append', isKnownType, 'demo-preset')
    expect(session).not.toBeNull()
    expect(getActivePreviewDraft()).toBe(session)
    expect(isPreviewDraftActive()).toBe(true)
    expect(isPreviewDraftActive('demo-preset')).toBe(true)
    expect(isPreviewDraftActive('other-plugin')).toBe(false)
    expect(session!.mode).toBe('append')
    expect(session!.pluginSlug).toBe('demo-preset')
    expect(session!.report.ok).toBe(true)
    expect(session!.draft.boards).toHaveLength(4)
    expect(session!.base).toEqual(base)
    // 会话里的 base 是深拷贝：改它不影响调用方的 base
    session!.base.boards[0]!.name = '改会话 base'
    expect(base.boards[0]!.name).toBe('我的工作台')

    cancelPreviewDraft()
    expect(getActivePreviewDraft()).toBeNull()
    expect(isPreviewDraftActive()).toBe(false)
    // 取消无会话也不抛错
    expect(() => cancelPreviewDraft()).not.toThrow()
  })

  it('start 时 report.ok 为假不建会话', () => {
    expect(startPreviewDraft({ boards: [] }, baseState(), 'append', isKnownType, 'empty')).toBeNull()
    expect(getActivePreviewDraft()).toBeNull()
  })

  it('再次 start 替换旧会话', () => {
    const first = startPreviewDraft(presetFromJson(), baseState(), 'append', isKnownType, 'p1')!
    const second = startPreviewDraft(presetFromJson(), baseState(), 'replace', isKnownType, 'p2')!
    expect(getActivePreviewDraft()).toBe(second)
    expect(second).not.toBe(first)
    expect(second.mode).toBe('replace')
  })

  it('commit 不传 persist：取走会话并清掉，返回的会话可供调用方落盘', () => {
    startPreviewDraft(presetFromJson(), baseState(), 'append', isKnownType, 'demo-preset')
    const committed = commitPreviewDraft()
    expect(committed).not.toBeNull()
    expect(committed!.draft.boards).toHaveLength(4)
    expect(getActivePreviewDraft()).toBeNull()
    expect(commitPreviewDraft()).toBeNull()
  })

  it('commit 传 persist：返回 true 才清会话，返回 false/抛错时会话保留可重试', () => {
    startPreviewDraft(presetFromJson(), baseState(), 'append', isKnownType, 'demo-preset')
    const seen: unknown[] = []
    const kept = commitPreviewDraft((s) => {
      seen.push(s.pluginSlug)
      return false
    })
    expect(kept).toBeNull()
    expect(getActivePreviewDraft()).not.toBeNull()
    expect(seen).toEqual(['demo-preset'])

    const throwing = commitPreviewDraft(() => {
      throw new Error('disk full')
    })
    expect(throwing).toBeNull()
    expect(getActivePreviewDraft()).not.toBeNull()

    const done = commitPreviewDraft(() => true)
    expect(done).not.toBeNull()
    expect(getActivePreviewDraft()).toBeNull()
  })

  it('事件：start/cancel/commit 派发 navhub_preview_draft_changed（node 下用 stub window 捕获）', () => {
    const dispatched: Array<{ type: string; detail: unknown }> = []
    const stubWindow = {
      __previewTestStub: true,
      dispatchEvent: (e: { type: string; detail?: unknown }) => {
        dispatched.push({ type: e.type, detail: e.detail })
        return true
      },
    }
    ;(globalThis as { window?: unknown }).window = stubWindow
    const session = startPreviewDraft(presetFromJson(), baseState(), 'append', isKnownType, 'demo-preset')
    cancelPreviewDraft()
    startPreviewDraft(presetFromJson(), baseState(), 'append', isKnownType, 'demo-preset')
    commitPreviewDraft()
    expect(dispatched.map((d) => d.type)).toEqual([
      PREVIEW_DRAFT_CHANGED_EVENT,
      PREVIEW_DRAFT_CHANGED_EVENT,
      PREVIEW_DRAFT_CHANGED_EVENT,
      PREVIEW_DRAFT_CHANGED_EVENT,
    ])
    expect(dispatched[0]!.detail).toBe(session)
    expect(dispatched[1]!.detail).toBeNull()
    expect(dispatched[3]!.detail).toBeNull()
  })
})
