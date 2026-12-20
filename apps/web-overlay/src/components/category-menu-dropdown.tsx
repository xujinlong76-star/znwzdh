'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { ChevronDown, Check } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface CategoryMenuItem {
  id: string
  label: string
  count?: number
  group?: string
}

interface CategoryMenuDropdownProps {
  items: readonly CategoryMenuItem[]
  activeId?: string | null
  onSelect: (id: string) => void
  /** 按钮显示文案，默认「全部」 */
  triggerLabel?: string
  /** 无障碍标签 */
  ariaLabel?: string
  /** 菜单面板顶部说明标题 */
  panelTitle?: string
  /** 菜单面板右侧附加操作（如「查看全部」） */
  className?: string
  /** DIY 编辑态等场景隐藏 */
  hidden?: boolean
}

/**
 * 菜单栏方案 A：右端固定「全部 ▾」下拉面板。
 * - 平铺（可分组）展示全部条目：名称 + 真实计数，当前项高亮；
 * - 键盘可达：ArrowUp/Down/Home/End 漫游，Enter/Space 选择，Escape 关闭并归还焦点；
 * - 点击面板外部自动关闭；触发器与条目均为 >=44px 触控目标（防误触）；
 * - 右缘固定、高 z-index（z-50）且自适应视口宽度，390px 下无横向溢出。
 */
export function CategoryMenuDropdown({
  items,
  activeId,
  onSelect,
  triggerLabel = '全部',
  ariaLabel = '展开全部菜单',
  panelTitle = '全部选项',
  className,
  hidden = false,
}: CategoryMenuDropdownProps) {
  const [open, setOpen] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const panelId = useId()

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  // 打开后聚焦当前激活项（若无则聚焦第一项），便于纯键盘直接操作
  useEffect(() => {
    if (!open) return
    const activeIdx = Math.max(0, items.findIndex((it) => it.id === activeId))
    const timer = window.requestAnimationFrame(() => {
      itemRefs.current[activeIdx]?.focus()
    })
    return () => window.cancelAnimationFrame(timer)
  }, [open, activeId, items])

  if (hidden || items.length === 0) return null

  const groups: Array<{ title: string | null; entries: Array<{ item: CategoryMenuItem; flatIndex: number }> }> = []
  const groupIndex = new Map<string, number>()
  items.forEach((item, flatIndex) => {
    const key = item.group ?? ''
    if (!groupIndex.has(key)) {
      groupIndex.set(key, groups.length)
      groups.push({ title: item.group ?? null, entries: [] })
    }
    groups[groupIndex.get(key)!].entries.push({ item, flatIndex })
  })

  const handlePanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const total = items.length
    if (total === 0) return
    const current = itemRefs.current.findIndex((el) => el === document.activeElement)
    let next = -1
    if (e.key === 'ArrowDown') next = (current + 1) % total
    else if (e.key === 'ArrowUp') next = (current - 1 + total) % total
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = total - 1
    if (next >= 0) {
      e.preventDefault()
      itemRefs.current[next]?.focus()
    }
  }

  return (
    <div ref={containerRef} className={cn('relative shrink-0', className)}>
      <button
        ref={triggerRef}
        type="button"
        data-category-menu-trigger=""
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={ariaLabel}
        onClick={() => setOpen((v) => !v)}
        className={cn(
          'inline-flex min-h-11 items-center gap-1 whitespace-nowrap rounded-none border border-border-strong bg-secondary px-3 text-xs font-semibold text-foreground transition-colors hover:bg-accent cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          open && 'bg-primary text-primary-foreground border-primary hover:bg-primary/90',
        )}
      >
        <span>{triggerLabel}</span>
        <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 transition-transform duration-150', open && 'rotate-180')} aria-hidden />
      </button>

      {open ? (
        <div
          id={panelId}
          role="menu"
          data-category-menu-panel=""
          aria-label={panelTitle}
          onKeyDown={handlePanelKeyDown}
          className="absolute right-0 top-[calc(100%+6px)] z-50 flex w-[min(24rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-none border border-border-strong bg-popover text-popover-foreground shadow-xl"
        >
          <div className="shrink-0 flex items-center justify-between border-b border-border bg-popover px-3 py-2">
            <span className="text-xs font-bold text-foreground">{panelTitle}</span>
            <span className="text-xs font-mono tabular-nums text-muted-foreground">{items.length} 项</span>
          </div>

          {/* 固定整数行可视窗（2026-12-20 Muse 终审：每行固定 h-11=44px、gap-1=4px，
              8px 顶距 + 24px 组标题 + 7*44 + 6*4 = 364px，静息态恰好露出完整 7 行、0px 裁切第 8 行）。 */}
          <div
            data-category-menu-scroll=""
            className="h-[364px] max-h-[calc(60vh-84px)] min-h-[220px] overflow-y-auto overscroll-contain px-2.5 pt-2 pb-0 space-y-2 scroll-pb-2"
          >
            {groups.map((grp, grpIdx) => (
              <div key={grp.title ?? '__all__'} className={grpIdx === groups.length - 1 ? 'pb-2' : undefined}>
                {grp.title ? (
                  <div className="flex h-6 items-center px-1 pb-1 text-xs font-semibold text-muted-foreground">{grp.title}</div>
                ) : null}
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                  {grp.entries.map(({ item, flatIndex }) => {
                    const isActive = activeId === item.id
                    return (
                      <button
                        key={item.id}
                        ref={(el) => {
                          itemRefs.current[flatIndex] = el
                        }}
                        type="button"
                        role="menuitem"
                        aria-current={isActive ? 'true' : undefined}
                        onClick={() => {
                          onSelect(item.id)
                          setOpen(false)
                          triggerRef.current?.focus()
                        }}
                        className={cn(
                          'flex h-11 w-full items-center justify-between gap-2 rounded-none border px-2.5 text-left text-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          isActive
                            ? 'border-primary bg-primary text-primary-foreground font-semibold'
                            : 'border-border bg-background text-foreground hover:border-primary hover:bg-accent',
                        )}
                      >
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          {isActive ? <Check className="h-3.5 w-3.5 shrink-0" aria-hidden /> : null}
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.count !== undefined ? (
                          <span
                            className={cn(
                              'shrink-0 text-xs font-mono tabular-nums',
                              isActive ? 'text-primary-foreground' : 'text-muted-foreground',
                            )}
                          >
                            {item.count}
                          </span>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
          {items.length > 7 ? (
            <div className="shrink-0 flex items-center justify-between border-t border-border bg-secondary px-3 py-1.5 text-[11px] text-muted-foreground">
              <span>可上下滚动查看全部</span>
              <span className="font-mono tabular-nums text-foreground">共 {items.length} 项</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
