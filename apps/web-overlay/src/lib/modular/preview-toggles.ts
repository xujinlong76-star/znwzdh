/**
 * 安装前预览的局部开关与视觉 Diff（纯函数，零 React 依赖）。
 *
 * 与 `preview-draft.ts` 分工：那边算出「预设叠到 base 上」的原始草稿，
 * 这里只负责「用户逐个关掉某些新增模块后，草稿与台账如何同步变化」，
 * 以及「draft 相对 base 新增 / 保留 / 被替换了哪些看板」。
 *
 * 开关语义（报告 §6.2 / 任务书 C 线第 3 项）：
 * - 只能关预设新增的看板/模块：base 自带的看板与模块不在开关范围内，
 *   即使 id 碰巧出现在 disabled 集合里也被忽略，base 永远原样保留。
 * - 关掉某看板的全部模块 = 该看板整块不进本次应用；关掉全部新增模块
 *   时 `report.ok` 为假、draft 回落为 base 深拷贝（与 `computePreviewDraft`
 *   的 ok=false 不变式一致），本次安装什么都不改。
 * - 计数一律从过滤后的 draft 重新算，不在原 report 上加减：`importedBoards`
 *   是过滤后剩下的新增看板数，`importedWidgets` 是剩下的新增模块数，
 *   `droppedWidgets` 是原台账丢弃数 + 本次关掉的模块数，`emptiedBoards`
 *   是原台账剔空数 + 本次被关空的看板数。数字与画面永不脱节。
 * - 调用方须始终拿「原始 draft + 全量 disabled 集合」调本函数（而不是
 *   拿已过滤过的 draft 反复调），否则重开一个模块会丢：过滤是幂等的，
 *   以原始 draft 为输入才能做到开关可逆。
 */
import { STORAGE_KEY } from './layout-storage'
import type { Board, LayoutImportReport } from './layout-import-plan'
import type { WorkspaceState } from './use-modular-layout'
import { cloneWorkspaceState, normalizeWorkspaceState } from './preview-draft'
import { isWorkspaceState } from './workspace-snapshots'
import { readRaw } from '../browser-storage'


export interface PreviewToggleInput {
  /** `computePreviewDraft` / 会话里的原始草稿（未经过滤） */
  draft: WorkspaceState
  /** 原始草稿对应的台账（`computePreviewDraft` 的原样 report） */
  report: LayoutImportReport
  /** 预览开始时的 live 工作台（`PreviewSession.base`） */
  base: WorkspaceState
  mode: 'append' | 'replace'
  /** 本次不纳入应用的新增模块 id 集合（由 UI 的逐个勾选维护） */
  disabledWidgetIds: ReadonlySet<string>
}

export interface PreviewToggleResult {
  draft: WorkspaceState
  report: LayoutImportReport
}

/** 新板判定：id 不在 base 里的看板就是预设新增的；base 板永不参与过滤 */
function isNewBoard(board: Board, baseIds: Set<string>): boolean {
  return !baseIds.has(board.id)
}

export function applyPreviewToggles(input: PreviewToggleInput): PreviewToggleResult {
  const { report, mode } = input
  const safeBase = normalizeWorkspaceState(input.base)
  const safeDraft = normalizeWorkspaceState(input.draft)
  const baseIds = new Set(safeBase.boards.map((b) => b.id))
  const disabled = input.disabledWidgetIds

  let closedWidgets = 0
  let closedBoards = 0
  const keptNewBoards: Board[] = []
  for (const board of safeDraft.boards) {
    if (!isNewBoard(board, baseIds)) continue
    const keptWidgets = board.widgets.filter((w) => {
      if (!disabled.has(w.id)) return true
      closedWidgets += 1
      return false
    })
    if (keptWidgets.length === 0) {
      closedBoards += 1
      continue
    }
    keptNewBoards.push({ ...board, widgets: keptWidgets })
  }

  const keptWidgetsTotal = keptNewBoards.reduce((n, b) => n + b.widgets.length, 0)
  const reportOut: LayoutImportReport = {
    ...report,
    importedBoards: keptNewBoards.length,
    importedWidgets: keptWidgetsTotal,
    emptiedBoards: report.emptiedBoards + closedBoards,
    droppedWidgets: report.droppedWidgets + closedWidgets,
    ok: keptNewBoards.length > 0,
    reason: keptNewBoards.length > 0 ? null : '已关闭全部新增模块，本次不会改动工作台',
  }

  if (!reportOut.ok) {
    return { draft: cloneWorkspaceState(safeBase), report: reportOut }
  }

  // append：base 板原样在前 + 剩下的新板；replace：只有剩下的新板。
  // activeBoardId 指向第一块剩下的新板（与 computePreviewDraft 一致）；
  // 若该板被关空，activeBoardId 绝不能悬空指到已不存在的板。
  const boards =
    mode === 'append'
      ? [...cloneWorkspaceState(safeBase).boards, ...keptNewBoards]
      : keptNewBoards
  const draft: WorkspaceState = {
    version: 2,
    activeBoardId: keptNewBoards[0]?.id ?? safeBase.activeBoardId,
    boards,
  }
  return { draft, report: reportOut }
}

/** draft 相对 base 的看板 Diff：按 id 对照，只认三类事实 */
export interface PreviewBoardDiff {
  /** draft 里有、base 里没有的看板（本次新增） */
  added: Board[]
  /** 两边都有的看板（append 下保留，replace 下不存在） */
  kept: Board[]
  /** base 里有、draft 里没有的看板（仅 replace 模式下出现：将被替换） */
  removed: Board[]
}

export function diffPreviewBoards(base: WorkspaceState, draft: WorkspaceState): PreviewBoardDiff {
  const safeBase = normalizeWorkspaceState(base)
  const safeDraft = normalizeWorkspaceState(draft)
  const baseById = new Map(safeBase.boards.map((b) => [b.id, b]))
  const draftById = new Map(safeDraft.boards.map((b) => [b.id, b]))
  return {
    added: safeDraft.boards.filter((b) => !baseById.has(b.id)),
    kept: safeDraft.boards.filter((b) => baseById.has(b.id)),
    removed: safeBase.boards.filter((b) => !draftById.has(b.id)),
  }
}

/**
 * 读浏览器当前工作台（供安装弹窗在打开预览时取 base）。
 * node / 无 localStorage / 损坏 payload 一律返回 null，调用方以空态兜底，
 * 不抛错、不把损坏数据当成 base。
 */
export function readBrowserWorkspaceState(): WorkspaceState | null {
  if (typeof window === 'undefined') return null
  let raw: string | null = null
  try {
    raw = readRaw(STORAGE_KEY)
  } catch {
    return null
  }
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return isWorkspaceState(parsed) ? cloneWorkspaceState(parsed) : null
  } catch {
    return null
  }
}
