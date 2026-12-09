/**
 * 插件市场安装前预览草稿（Draft Sandbox 的地基层：纯函数 + 内存会话）。
 *
 * 预览 = 把 `planPresetInstall` 的结果叠到当前工作台的**副本**上，
 * live state 从头到尾没动过。渲染与安装弹窗接线是 B/C 线的活，
 * 本文件只负责「算出草稿」与「会话状态机」。
 *
 * 状态机照抄 `lib/plugins/theme-runtime.ts` 的 `activeTryout` 模式：
 * 内存草稿 + 原值 + cancel/commit + 事件，不走 localStorage。
 * 草稿绝不写 localStorage——单槽暂存键
 * `navhub_pending_workspace_preset_v1` 已有主人（见 `preset-staging.ts`），
 * 且刷新即丢正是草稿的正确语义（与主题试用一致）。
 *
 * 诚实计数：一切数字照 `LayoutImportReport` 说话；`ok` 为假时 draft
 * 不得改动 base（返回 base 的深拷贝）。
 */
import type { LayoutImportReport, PresetInstallInput } from './layout-import-plan'
import { planPresetInstall } from './layout-import-plan'
import type { Board } from './layout-import-plan'
import type { WorkspaceState } from './use-modular-layout'

/** 预览草稿变更事件：UI（飘带/弹窗）监听它刷新只读预览 */
export const PREVIEW_DRAFT_CHANGED_EVENT = 'navhub_preview_draft_changed'

/** `computePreviewDraft` 的产物：草稿 + 台账 + 冲突处理台账 */
export interface PreviewDraftResult {
  /** 叠加后的工作台副本（`report.ok` 为假时等于 base 的深拷贝） */
  draft: WorkspaceState
  /** `planPresetInstall` 的原样台账，数字不二次加工 */
  report: LayoutImportReport
  /** 台账里的丢弃数（`report.droppedWidgets` 的平铺，调用方少读一层） */
  droppedWidgets: number
  /** append 模式下因 id/名与 base 冲突而被重命名的看板数 */
  renamedBoards: number
}

/** JSON 深拷贝：工作台状态是纯 JSON 数据，结构化克隆用它就够 */
export function cloneWorkspaceState(state: WorkspaceState): WorkspaceState {
  return JSON.parse(JSON.stringify(state)) as WorkspaceState
}

/** 归一化工作台状态：boards 不是数组、activeBoardId 不是字符串时落到空态，不抛错 */
export function normalizeWorkspaceState(base: WorkspaceState): WorkspaceState {
  const raw = (base ?? {}) as Partial<WorkspaceState>
  const boards = Array.isArray(raw.boards) ? raw.boards : []
  const activeBoardId = typeof raw.activeBoardId === 'string' ? raw.activeBoardId : ''
  return {
    version: 2,
    activeBoardId,
    boards: JSON.parse(JSON.stringify(boards)) as Board[],
  }
}

function renameBoardName(name: string, takenNames: Set<string>): { name: string; renamed: boolean } {
  if (!takenNames.has(name)) return { name, renamed: false }
  let n = 2
  let candidate = `${name}（${n}）`
  while (takenNames.has(candidate)) {
    n += 1
    candidate = `${name}（${n}）`
  }
  return { name: candidate, renamed: true }
}

/**
 * 把预设的安装计划叠到 base 的副本上，不碰 live state。
 *
 * 签名照抄 `planPresetInstall(preset, isKnownType)`，只多两个参数：
 * `base`（当前工作台）与 `mode`（append/replace）。
 *
 * - append：新看板追加到 base 之后；id/名与 base 冲突时重命名去重
 *   （`planPresetInstall` 生成的 `board-preset-<ts>-<idx>` 在同毫秒内
 *   两次安装会撞上，见测试），绝不丢板、绝不覆盖旧板。
 * - replace：draft 只有新看板；base 原样留在 `PreviewSession.base` 里，
 *   提交前取消即丢弃 draft，live state 无需恢复。新板 id 与 base 撞上
 *   时同样重命名去重——`applyPreviewToggles` 以 id 是否在 base 中判定
 *   新板，撞上的新板会被当成 base 板直接跳过、静默丢板。
 * - `report.ok` 为假：draft 是 base 的深拷贝，activeBoardId 也不动。
 * - 两种模式下 `ok` 为真时 draft 的 activeBoardId 都是第一块新看板，
 *   与 `installWidgetPreset` / `installWidgetPresetDirect` 提交后的
 *   激活行为一致，预览所见即安装所得。
 */
export function computePreviewDraft(
  preset: PresetInstallInput | null | undefined,
  base: WorkspaceState,
  mode: 'append' | 'replace',
  isKnownType: (type: string) => boolean,
): PreviewDraftResult {
  const safeBase = normalizeWorkspaceState(base)
  const plan = planPresetInstall(preset, isKnownType)
  const report = plan.report
  if (!report.ok) {
    return { draft: cloneWorkspaceState(safeBase), report, droppedWidgets: report.droppedWidgets, renamedBoards: 0 }
  }

  // 板 id 两个模式都先占住 base：replace 下 base 虽被整批丢弃，
  // `applyPreviewToggles` 仍以 id 是否在 base 中判定新板——新板 id
  // 撞上 base id 会被当成 base 板直接跳过、静默丢板（与文件头
  // 「绝不丢板」冲突）。名与 widget id 只在 append 下占 base：
  // replace 下 base 已丢弃，名字不再冲突、widget id 只须新板之间去重。
  const takenIds = new Set(safeBase.boards.map((b) => b.id))
  const takenNames = new Set(safeBase.boards.map((b) => b.name))
  const takenWidgetIds = new Set(safeBase.boards.flatMap((b) => b.widgets.map((w) => w.id)))
  const seenIds = new Set(takenIds)
  const seenNames = mode === 'replace' ? new Set<string>() : takenNames
  const seenWidgetIds = mode === 'replace' ? new Set<string>() : takenWidgetIds
  let renamedBoards = 0

  const draftBoards: Board[] = plan.boards.map((board) => {
    let id = board.id
    if (seenIds.has(id)) {
      let n = 2
      let candidate = `${id}-dup-${n}`
      while (seenIds.has(candidate)) {
        n += 1
        candidate = `${id}-dup-${n}`
      }
      id = candidate
      renamedBoards += 1
    }
    seenIds.add(id)

    const renamed = renameBoardName(board.name, seenNames)
    if (renamed.renamed) renamedBoards += 1
    seenNames.add(renamed.name)

    // widget id 同样去重（opaque，不计入 renamedBoards）：plan 的
    // `widget-preset-<ts>-…` 在同毫秒内两次安装也会撞上。
    const widgets = board.widgets.map((w) => {
      if (!seenWidgetIds.has(w.id)) {
        seenWidgetIds.add(w.id)
        return w
      }
      let n = 2
      let candidate = `${w.id}-dup-${n}`
      while (seenWidgetIds.has(candidate)) {
        n += 1
        candidate = `${w.id}-dup-${n}`
      }
      seenWidgetIds.add(candidate)
      return { ...w, id: candidate }
    })
    return { ...board, id, name: renamed.name, widgets }
  })

  const boards = mode === 'replace' ? draftBoards : [...cloneWorkspaceState(safeBase).boards, ...draftBoards]
  const draft: WorkspaceState = {
    version: 2,
    activeBoardId: draftBoards[0]?.id ?? safeBase.activeBoardId,
    boards,
  }
  return { draft, report, droppedWidgets: report.droppedWidgets, renamedBoards }
}

/* ------------------------------------------------------------------ *
 * PreviewSession：内存会话状态机（照抄 theme-runtime 的 activeTryout）
 * ------------------------------------------------------------------ */

export interface PreviewSession {
  draft: WorkspaceState
  base: WorkspaceState
  mode: 'append' | 'replace'
  pluginSlug: string
  report: LayoutImportReport
}

let activePreviewDraft: PreviewSession | null = null

function emitPreviewDraftChanged(session: PreviewSession | null): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(PREVIEW_DRAFT_CHANGED_EVENT, { detail: session }))
}

export function getActivePreviewDraft(): PreviewSession | null {
  return activePreviewDraft
}

export function isPreviewDraftActive(pluginSlug?: string): boolean {
  if (!activePreviewDraft) return false
  if (!pluginSlug) return true
  return activePreviewDraft.pluginSlug === pluginSlug
}

/**
 * 开始一次预览：算出草稿并记为当前会话（已有会话直接替换，
 * 与 `startThemeTryout` 一致）。`report.ok` 为假时不建会话、返回 null，
 * 调用方照台账的 `reason` 如实提示。
 */
export function startPreviewDraft(
  preset: PresetInstallInput | null | undefined,
  base: WorkspaceState,
  mode: 'append' | 'replace',
  isKnownType: (type: string) => boolean,
  pluginSlug: string,
): PreviewSession | null {
  const result = computePreviewDraft(preset, base, mode, isKnownType)
  if (!result.report.ok) return null
  const session: PreviewSession = {
    draft: result.draft,
    base: normalizeWorkspaceState(base),
    mode,
    pluginSlug,
    report: result.report,
  }
  activePreviewDraft = session
  emitPreviewDraftChanged(session)
  return session
}

/** 取消预览：丢弃 draft 即可，live state 从未动过，无需恢复。 */
export function cancelPreviewDraft(): void {
  if (!activePreviewDraft) return
  activePreviewDraft = null
  emitPreviewDraftChanged(null)
}

/**
 * 提交预览：把草稿交给调用方落盘，**本函数自己不写盘**。
 *
 * 调用方（安装路径，B/C 线）的责任：先按 `saveInstallAutoBackup`
 * 把 `session.base` 存为「安装前自动备份」，再把 `session.draft`
 * 写进 `STORAGE_KEY` 并派发 `navhub_workbench_updated`。
 *
 * - 不传 `persist`：直接取走会话并清掉，写盘责任全在调用方。
 * - 传 `persist`：只有它返回 true 才清会话；返回 false 时会话保留，
 *   调用方可如实提示后让用户重试，草稿不会静默丢失。
 */
export function commitPreviewDraft(
  persist?: (session: PreviewSession) => boolean,
): PreviewSession | null {
  if (!activePreviewDraft) return null
  const session = activePreviewDraft
  if (persist) {
    let ok = false
    try {
      ok = persist(session)
    } catch {
      ok = false
    }
    if (!ok) return null
  }
  activePreviewDraft = null
  emitPreviewDraftChanged(null)
  return session
}
