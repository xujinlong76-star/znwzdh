'use client'

/**
 * 详情页官网子站快捷入口（2026-12-24 谷歌88样板 + 百度13同步，九类分类导航与悬停/点按说明弹窗）。
 *
 * 类型决定骨架（h2 文案/分组词表/默认态）、数据决定密度（Top 条长按知名度
 * 集中度 8–16）、使用情况决定分类与排序。两态单 DOM：甲「知名 Top 条」与乙「分组
 * 卡片墙」是同一份链接的两种排布（CSS order + 视觉收起），不重复输出链接；
 * 折叠不用 display:none 藏链接，链接与描述全量进 SSR HTML。
 * 分类胶囊条只做定位导航，绝不过滤或隐藏其他分组；小站（S 档 ≤6）保留分组标题分类。
 * 悬停/聚焦/移动端触摸点按共用单个说明弹窗（SSR 零重复链接、零假评分徽标）。
 * 无子站链接时整区不渲染，小站零影响。
 */

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ExternalLink, LayoutGrid, X } from 'lucide-react'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { safeHref } from '@/lib/safe-url'
import { cn } from '@/lib/utils'
import {
  directSubLinks,
  groupSubLinks,
  resolveSubLinkIcon,
  resolveSubLinkTemplate,
  sortSubLinks,
  subLinkCategoryPills,
  subLinksDensityTier,
  subLinkProxyIconUrl,
  subLinksTopCount,
  subLinkTemplateDefaultExpanded,
  SUB_LINK_TEMPLATE_TITLES,
  type SiteSubLink,
  type SiteSubLinkTemplate,
} from '@/lib/site-sub-links'

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

function updateScrollFade(el: HTMLElement | null): void {
  if (!el) return
  const hasOverflow = el.scrollWidth > el.clientWidth + 2
  el.dataset.fadeLeft = hasOverflow && el.scrollLeft > 2 ? 'true' : 'false'
  el.dataset.fadeRight =
    hasOverflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 2 ? 'true' : 'false'
}

const VISUALLY_COLLAPSED = 'sl-c'
const POPOVER_ID = 'sl-detail-popover'
const POPOVER_MAX_WIDTH = 300
const VIEWPORT_MARGIN = 12

interface ActivePopup {
  link: SiteSubLink
  group: string
  mode: 'popover' | 'sheet'
  top: number
  left: number
  placement: 'top' | 'bottom'
}

function computePopoverPosition(
  rect: DOMRect,
  containerRect?: DOMRect | null,
): { top: number; left: number; placement: 'top' | 'bottom' } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1366
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768
  const minLeft = Math.max(VIEWPORT_MARGIN, containerRect ? containerRect.left : VIEWPORT_MARGIN)
  const maxRight = Math.min(vw - VIEWPORT_MARGIN, containerRect ? containerRect.right : vw - VIEWPORT_MARGIN)
  const width = Math.min(POPOVER_MAX_WIDTH, Math.max(220, maxRight - minLeft))
  // 靠近容器右缘时改为与卡片右缘对齐，防止最右列弹窗向右突出主容器边界
  const desiredLeft = rect.left + width <= maxRight ? rect.left : rect.right - width
  const left = Math.max(minLeft, Math.min(desiredLeft, maxRight - width))
  const estimatedHeight = 200
  const spaceBelow = vh - rect.bottom
  const placeBelow = spaceBelow >= estimatedHeight || rect.top < estimatedHeight
  const top = placeBelow
    ? Math.min(rect.bottom + 8, vh - VIEWPORT_MARGIN - 120)
    : Math.max(VIEWPORT_MARGIN, rect.top - 8)
  return { top, left, placement: placeBelow ? 'bottom' : 'top' }
}

export function SiteSubLinks({
  siteId,
  siteTitle,
  siteUrl,
  actions,
  excludeUrls,
  externalRel,
  template,
  categoryTitle,
  tags,
  defaultExpanded,
}: {
  /** 收录站 id：子站出站点击上报与最近访问记录的归属（缺失则不上报，不编造） */
  siteId?: string | null
  siteTitle: string
  siteUrl?: string | null
  actions?: SiteSubLink[]
  /** 与分类卡等区块重复的外部 URL（可选，传入时去重展示） */
  excludeUrls?: readonly string[]
  externalRel: string
  /** 数据显式指定的站点类型模板（人工标）；缺省按分类/标签/形态自动匹配 */
  template?: SiteSubLinkTemplate | string | null
  categoryTitle?: string | null
  tags?: readonly string[]
  /** 覆盖模板默认展开态（选型对照用） */
  defaultExpanded?: boolean
}) {
  const links = sortSubLinks(directSubLinks(actions, { selfUrl: siteUrl, excludeUrls }))
  const resolvedTemplate = resolveSubLinkTemplate({ template, categoryTitle, tags, siteUrl, links })
  const groups = groupSubLinks(links, resolvedTemplate)
  const tier = subLinksDensityTier(links.length)
  const foldableGroups = groups.length >= 5 && tier === 'L'
  const showCategoryNav = groups.length >= 2 && tier !== 'S'
  const pills = subLinkCategoryPills(groups)

  const [expanded, setExpanded] = useState(
    defaultExpanded ?? subLinkTemplateDefaultExpanded(resolvedTemplate),
  )
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(
    () => new Set(groups.slice(0, foldableGroups ? 2 : groups.length).map((g) => g.group)),
  )
  const [touchedGroups, setTouchedGroups] = useState<ReadonlySet<string>>(new Set())
  const [activeGroup, setActiveGroup] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [brokenIcons, setBrokenIcons] = useState<ReadonlySet<string>>(new Set())
  const [popup, setPopup] = useState<ActivePopup | null>(null)

  const sectionRef = useRef<HTMLElement | null>(null)
  const navRef = useRef<HTMLElement | null>(null)
  const wallRef = useRef<HTMLDivElement | null>(null)
  const openTimerRef = useRef<number | null>(null)
  const closeTimerRef = useRef<number | null>(null)
  const pendingScrollSlugRef = useRef<string | null>(null)
  const lastPointerTypeRef = useRef<string>('mouse')
  const sheetRef = useRef<HTMLDivElement | null>(null)
  const sheetTriggerRef = useRef<HTMLElement | null>(null)

  const clearTimers = () => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }

  useEffect(() => {
    return () => clearTimers()
  }, [])

  // 移动端（<=639px）CSS .sl-mc 默认折叠第 2 组防首屏过长；水合后同步 openGroups
  // 与 aria-expanded/箭头符号，避免出现「▾ 却 0 张卡片」且首击收起（需点两次才能展开）。
  const secondGroupName = foldableGroups ? groups[1]?.group : undefined
  useEffect(() => {
    if (!secondGroupName || typeof window === 'undefined') return
    if (!window.matchMedia?.('(max-width: 639px)').matches) return
    setOpenGroups((prev) => {
      if (!prev.has(secondGroupName)) return prev
      const next = new Set(prev)
      next.delete(secondGroupName)
      return next
    })
  }, [secondGroupName])

  useEffect(() => {
    if (!popup) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        clearTimers()
        setPopup(null)
      }
    }
    const onScroll = () => {
      if (popup.mode === 'popover') {
        clearTimers()
        setPopup(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('scroll', onScroll, { passive: true, capture: true })
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [popup])

  // aria-modal sheet 焦点管理 + 背景滚动锁定：打开移入对话框、锁定 body 滚动、
  // Tab 陷阱在 sheet 内循环（含焦点落 body 情形）、关闭后恢复滚动并归还触发卡片焦点。
  useEffect(() => {
    if (popup?.mode !== 'sheet') return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    sheetRef.current?.focus()
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const root = sheetRef.current
      if (!root) return
      const focusables = Array.from(
        root.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      )
      if (focusables.length === 0) {
        e.preventDefault()
        return
      }
      const first = focusables[0]!
      const last = focusables[focusables.length - 1]!
      const active = document.activeElement
      if (!root.contains(active)) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      } else if (e.shiftKey && (active === first || active === root)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && active === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = prevOverflow
      sheetTriggerRef.current?.focus()
    }
  }, [popup])

  // 移动端横滑提示：实时维护左右渐隐 data 属性（展开成网格或滑到底时自动取消，不裁焦点环）。
  useEffect(() => {
    const sync = () => {
      updateScrollFade(navRef.current)
      updateScrollFade(wallRef.current)
    }
    sync()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null
    if (ro) {
      if (navRef.current) ro.observe(navRef.current)
      if (wallRef.current) ro.observe(wallRef.current)
    }
    window.addEventListener('resize', sync)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', sync)
    }
  }, [expanded, links.length, showCategoryNav])

  useEffect(() => {
    if (!pendingScrollSlugRef.current || !expanded) return
    const slug = pendingScrollSlugRef.current
    pendingScrollSlugRef.current = null
    window.requestAnimationFrame(() => {
      document.getElementById(slug)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }, [expanded, openGroups])

  if (links.length === 0) return null

  const topCount = subLinksTopCount(links)
  const topIds = new Set(links.slice(0, topCount).map((l) => l.id))
  const rankOf = new Map(links.map((l, i) => [l.id, i]))
  const collapsible = links.length > topCount
  const title = SUB_LINK_TEMPLATE_TITLES[resolvedTemplate]
  const q = tier === 'L' && expanded ? query.trim().toLowerCase() : ''

  const toggleGroup = (group: string) => {
    setTouchedGroups((prev) => new Set(prev).add(group))
    setOpenGroups((prev) => {
      const next = new Set(prev)
      if (next.has(group)) next.delete(group)
      else next.add(group)
      return next
    })
  }

  /** 分类胶囊只做定位导航：展开态切换 + 打开目标组 + 滚动到位，绝不过滤隐藏其他组 */
  const navigateToCategory = (group: string, slug: string) => {
    setActiveGroup(group)
    setQuery('')
    setPopup(null)
    if (foldableGroups) {
      setTouchedGroups((prev) => new Set(prev).add(group))
      setOpenGroups((prev) => {
        if (prev.has(group)) return prev
        const next = new Set(prev)
        next.add(group)
        return next
      })
    }
    if (!expanded) {
      pendingScrollSlugRef.current = slug
      setExpanded(true)
      return
    }
    window.requestAnimationFrame(() => {
      document.getElementById(slug)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }

  const scheduleOpenPopover = (el: HTMLElement, link: SiteSubLink, group: string, immediate: boolean) => {
    clearTimers()
    const open = () => {
      const pos = computePopoverPosition(
        el.getBoundingClientRect(),
        sectionRef.current?.getBoundingClientRect(),
      )
      setPopup({ link, group, mode: 'popover', ...pos })
    }
    if (immediate) open()
    else openTimerRef.current = window.setTimeout(open, 120)
  }

  const scheduleClosePopover = () => {
    if (popup?.mode === 'sheet') return
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
    closeTimerRef.current = window.setTimeout(() => {
      setPopup((prev) => (prev?.mode === 'popover' ? null : prev))
    }, 120)
  }

  const handleCardPointerEnter = (e: PointerEvent<HTMLAnchorElement>, link: SiteSubLink, group: string) => {
    if (e.pointerType === 'touch') return
    scheduleOpenPopover(e.currentTarget, link, group, false)
  }

  const handleCardPointerLeave = (e: PointerEvent<HTMLAnchorElement>) => {
    if (e.pointerType === 'touch') return
    scheduleClosePopover()
  }

  const handleCardPointerDown = (e: PointerEvent<HTMLAnchorElement>) => {
    lastPointerTypeRef.current = e.pointerType || 'mouse'
  }

  const handleCardClick = (e: React.MouseEvent<HTMLAnchorElement>, link: SiteSubLink, group: string) => {
    const isCoarseTouch =
      lastPointerTypeRef.current === 'touch' ||
      (typeof window !== 'undefined' && window.matchMedia?.('(hover: none) and (pointer: coarse)').matches)
    if (!isCoarseTouch) return
    e.preventDefault()
    sheetTriggerRef.current = e.currentTarget
    clearTimers()
    setPopup({ link, group, mode: 'sheet', top: 0, left: 0, placement: 'bottom' })
  }

  const iconSrcFor = (link: SiteSubLink): string => {
    if (brokenIcons.has(link.id)) return subLinkProxyIconUrl(link.urlTemplate)
    return resolveSubLinkIcon(link)
  }

  const handleIconError = (link: SiteSubLink) => {
    const resolved = resolveSubLinkIcon(link)
    if (resolved.startsWith('/brand-icons/') && !brokenIcons.has(link.id)) {
      setBrokenIcons((prev) => new Set(prev).add(link.id))
    }
  }

  let sequence = 0

  return (
    <section
      ref={sectionRef}
      aria-label={`${siteTitle} ${title}`}
      data-sub-links
      data-sub-links-template={resolvedTemplate}
      data-sub-links-state={expanded ? 'wall' : 'top'}
      className="space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-bold text-foreground sm:text-base">
          <LayoutGrid className="h-4 w-4 text-primary" />
          <span>{title}</span>
        </h2>
        <span className="font-mono text-xs text-muted-foreground">
          共 {links.length} 个 · 按使用排序
        </span>
      </div>

      {showCategoryNav && (
        <nav
          ref={navRef}
          aria-label="子站分类导航"
          data-sub-links-nav
          onScroll={(e) => updateScrollFade(e.currentTarget)}
          className="sl-nav"
        >
          {pills.map((pill) => (
            <button
              key={pill.slug}
              type="button"
              data-sub-links-pill={pill.group}
              data-count={pill.count}
              aria-current={activeGroup === pill.group ? 'location' : undefined}
              onClick={() => navigateToCategory(pill.group, pill.slug)}
              className={cn('sl-pill', activeGroup === pill.group && 'sl-pill-active')}
            >
              {`${pill.group} ${pill.count}`}
            </button>
          ))}
        </nav>
      )}

      {tier === 'L' && expanded && (
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`速搜 ${links.length} 个子站（名称/说明/域名）`}
          aria-label="速搜子站"
          className="min-h-11 w-full border border-border/70 bg-card px-3 py-2 text-sm pointer-coarse:text-base any-pointer-coarse:text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        />
      )}

      <div
        ref={wallRef}
        data-sub-links-wall
        onScroll={(e) => updateScrollFade(e.currentTarget)}
        className={cn(
          'relative',
          expanded ? 'sl-wall' : 'sl-top',
        )}
      >
        {groups.map((group, groupIndex) => {
          const groupSlug = pills[groupIndex]?.slug ?? `sl-group-${groupIndex}`
          // 搜索只是临时视图：标题与卡片共用命中集合，不改用户的展开和触碰记录。
          const matches = q ? new Set(group.links.filter(link => matchesSubLink(link, group.group, q))) : null
          const groupOpen = matches ? matches.size > 0 : openGroups.has(group.group)
          const headerHidden = !expanded || matches?.size === 0
          const heading = matches
            ? `${group.group} · 匹配 ${matches.size} 个`
            : `${group.group} ${group.links.length} 个`
          const headerOrder = sequence++
          return [
            <h3
              key={`h-${group.group}`}
              id={groupSlug}
              aria-hidden={headerHidden || undefined}
              style={{ order: expanded ? headerOrder : 9999 } as CSSProperties}
              className={cn(
                'sl-gh',
                groupIndex > 0 && 'mt-1.5',
                headerHidden && VISUALLY_COLLAPSED,
              )}
            >
              {foldableGroups ? (
                <button
                  type="button"
                  aria-expanded={groupOpen}
                  disabled={matches !== null}
                  tabIndex={headerHidden ? -1 : undefined}
                  onClick={matches ? undefined : () => toggleGroup(group.group)}
                  className={matches ? 'min-h-11 cursor-default text-foreground opacity-100' : 'sl-gb'}
                >
                  {matches ? heading : `${heading} ${groupOpen ? '▾' : '▸'}`}
                </button>
              ) : (
                heading
              )}
            </h3>,
            ...group.links.map((link) => {
              const cardOrder = sequence++
              const inTop = topIds.has(link.id)
              const visible = expanded ? (matches?.has(link) ?? groupOpen) : inTop
              const mobileCollapsed =
                expanded && !matches && groupIndex === 1 && foldableGroups && !touchedGroups.has(group.group)
              const isActive = popup?.link.id === link.id
              const cardClass = cn(
                !visible && VISUALLY_COLLAPSED,
                mobileCollapsed && 'sl-mc',
              )
              return (
                <SiteOutboundLink
                  key={link.id}
                  siteId={siteId}
                  href={safeHref(link.urlTemplate)}
                  title={link.label}
                  rel={externalRel}
                  dataHost={hostOf(link.urlTemplate)}
                  tabIndex={matches && !visible ? -1 : undefined}
                  ariaDescribedBy={isActive && popup?.mode === 'popover' ? POPOVER_ID : undefined}
                  style={(expanded || inTop ? { order: expanded ? cardOrder : rankOf.get(link.id) } : undefined) as CSSProperties}
                  className={cardClass || undefined}
                  onPointerEnter={(e) => handleCardPointerEnter(e, link, group.group)}
                  onPointerLeave={handleCardPointerLeave}
                  onPointerDown={handleCardPointerDown}
                  onClick={(e) => handleCardClick(e, link, group.group)}
                  onFocus={(e) => {
                    if (lastPointerTypeRef.current === 'touch') return
                    scheduleOpenPopover(e.currentTarget, link, group.group, true)
                  }}
                  onBlur={() => {
                    if (popup?.mode === 'popover') scheduleClosePopover()
                  }}
                >
                  <img
                    src={iconSrcFor(link)}
                    alt=""
                    loading="lazy"
                    onError={() => handleIconError(link)}
                  />
                  <b>{link.label}</b>
                  <small>{link.description}</small>
                </SiteOutboundLink>
              )
            }),
          ]
        })}
      </div>

      {collapsible && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className="flex min-h-11 w-full items-center justify-center gap-1.5 border border-border/70 bg-muted/30 px-4 py-2.5 text-sm font-semibold text-foreground transition-all hover:border-primary hover:bg-primary/5 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {expanded ? `收起，只看常用 Top ${topCount}` : `展开全部 ${links.length} 个`}
          <ChevronDown className={cn('h-4 w-4 transition-transform', expanded && 'rotate-180')} />
        </button>
      )}

      {popup &&
        typeof document !== 'undefined' &&
        popup.mode === 'popover' &&
        createPortal(
          <div
            id={POPOVER_ID}
            role="tooltip"
            data-sub-links-popover
            data-mode="popover"
            data-placement={popup.placement}
            style={{
              top: `${popup.top}px`,
              left: `${popup.left}px`,
              transform: popup.placement === 'top' ? 'translateY(-100%)' : undefined,
            }}
            className="sl-popover"
            onPointerEnter={clearTimers}
            onPointerLeave={scheduleClosePopover}
          >
            <div className="flex items-start gap-2.5">
              <img
                src={iconSrcFor(popup.link)}
                alt=""
                className="sl-popover-icon"
                onError={() => handleIconError(popup.link)}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <strong className="text-sm font-bold leading-snug text-popover-foreground">
                    {popup.link.label}
                  </strong>
                  <span className="border border-border/70 bg-muted/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                    {popup.group}
                  </span>
                </div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                  {hostOf(popup.link.urlTemplate)}
                </div>
              </div>
            </div>
            {popup.link.description && (
              <p className="mt-2.5 border-t border-border/60 pt-2 text-xs leading-relaxed text-popover-foreground">
                {popup.link.description}
              </p>
            )}
            {popup.link.usage && (
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                {popup.link.usage}
              </p>
            )}
            <div className="mt-2.5 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
              <span>点击卡片直达官网</span>
              <span>Esc 关闭</span>
            </div>
          </div>,
          document.body,
        )}

      {popup &&
        typeof document !== 'undefined' &&
        popup.mode === 'sheet' &&
        createPortal(
          <div
            className="sl-backdrop"
            onClick={() => setPopup(null)}
          >
            <div
              ref={sheetRef}
              id={POPOVER_ID}
              role="dialog"
              aria-modal="true"
              tabIndex={-1}
              aria-label={`${popup.link.label} 说明`}
              data-sub-links-popover
              data-mode="sheet"
              className="sl-sheet focus:outline-none"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-3">
                <img
                  src={iconSrcFor(popup.link)}
                  alt=""
                  className="sl-popover-icon"
                  onError={() => handleIconError(popup.link)}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <strong className="text-base font-bold leading-snug text-popover-foreground">
                      {popup.link.label}
                    </strong>
                    <span className="border border-border/70 bg-muted/70 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                      {popup.group}
                    </span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
                    {hostOf(popup.link.urlTemplate)}
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="关闭说明"
                  onClick={() => setPopup(null)}
                  className="flex h-9 w-9 shrink-0 items-center justify-center border border-border/70 text-muted-foreground hover:border-primary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              {popup.link.description && (
                <p className="mt-3 border-t border-border/60 pt-2.5 text-sm leading-relaxed text-popover-foreground">
                  {popup.link.description}
                </p>
              )}
              {popup.link.usage && (
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  {popup.link.usage}
                </p>
              )}
              <div className="mt-4 flex items-center gap-2">
                <SiteOutboundLink
                  siteId={siteId}
                  href={safeHref(popup.link.urlTemplate)}
                  title={popup.link.label}
                  rel={externalRel}
                  onClick={() => setPopup(null)}
                  className="flex min-h-11 flex-1 items-center justify-center gap-1.5 bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <span>前往官网</span>
                  <ExternalLink className="h-4 w-4" />
                </SiteOutboundLink>
                <button
                  type="button"
                  onClick={() => setPopup(null)}
                  className="flex min-h-11 items-center justify-center border border-border/70 px-4 py-2 text-sm font-medium text-foreground hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  关闭
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </section>
  )
}

function matchesSubLink(link: SiteSubLink, group: string, q: string): boolean {
  return `${link.label} ${link.description ?? ''} ${link.usage ?? ''} ${link.group ?? group} ${hostOf(link.urlTemplate)}`
    .toLowerCase()
    .includes(q)
}
