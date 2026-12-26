'use client'

import { ArrowRight } from 'lucide-react'
import { spotlightQuickJumpBadge } from '@/lib/search/spotlight-quick-jumps'
import type { SpotlightController } from '@/hooks/use-spotlight-controller'

export type SearchControllerForQuickJumps = Pick<
  SpotlightController,
  'quickJumpItems' | 'quickJumpOffset' | 'selectedIndex' | 'optionIdOf' | 'openQuickJump'
>

/**
 * Spotlight「任务、场景包与子站直达」listbox。
 * 从 spotlight-presentation.tsx 拆出以保持巨型文件行数在棘轮基线以下。
 */
export function SpotlightQuickJumps({ c }: { c: SearchControllerForQuickJumps }) {
  const { quickJumpItems, quickJumpOffset, selectedIndex, optionIdOf, openQuickJump } = c
  if (quickJumpItems.length === 0) return null
  return (
    <div
      role="listbox"
      id="spotlight-quickjump-listbox"
      aria-label="任务、场景包与子站直达"
      className="pt-2 border-t border-border/40 space-y-1"
    >
      <div role="presentation" className="px-3 py-1 text-xs font-semibold text-muted-foreground">
        任务、场景包与子站直达（子站随命中父站展开）
      </div>
      {quickJumpItems.map((item, idx) => {
        const flatIndex = quickJumpOffset + idx
        const isSelected = flatIndex === selectedIndex
        return (
          <div
            key={item.id}
            id={optionIdOf(flatIndex)}
            role="option"
            tabIndex={-1}
            aria-selected={isSelected}
            onClick={() => openQuickJump(item)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                openQuickJump(item)
              }
            }}
            className={`flex min-h-11 items-center justify-between gap-2 px-3 py-2 rounded-xl cursor-pointer transition-colors ${
              isSelected ? 'bg-primary/10 text-primary' : 'hover:bg-muted/40 text-foreground'
            }`}
          >
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="shrink-0 rounded-sm border border-border bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground">
                  {spotlightQuickJumpBadge(item.kind)}
                </span>
                <span className="truncate text-xs font-semibold">{item.title}</span>
              </div>
              <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{item.subtitle}</p>
            </div>
            <ArrowRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          </div>
        )
      })}
    </div>
  )
}
