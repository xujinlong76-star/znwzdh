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
  const [openUpward, setOpenUpward] = useState(false)
  const [maxScrollHeight, setMaxScrollHeight] = useState<number>(316)
  const [isScrollable, setIsScrollable] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<Map<number, HTMLButtonElement | null>>(new Map())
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
      itemRefs.current.get(activeIdx)?.focus()
    })
    return () => window.cancelAnimationFrame(timer)
  }, [open, activeId, items])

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
  const groupCount = groups.length
  // 单组 6 整行 = 8(pt) + 24(组标) + 6*44 + 5*4 = 316px；
  // 多组（快速直达 1 行 + 全部分类 4 整行）= 8 + 24 + 44 + 8 + 24 + 4*44 + 3*4 = 296px，避免第 5 行在 316px 处被腰斩。
  const preferredMaxScrollH = groupCount > 1 ? 296 : 316

  // 打开时按视口上下余量动态限高与自动上翻，杜绝面板越出视口底边；并实时探测真实可滚态。
  useEffect(() => {
    if (hidden || items.length === 0 || !open) return
    const updateLayout = () => {
      const triggerRect = triggerRef.current?.getBoundingClientRect()
      if (triggerRect) {
        const spaceBelow = window.innerHeight - triggerRect.bottom - 16
        const spaceAbove = triggerRect.top - 16
        const flipUp = spaceBelow < 220 && spaceAbove > spaceBelow
        setOpenUpward(flipUp)
        const rawAvail = Math.min(preferredMaxScrollH, Math.floor((flipUp ? spaceAbove : spaceBelow) - 72))
        // 按整行（44px 项 + 4px 间距）向下取整，防止任意视口高度把最后一行腰斩
        const rowOffset = groupCount > 1 ? 108 : 32
        const snapped =
          rawAvail >= preferredMaxScrollH
            ? preferredMaxScrollH
            : rowOffset + Math.max(2, Math.floor((rawAvail - rowOffset + 4) / 48)) * 48 - 4
        setMaxScrollHeight(Math.max(140, Math.min(rawAvail, snapped)))
      } else {
        setOpenUpward(false)
        setMaxScrollHeight(preferredMaxScrollH)
      }
      const sc = scrollRef.current
      if (sc) {
        setIsScrollable(sc.scrollHeight > sc.clientHeight + 1)
      }
    }
    updateLayout()
    const raf = window.requestAnimationFrame(updateLayout)
    window.addEventListener('resize', updateLayout)
    return () => {
      window.cancelAnimationFrame(raf)
      window.removeEventListener('resize', updateLayout)
    }
  }, [hidden, items.length, open, preferredMaxScrollH, groupCount])

  if (hidden || items.length === 0) return null

  const handlePanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const total = items.length
    if (total === 0) return
    let current = -1
    for (let i = 0; i < total; i += 1) {
      if (itemRefs.current.get(i) === document.activeElement) {
        current = i
        break
      }
    }
    let next = -1
    if (e.key === 'ArrowDown') next = (current + 1) % total
    else if (e.key === 'ArrowUp') next = (current - 1 + total) % total
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = total - 1
    if (next >= 0) {
      e.preventDefault()
      itemRefs.current.get(next)?.focus()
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
          className={cn(
            'absolute right-0 z-50 flex w-[min(24rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-none border border-border-strong bg-popover text-popover-foreground shadow-xl',
            openUpward ? 'bottom-[calc(100%+6px)]' : 'top-[calc(100%+6px)]',
          )}
        >
          <div className="shrink-0 flex items-center justify-between border-b border-border bg-popover px-3 py-2">
            <span className="text-xs font-bold text-foreground">{panelTitle}</span>
            <span className="text-xs font-mono tabular-nums text-muted-foreground">{items.length} 项</span>
          </div>

          {/* 整数行上限 + 视口余量自适应限高（短列表自然收缩无大空白；滚动至底末行保留 8px 呼吸）。 */}
          <div
            ref={scrollRef}
            data-category-menu-scroll=""
            style={{ maxHeight: `${maxScrollHeight}px` }}
            className="overflow-y-auto overscroll-contain px-2.5 pt-2 pb-0 space-y-2 scroll-pb-2"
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
                          if (el) itemRefs.current.set(flatIndex, el)
                          else itemRefs.current.delete(flatIndex)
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
          {isScrollable ? (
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
