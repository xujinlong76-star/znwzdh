'use client'

import { Check } from 'lucide-react'
import type { KeyboardEvent } from 'react'
import { cn } from '@/lib/utils'
import type { LayoutId, SurfaceId } from '@/lib/display-mode/types'
import { LAYOUT_META } from './display-mode-meta'
import { LayoutThumbnail } from './LayoutThumbnail'

export interface LayoutOptionCardProps {
  layout: LayoutId
  /** 当前质感：只给缩略图上表面示意，不参与骨架选择。 */
  surface: SurfaceId
  selected: boolean
  /** roving tabindex：只有游标项可 Tab 到，其余 -1（键盘模型见控制器）。 */
  isRovingTabStop: boolean
  index: number
  featured?: boolean
  sheet?: boolean
  buttonRef: (el: HTMLButtonElement | null) => void
  onPreview: (layout: LayoutId) => void
  onSelect: (layout: LayoutId) => void
  onKeyDown: (e: KeyboardEvent<HTMLButtonElement>, index: number) => void
}

/**
 * 单个骨架选项（role=radio 的 radiogroup 成员）。
 * 与旧 renderModeOptionButton 同构：选中态描边 + 对勾、hover/focus 预览、
 * 方向键漫游；不同的是选项从 11 个旧风格收敛为 5 个骨架，缩略图从
 * ModeSvgWireframe 的 11 分支收敛为 LayoutThumbnail 的 5 分支。
 */
export function LayoutOptionCard({
  layout,
  surface,
  selected,
  isRovingTabStop,
  index,
  featured = false,
  sheet = false,
  buttonRef,
  onPreview,
  onSelect,
  onKeyDown,
}: LayoutOptionCardProps) {
  const meta = LAYOUT_META[layout]

  return (
    <button
      key={layout}
      ref={buttonRef}
      type="button"
      role="radio"
      aria-checked={selected}
      tabIndex={isRovingTabStop ? 0 : -1}
      data-testid={`layout-opt-${layout}`}
      onMouseEnter={() => {
        if (!sheet) onPreview(layout)
      }}
      onFocus={() => {
        if (!sheet) onPreview(layout)
      }}
      onKeyDown={(e) => onKeyDown(e, index)}
      onClick={() => onSelect(layout)}
      className={cn(
        'group/opt flex min-w-0 items-center gap-2.5 rounded-xl border text-left transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
        featured && !sheet ? 'sm:col-span-2 px-2.5 py-2' : 'px-2 py-2',
        sheet && 'min-h-[60px] px-3 py-2.5',
        selected
          ? 'border-primary/60 bg-primary/[0.07] ring-1 ring-inset ring-primary/25 shadow-2xs'
          : 'border-border/70 bg-card/75 hover:border-primary/40 hover:bg-accent/50',
      )}
    >
      <LayoutThumbnail layout={layout} surface={surface} active={selected} />

      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <span className="truncate text-xs font-semibold text-foreground">{meta.name}</span>
            {featured && (
              <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.2 text-[10px] font-medium text-muted-foreground">
                默认推荐
              </span>
            )}
          </div>
          {selected && (
            <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Check className="h-2.5 w-2.5" />
            </span>
          )}
        </div>

        <p className="mt-0.5 truncate text-[11px] leading-snug text-muted-foreground">
          {meta.description}
        </p>

        <p className="mt-0.5 truncate font-mono text-[10px] leading-tight text-muted-foreground">
          {meta.densityHint} · 密度示意 {meta.densityScore}/4
        </p>
      </div>
    </button>
  )
}
