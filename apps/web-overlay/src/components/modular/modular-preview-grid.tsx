'use client'

/**
 * 安装前预览的静态 12 列芯片网格（C 线）。
 *
 * 只画占位芯片，不渲染真实 `ModularItem` / widget：真实 widget 有副作用
 * （时钟/天气/番茄/RSS 会取数、计时、读 localStorage 草稿），而预览
 * 保真度以「排布与数量为准」即可——`StudioSandboxPanel` 的
 * workspace-preset 区已为此定了芯片先例；`ModularCanvas` 是零 props、
 * 无只读模式的整画布组件，无法直接复用。
 *
 * Diff 只认 `diffPreviewBoards` 的三类事实：新增（draft 有、base 没有）、
 * 保留（两边都有）、将被替换（base 有、draft 没有，仅 replace 模式出现）。
 * 计数一律由调用方按 `LayoutImportReport` / `applyPreviewToggles` 的
 * 结果传入，本组件不自己数、不谎报。
 */
import { useMemo } from 'react'
import type { Board } from '@/lib/modular/layout-import-plan'
import type { WorkspaceState } from '@/lib/modular/use-modular-layout'
import { diffPreviewBoards } from '@/lib/modular/preview-toggles'

export interface ModularPreviewGridProps {
  /** 本次要应用的布局（已按开关过滤过的 draft；B 键对比时传 base） */
  draft: WorkspaceState
  /** 预览开始时的 live 工作台（Diff 的对照面） */
  base: WorkspaceState
  mode: 'append' | 'replace'
  /** 本次不纳入应用的新增模块 id 集合 */
  disabledWidgetIds?: ReadonlySet<string>
  /** 传了才可交互：逐个勾选模块是否纳入本次应用 */
  onToggleWidget?: (widgetId: string) => void
  /** 传了才可交互：整板勾选（全关 / 全开该板的新增模块） */
  onToggleBoard?: (boardId: string) => void
}

function boardStatusLabel(status: 'added' | 'kept' | 'removed'): string {
  if (status === 'added') return '新增'
  if (status === 'removed') return '将被替换'
  return '保留'
}

function boardStatusClass(status: 'added' | 'kept' | 'removed'): string {
  if (status === 'added') return 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
  if (status === 'removed') return 'bg-destructive/15 text-destructive-text line-through'
  return 'bg-muted text-muted-foreground'
}

export function ModularPreviewGrid({
  draft,
  base,
  mode,
  disabledWidgetIds,
  onToggleWidget,
  onToggleBoard,
}: ModularPreviewGridProps) {
  const diff = useMemo(() => diffPreviewBoards(base, draft), [base, draft])
  const disabled = disabledWidgetIds ?? new Set<string>()
  const interactive = Boolean(onToggleWidget || onToggleBoard)

  const renderBoard = (board: Board, status: 'added' | 'kept' | 'removed') => {
    const toggleable = status === 'added' && interactive
    const boardWidgetIds = board.widgets.map((w) => w.id)
    const allOff = boardWidgetIds.length > 0 && boardWidgetIds.every((id) => disabled.has(id))
    const someOff = !allOff && boardWidgetIds.some((id) => disabled.has(id))
    return (
      <section
        key={board.id}
        data-testid="preview-board"
        data-board-id={board.id}
        data-board-status={status}
        className="rounded-xl border border-border/60 bg-background/60 p-2.5 space-y-2"
      >
        <div className="flex items-center gap-2 min-w-0">
          {toggleable && onToggleBoard && (
            <input
              type="checkbox"
              checked={!allOff}
              ref={(el) => {
                // 半选态：板内部分模块被关掉时打勾为 indeterminate
                if (el) el.indeterminate = someOff
              }}
              onChange={() => onToggleBoard(board.id)}
              aria-label={`${allOff ? '纳入' : '排除'}看板「${board.name}」的全部模块`}
              className="rounded border-border shrink-0"
            />
          )}
          <span className="font-medium text-xs text-foreground truncate flex-1" title={board.name}>
            {board.name}
          </span>
          <span
            className={`text-[10px] px-1.5 py-0.5 rounded-md font-medium shrink-0 ${boardStatusClass(status)}`}
          >
            {boardStatusLabel(status)}
          </span>
          <span className="text-[10px] text-muted-foreground shrink-0">{board.widgets.length} 个模块</span>
        </div>
        <div
          data-testid="preview-board-grid"
          className="grid w-full items-start"
          style={{ gridTemplateColumns: 'repeat(12, minmax(0, 1fr))', gap: '6px' }}
        >
          {board.widgets.map((w) => {
            const isOff = disabled.has(w.id)
            const label = w.customTitle || w.type
            return (
              <div
                key={w.id}
                data-testid="preview-widget-chip"
                data-widget-id={w.id}
                data-widget-type={w.type}
                data-widget-disabled={isOff ? 'true' : 'false'}
                title={w.customTitle ? `${w.customTitle}（${w.type}）` : w.type}
                className={`min-w-0 rounded-lg border px-2 py-1.5 text-left ${
                  status === 'removed'
                    ? 'border-border/60 bg-muted/40 opacity-60'
                    : isOff
                      ? 'border-border/60 bg-muted/40 opacity-50'
                      : 'border-emerald-500/30 bg-emerald-500/5'
                }`}
                style={{
                  gridColumn: `span ${Math.max(1, Math.min(12, w.colSpan || 4))}`,
                  minHeight: `${Math.max(1, Math.min(4, w.rowSpan || 1)) * 34}px`,
                }}
              >
                <div className="flex items-start gap-1.5">
                  {toggleable && onToggleWidget && (
                    <input
                      type="checkbox"
                      checked={!isOff}
                      onChange={() => onToggleWidget(w.id)}
                      aria-label={`${isOff ? '纳入' : '排除'}模块「${label}」`}
                      className="mt-0.5 rounded border-border shrink-0"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-[11px] font-medium text-foreground truncate">{label}</div>
                    <div className="text-[10px] text-muted-foreground">
                      {w.colSpan}列 × {w.rowSpan}行
                    </div>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
        {status === 'added' && allOff && (
          <p className="text-[11px] text-muted-foreground">本看板的模块已全部排除，本次安装不会引入它。</p>
        )}
      </section>
    )
  }

  return (
    <div data-testid="preview-grid" data-preview-mode={mode} className="space-y-2.5">
      {diff.added.map((b) => renderBoard(b, 'added'))}
      {diff.kept.map((b) => renderBoard(b, 'kept'))}
      {diff.removed.length > 0 && (
        <div className="space-y-2">
          <p className="text-[11px] font-medium text-destructive-text">
            以下看板在「覆盖当前工作台」模式下将被替换（安装后不再保留）：
          </p>
          {diff.removed.map((b) => renderBoard(b, 'removed'))}
        </div>
      )}
      {diff.added.length === 0 && diff.kept.length === 0 && (
        <p className="text-xs text-muted-foreground">本次预览没有可展示的看板。</p>
      )}
      {!interactive && (
        <p className="text-[11px] text-muted-foreground">预览为占位示意，仅展示排布与数量，不运行真实小组件。</p>
      )}
    </div>
  )
}
