'use client'

import { useState, useEffect, useRef } from 'react'
import Link from 'next/link'
import { Star, MonitorPlay, ChevronsUpDown } from 'lucide-react'
import { cn } from '@/lib/utils'
import { preferredScrollBehavior } from '@/lib/motion'
import { HorizontalScrollFade } from '@/components/horizontal-scroll-fade'

interface CategoryJumpItem {
  id: string
  title: string
  count?: number
  icon?: string
}

interface CategoryQuickJumpBarProps {
  categories: CategoryJumpItem[]
  hasQuickAccess?: boolean
  className?: string
  /** 全部分类折叠状态 */
  isAllCollapsed?: boolean
  /** 一键折叠/展开全部顶级类目 */
  onToggleAllCollapsed?: () => void
}

/**
 * 分类快速跳转条：横向 pill 列表，Scroll Spy 高亮当前可见分类，点击平滑滚动到对应区块。
 * @param categories 分类列表
 * @param hasQuickAccess 是否显示快捷入口
 * @param isAllCollapsed 是否全部折叠
 * @param onToggleAllCollapsed 切换全部折叠回调
 * @returns 快速跳转条
 */
export function CategoryQuickJumpBar({
  categories,
  hasQuickAccess = true,
  className,
  isAllCollapsed,
  onToggleAllCollapsed,
}: CategoryQuickJumpBarProps) {
  const [activeId, setActiveId] = useState<string>('')
  const [headroomHidden, setHeadroomHidden] = useState(false)
  const scrollContainerRef = useRef<HTMLDivElement>(null)

  // 2026-12-13 细则 #4（Headroom 模式）：平板/中屏下滑时自动隐藏横向分类条、微幅上滑立刻重现，把垂直视口全留给卡片
  useEffect(() => {
    if (typeof window === 'undefined') return
    let lastY = window.scrollY
    let ticking = false
    const onScroll = () => {
      if (ticking) return
      ticking = true
      requestAnimationFrame(() => {
        ticking = false
        const y = window.scrollY
        const delta = y - lastY
        if (y <= 80) {
          setHeadroomHidden(false)
        } else if (delta > 10 && y > 120) {
          setHeadroomHidden(true)
        } else if (delta < -6) {
          setHeadroomHidden(false)
        }
        lastY = y
      })
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  // 监听可视区域内的分类区块 (Scroll Spy)
  useEffect(() => {
    if (typeof window === 'undefined' || !('IntersectionObserver' in window)) return

    const categoryElements = categories
      .map(c => document.getElementById(c.id))
      .filter((el): el is HTMLElement => el !== null)

    if (categoryElements.length === 0) return

    const observer = new IntersectionObserver(
      (entries) => {
        // 找到当前相交比例最高的或者离顶部最近的元素
        const visible = entries
          .filter(e => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)

        if (visible.length > 0) {
          const currentId = visible[0].target.id
          setActiveId(currentId)

          // 保持激活的 Pill 在横向可视区内
          const pill = document.getElementById(`pill-${currentId}`)
          if (pill && scrollContainerRef.current) {
            const container = scrollContainerRef.current
            const pillLeft = pill.offsetLeft
            const pillRight = pillLeft + pill.offsetWidth
            if (pillLeft < container.scrollLeft + 40) {
              container.scrollTo({ left: Math.max(0, pillLeft - 40), behavior: 'smooth' })
            } else if (pillRight > container.scrollLeft + container.clientWidth - 40) {
              container.scrollTo({ left: pillRight - container.clientWidth + 40, behavior: 'smooth' })
            }
          }
        }
      },
      {
        rootMargin: '-80px 0px -60% 0px',
        threshold: [0.1, 0.5, 0.8]
      }
    )

    categoryElements.forEach(el => observer.observe(el))

    return () => {
      categoryElements.forEach(el => observer.unobserve(el))
      observer.disconnect()
    }
  }, [categories])

  // 跳到指定分类区块：先发懒挂载事件，再按吸顶栏偏移平滑滚动，700ms 内标记为程序滚动
  const scrollToId = (id: string) => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('lazy-mount-target', { detail: { sectionId: id } }))
      ;(window as unknown as { __navhub_programmatic_scroll?: boolean }).__navhub_programmatic_scroll = true
      setTimeout(() => {
        if (typeof window !== 'undefined') {
          ;(window as unknown as { __navhub_programmatic_scroll?: boolean }).__navhub_programmatic_scroll = false
        }
      }, 700)
    }
    const element = document.getElementById(id)
    if (element) {
      const topOffset = 110 // 吸顶栏高度缓冲
      const elementPosition = element.getBoundingClientRect().top
      const offsetPosition = elementPosition + window.pageYOffset - topOffset

      window.scrollTo({
        top: offsetPosition,
        behavior: preferredScrollBehavior()
      })
      setActiveId(id)
    }
  }

  if (categories.length === 0) return null

  return (
    <nav
      aria-label="分类快捷直达"
      data-headroom-hidden={headroomHidden ? 'true' : 'false'}
      className={cn(
        "sticky top-14 z-20 bg-background/90 dark:bg-background/85 backdrop-blur-md border-b border-border/40 py-1.5 px-3 sm:px-6 shadow-2xs transition-transform duration-200 will-change-transform",
        headroomHidden && "-translate-y-full opacity-0 pointer-events-none",
        className
      )}
    >
      <div className="relative flex items-center max-w-7xl mx-auto">
        {/* 横向滚动列表：边界检测、渐隐遮罩、滚轮横滚与箭头统一由
            HorizontalScrollFade 负责；ScrollSpy 仍用 scrollContainerRef
            把激活 Pill 滚回可视区（ref 经组件透传到滚动容器）。 */}
        <HorizontalScrollFade
          ref={scrollContainerRef}
          className="min-w-0 flex-1"
          scrollClassName="flex items-center gap-1.5 scroll-smooth py-0.5 px-1 w-full"
          prevAriaLabel="向左滚动分类"
          nextAriaLabel="向右滚动分类"
        >
          {onToggleAllCollapsed && (
            <button
              type="button"
              onClick={onToggleAllCollapsed}
              className={cn(
                "shrink-0 inline-flex min-h-11 items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border transition-all duration-150 mr-1",
                isAllCollapsed
                  ? "bg-primary/10 border-primary/30 text-primary hover:bg-primary/20"
                  : "bg-muted/40 border-border/50 text-muted-foreground hover:text-foreground hover:bg-muted/70"
              )}
              title={isAllCollapsed ? "展开全部类目" : "折叠全部类目"}
              aria-label={isAllCollapsed ? "展开全部类目" : "折叠全部类目"}
            >
              <ChevronsUpDown className="h-3 w-3" />
              {/* 首屏瘦身（2026-11-25）：文字标签只在 ≥sm 出现；<sm 仅图标（有 title/aria-label），
                  省出的宽度留给分类芯片——「折叠全部」是低频操作，不该占移动端一整颗胶囊。 */}
              <span className="hidden sm:inline">{isAllCollapsed ? "展开全部" : "折叠全部"}</span>
            </button>
          )}

          {hasQuickAccess && (
            <button
              type="button"
              id="pill-quick-access"
              onClick={() => scrollToId('quick-access-tray')}
              className={cn(
                "shrink-0 inline-flex min-h-11 items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border transition-all duration-150",
                activeId === 'quick-access-tray'
                  ? "bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-400 font-semibold"
                  : "bg-muted/40 border-border/50 text-muted-foreground hover:text-foreground hover:bg-muted/70"
              )}
            >
              <Star className="h-3 w-3 fill-amber-500 text-amber-500" />
              <span>常用</span>
            </button>
          )}

          {categories.map((cat) => {
            if (cat.count !== undefined && cat.count === 0) return null
            const isActive = activeId === cat.id
            return (
              <button
                key={cat.id}
                id={`pill-${cat.id}`}
                type="button"
                onClick={() => scrollToId(cat.id)}
                // 桌面端（lg+，左侧栏在场）隐藏分类芯片：与侧栏逐项重复是四层导航冗余的第三层；
                // 移动端没有侧栏，芯片仍是唯一的分类直达入口，保持原样。
                className={cn(
                  "shrink-0 inline-flex min-h-11 items-center gap-1 px-2.5 py-1 rounded-full text-xs transition-all duration-150 border lg:hidden",
                  isActive
                    ? "bg-primary text-primary-foreground border-primary font-medium shadow-2xs scale-102"
                    : "bg-muted/40 border-border/40 text-muted-foreground hover:text-foreground hover:border-border hover:bg-muted/70"
                )}
              >
                <span>{cat.title}</span>
                {cat.count !== undefined && cat.count > 0 && (
                  <span
                    className={cn(
                      "text-[10px] px-1 py-0.2 rounded-full font-mono",
                      isActive
                        ? "bg-black/15 text-primary-foreground"
                        : "bg-background/80 text-muted-foreground"
                    )}
                  >
                    {cat.count}
                  </span>
                )}
              </button>
            )
          })}

          {/* 直达技术视频 */}
          <Link
            href="/videos"
            className="shrink-0 inline-flex min-h-11 items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-400 hover:bg-rose-500/20 transition-all duration-150 ml-1"
          >
            <MonitorPlay className="h-3 w-3" />
            <span>精选视频</span>
            <span className="text-[10px] px-1 rounded-full bg-rose-500/20">6k+</span>
          </Link>
        </HorizontalScrollFade>
      </div>
    </nav>
  )
}
