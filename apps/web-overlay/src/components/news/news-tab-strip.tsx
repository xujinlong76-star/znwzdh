'use client'

import { useRef, type KeyboardEvent } from 'react'
import { cn } from '@/lib/utils'

/**
 * 快讯 tab 条（设计规范 §一）。内容是「发现层」，不改动首页搜索/类目/卡片流主结构。
 *
 * a11y：roving tabindex + 左右/Home/End 键位；可见尺寸沿用 px-3 py-1.5 的紧凑
 * 口径，::after 向下扩 8px 热区（>=44px，触控目标不靠把视觉做肥）。
 */
export interface NewsTab {
  id: string
  label: string
}

export interface NewsTabStripProps {
  tabs: readonly NewsTab[]
  activeId: string
  onSelect?: (id: string) => void
  label?: string
  className?: string
}

export const DEFAULT_NEWS_TABS: readonly NewsTab[] = [
  { id: 'latest', label: '最新收录' },
  { id: 'editor', label: '编辑精选' },
  { id: 'trending', label: '标签趋势' },
]

export function NewsTabStrip({
  tabs,
  activeId,
  onSelect,
  label = '快讯栏目',
  className,
}: NewsTabStripProps) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])

  const focusAt = (index: number) => {
    const next = refs.current[index]
    if (next) next.focus()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let target = -1
    if (event.key === 'ArrowRight') target = (index + 1) % tabs.length
    else if (event.key === 'ArrowLeft') target = (index - 1 + tabs.length) % tabs.length
    else if (event.key === 'Home') target = 0
    else if (event.key === 'End') target = tabs.length - 1
    if (target < 0) return
    event.preventDefault()
    const tab = tabs[target]
    if (!tab) return
    onSelect?.(tab.id)
    focusAt(target)
  }

  return (
    <div
      role="tablist"
      aria-label={label}
      className={cn('flex gap-1 overflow-x-auto no-scrollbar border-b border-border pb-2', className)}
    >
      {tabs.map((tab, index) => {
        const active = tab.id === activeId
        return (
          <button
            key={tab.id}
            ref={(el) => { refs.current[index] = el }}
            type="button"
            role="tab"
            id={`news-tab-${tab.id}`}
            aria-selected={active}
            aria-controls="news-stream-panel"
            tabIndex={active ? 0 : -1}
            onClick={() => onSelect?.(tab.id)}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              "relative shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-xs transition-colors after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']",
              active
                ? 'bg-primary/10 text-primary font-medium'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {tab.label}
          </button>
        )
      })}
    </div>
  )
}
