'use client'

import React from 'react'
import { cn } from '@/lib/utils'
import {
  DEFAULT_VISUAL_STYLE,
  VISUAL_STYLE_CHANGED_EVENT,
  VISUAL_STYLE_META,
  VISUAL_STYLE_ORDER,
  loadVisualStyle,
  setVisualStyle,
  type VisualStyleId,
} from '@/lib/visual-style'

interface VisualStyleToggleProps {
  className?: string
  /** 'compact' 用于「更多」菜单与页脚；'full' 用于外观弹窗展示完整中文名 */
  variant?: 'compact' | 'full'
}

/**
 * 双视觉风格切换器：「索引编辑部」（方案 B） ⇄ 「清朗工坊」（方案 A）。
 * 状态保存在本机 localStorage（navhub.visualStyle.v1），跨实例通过自定义事件实时同步，
 * 不新增顶栏按钮，收拢在「更多」菜单、外观弹窗与页脚内。
 */
export function VisualStyleToggle({
  className,
  variant = 'compact',
}: VisualStyleToggleProps) {
  const [style, setStyle] = React.useState<VisualStyleId>(DEFAULT_VISUAL_STYLE)

  React.useEffect(() => {
    setStyle(loadVisualStyle())
    const sync = (event: Event) => {
      const next = (event as CustomEvent<{ style?: VisualStyleId }>).detail?.style
      if (next === 'atelier' || next === 'editorial') setStyle(next)
    }
    window.addEventListener(VISUAL_STYLE_CHANGED_EVENT, sync)
    return () => window.removeEventListener(VISUAL_STYLE_CHANGED_EVENT, sync)
  }, [])

  const handleSelect = (next: VisualStyleId) => {
    setStyle(setVisualStyle(next))
  }

  return (
    <div
      role="group"
      aria-label="切换界面视觉风格"
      data-visual-style-toggle=""
      className={cn(
        'inline-flex items-center border border-border-strong bg-background p-0.5',
        className,
      )}
    >
      {VISUAL_STYLE_ORDER.map((id) => {
        const meta = VISUAL_STYLE_META[id]
        const active = style === id
        return (
          <button
            key={id}
            type="button"
            data-style-option={id}
            aria-pressed={active}
            title={`${meta.label}：${meta.description}`}
            onClick={() => handleSelect(id)}
            className={cn(
              'min-h-7 px-2 text-[11px] font-semibold leading-none whitespace-nowrap transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              active
                ? 'bg-primary text-primary-foreground'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted',
            )}
          >
            {variant === 'full' ? meta.label : meta.shortLabel}
          </button>
        )
      })}
    </div>
  )
}
