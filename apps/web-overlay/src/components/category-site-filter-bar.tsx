'use client'

import { useEffect, useState, useTransition, useId } from 'react'
import { Search, X, MonitorPlay, ArrowRight, Layers, ChevronDown } from 'lucide-react'
import Link from 'next/link'
import { cn } from '@/lib/utils'
import { HorizontalScrollFade } from '@/components/horizontal-scroll-fade'
import { matchesSiteTag } from '@/lib/category-tag-match'
import { searchHref } from '@/lib/search-page'
import { useLocalSearchRecorder } from '@/lib/local-search-record'
import { useCategorySignalsState } from '@/components/category-card-trust-badges'

interface CategorySubcategoryOption {
  id: string
  title: string
  count: number
}

interface CategorySiteFilterBarProps {
  totalCount: number
  categoryName: string
  topTags?: [string, number][]
  /**
   * 分类的 URL 标识（slug）。用于把「全局搜索」链接到 /search?category=，
   * 那里是服务端检索、覆盖分页后的全部站点——本组件的即时筛选只作用于
   * 当前已渲染的这一页（DOM 过滤），两者必须区分，不能假装本地过滤是全量的。
   */
  categorySlug?: string | null
  /** 该分类在服务端的总站点数（子树聚合计数；取不到时退回本页条数，分支自动隐藏） */
  totalAcrossPages?: number | null
  /** 站点数未达独立索引页门槛的子分类，直接在页内提供切片筛选 */
  subcategories?: CategorySubcategoryOption[]
  /** 是否为短剧专区：空结果改导流至追剧/看剧场景而非技术视频库 */
  isDrama?: boolean
}

/**
 * 分类页站点筛选条：站内搜索、标签与子分类即时过滤，直接改 DOM 显隐。
 * 移动端默认折叠为横滑 pill 条，桌面端恒展开；查询词停手 800ms 记一次搜索历史。
 * @param totalCount 本页站点数（即时筛选只覆盖当前页；分类总数见 totalAcrossPages）
 * @param categoryName 分类名
 * @param topTags 热门标签
 * @param categorySlug 分类 slug
 * @param totalAcrossPages 跨页总数
 * @param subcategories 子分类列表
 * @param isDrama 是否剧集分类
 * @returns 筛选条
 */
export function CategorySiteFilterBar({
  totalCount,
  categoryName,
  topTags = [],
  categorySlug = null,
  totalAcrossPages = null,
  subcategories = [],
  isDrama = false,
}: CategorySiteFilterBarProps) {
  const { status: signalsStatus, retry: retrySignals } = useCategorySignalsState()
  const [query, setQuery] = useState('')
  const [selectedTag, setSelectedTag] = useState<string | null>(null)
  const [selectedSubcategoryId, setSelectedSubcategoryId] = useState<string | null>(null)
  const [trustedOnly, setTrustedOnly] = useState(false)
  const [matchedCount, setMatchedCount] = useState(totalCount)
  const trustedPending = trustedOnly && (signalsStatus === 'loading' || signalsStatus === 'idle')
  const trustedError = trustedOnly && signalsStatus === 'error'
  // 本页排序（服务端分页 60/页，前端只能排当前页，口径在控件旁明示）
  const [sortMode, setSortMode] = useState<'default' | 'trend' | 'visits'>('default')
  // 移动端（<640）筛选默认折叠为单行横滑 pill 条（同行设计 P0-2）：
  // 此前搜索框+全局检索出口+分区行+标签行在 390 纵向堆约 200px，分类页首屏 0 卡。
  // 折叠态保留全部快选 pill（横滑可达）与计数，展开钮展开全量筛选；桌面端恒展开。
  const [mobileExpanded, setMobileExpanded] = useState(false)
  // F3（2026-12-02）：同一 pill 只渲染一份。此前折叠条与展开区各渲染一份
  // 分区/标签按钮（一份 display:none），DOM 冗余且自动化定位会命中隐藏副本。
  // 现按断点条件渲染：移动端折叠态只渲染合并横滑条，桌面/展开态只渲染
  // 全量区两行。SSR/首帧 isMobile=false 渲染全量区（移动端由 hidden sm:block
  // 兜底防闪烁），水合后切换为折叠条；选中态在父组件状态里，切换不丢。
  const [isMobile, setIsMobile] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)')
    // 媒体查询变化时同步是否移动端
    const update = () => setIsMobile(mq.matches)
    update()
    mq.addEventListener('change', update)
    return () => mq.removeEventListener('change', update)
  }, [])
  const showCollapsedBar = isMobile && !mobileExpanded
  const showFullFilter = !isMobile || mobileExpanded
  const [, startTransition] = useTransition()
  const filterInputId = useId()
  // 页内即时筛选的查询也要进搜索历史（停手 800ms 记一次，计数取当前匹配数）
  useLocalSearchRecorder(query, matchedCount)

  // 按查询词、标签、子分类与真实信任依据过滤页面内站点卡片（直接改 DOM 显隐），并更新匹配数与空态
  const applyFilter = (
    newQuery: string,
    newTag: string | null,
    newSubcategoryId: string | null,
    newTrustedOnly: boolean = trustedOnly,
  ) => {
    const q = newQuery.trim().toLowerCase()
    const tag = newTag?.trim().toLowerCase() || null
    const subId = newSubcategoryId?.trim() || null

    startTransition(() => {
      const items = document.querySelectorAll<HTMLElement>('#category-sites-list > li[data-site-item]')
      let count = 0

      items.forEach((item) => {
        const title = item.getAttribute('data-title') || ''
        const desc = item.getAttribute('data-desc') || ''
        const url = item.getAttribute('data-url') || ''
        const tags = item.getAttribute('data-tags') || ''
        const categoryId = item.getAttribute('data-category-id') || ''

        const matchQuery = !q || title.includes(q) || desc.includes(q) || url.includes(q)
        // 标签按整词精确匹配：子串匹配会让「Java」命中「JavaScript」、
        // 「Go」命中「Google」，且与芯片上的精确计数对不上。
        const matchTag = !tag || matchesSiteTag(tags, tag)
        const matchSub = !subId || categoryId === subId
        // 时序保护：信号尚未就绪或取数失败时，不把「有信任依据」误判为 0 匹配清空列表
        const trustFilterEffective = newTrustedOnly && signalsStatus === 'ready'
        const matchTrusted = !trustFilterEffective || item.querySelector('[data-trust-badge]') !== null

        if (matchQuery && matchTag && matchSub && matchTrusted) {
          item.style.display = ''
          count++
        } else {
          item.style.display = 'none'
        }
      })

      setMatchedCount(count)
      // 筛选是本页 DOM 过滤，分页 nav 的 hasMore 是未筛选口径：筛选态
      // 仍显示「下一页」会把用户带到未筛选的第 2 页，语义断裂，隐藏之；
      // 重置筛选（q/tag/sub 全空）时恢复。
      const paginationEl = document.getElementById('category-pagination')
      if (paginationEl) {
        paginationEl.style.display = q || tag || subId || (newTrustedOnly && signalsStatus === 'ready') ? 'none' : ''
      }
      const emptyEl = document.getElementById('category-filter-empty')
      if (emptyEl) {
        emptyEl.style.display = count === 0 && !(newTrustedOnly && signalsStatus !== 'ready') ? 'block' : 'none'
      }
    })
  }

  // 当信号由 loading/idle 进入 ready 或 error 时，若用户已提前点击「有信任依据」，自动重筛对齐真实 DOM
  useEffect(() => {
    if (!trustedOnly) return
    if (signalsStatus === 'ready' || signalsStatus === 'error') {
      const raf = window.requestAnimationFrame(() => {
        applyFilter(query, selectedTag, selectedSubcategoryId, trustedOnly)
      })
      return () => window.cancelAnimationFrame(raf)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signalsStatus, trustedOnly])

  // 查询词变化时重筛
  const handleQueryChange = (val: string) => {
    setQuery(val)
    applyFilter(val, selectedTag, selectedSubcategoryId, trustedOnly)
  }

  // 点标签 pill 切换选中（再点取消），重筛
  const handleTagClick = (tag: string) => {
    const nextTag = selectedTag === tag ? null : tag
    setSelectedTag(nextTag)
    applyFilter(query, nextTag, selectedSubcategoryId, trustedOnly)
  }

  // 点子分类切换选中（再点取消），重筛
  const handleSubcategoryClick = (subId: string | null) => {
    const nextSub = selectedSubcategoryId === subId ? null : subId
    setSelectedSubcategoryId(nextSub)
    applyFilter(query, selectedTag, nextSub, trustedOnly)
  }

  // 仅看有真实信任依据（T1 稳定可达且未过期 / T3 T1..T5 多源排名）
  const handleTrustedToggle = () => {
    const next = !trustedOnly
    setTrustedOnly(next)
    applyFilter(query, selectedTag, selectedSubcategoryId, next)
  }

  // 清空查询词、标签、子分类与信任筛选并重筛
  const handleReset = () => {
    setQuery('')
    setSelectedTag(null)
    setSelectedSubcategoryId(null)
    setTrustedOnly(false)
    applyFilter('', null, null, false)
  }

  const isFiltering = Boolean(query || selectedTag || selectedSubcategoryId || trustedOnly)

  // 本页排序：按 li 上的 data-trend-score / data-visit-count / data-index
  // 做 DOM 重排（与筛选同机制）。全量排序需中枢 /api/search 加 sort 参数
  // 并走路径段（该路由不能读 searchParams），属跨层改动另单跟踪；此处
  // 先补本页排序并在控件 title 明示口径，不假装全量。
  const handleSortChange = (mode: 'default' | 'trend' | 'visits') => {
    setSortMode(mode)
    const list = document.getElementById('category-sites-list')
    if (!list) return
    const items = Array.from(list.querySelectorAll<HTMLElement>(':scope > li[data-site-item]'))
    const num = (el: HTMLElement, key: string) => {
      const v = Number(el.getAttribute(key))
      return Number.isFinite(v) ? v : 0
    }
    items.sort((a, b) => {
      if (mode === 'trend') {
        return num(b, 'data-trend-score') - num(a, 'data-trend-score') || num(a, 'data-index') - num(b, 'data-index')
      }
      if (mode === 'visits') {
        return num(b, 'data-visit-count') - num(a, 'data-visit-count') || num(a, 'data-index') - num(b, 'data-index')
      }
      return num(a, 'data-index') - num(b, 'data-index')
    })
    items.forEach((item) => list.appendChild(item))
  }

  // 分区/标签快选按钮抽成渲染函数：折叠条与展开态两行共用同一份按钮定义与选中态，
  // 不复制两套 JSX（复制会让两处选中样式迟早漂移）；F3 后两者条件渲染、同一时刻只挂一份。
  const renderSubcategoryButtons = () => (
    <>
      <button
        type="button"
        onClick={() => handleSubcategoryClick(null)}
        className={cn(
          'inline-flex min-h-11 sm:min-h-7 items-center px-2.5 py-1 rounded-none text-[11px] shrink-0 transition-colors cursor-pointer gap-1 border',
          selectedSubcategoryId === null
            ? 'bg-primary text-primary-foreground border-primary font-medium shadow-2xs'
            : 'bg-muted/40 text-muted-foreground hover:text-foreground border-border/60 hover:bg-muted',
        )}
      >
        <span>全部</span>
        <span
          className={cn(
            'text-[10px] font-mono tabular-nums',
            selectedSubcategoryId === null ? 'text-primary-foreground' : 'text-muted-foreground',
          )}
        >
          {totalCount}
        </span>
      </button>
      {subcategories.map((sub) => {
        const isSelected = selectedSubcategoryId === sub.id
        return (
          <button
            key={sub.id}
            type="button"
            onClick={() => handleSubcategoryClick(sub.id)}
            className={cn(
              'inline-flex min-h-11 sm:min-h-7 items-center px-2.5 py-1 rounded-none text-[11px] shrink-0 transition-colors cursor-pointer gap-1 border',
              isSelected
                ? 'bg-primary text-primary-foreground border-primary font-medium shadow-2xs'
                : 'bg-muted/40 text-muted-foreground hover:text-foreground border-border/60 hover:bg-muted',
            )}
          >
            <span>{sub.title}</span>
            <span
              className={cn(
                'text-[10px] font-mono tabular-nums',
                isSelected ? 'text-primary-foreground' : 'text-muted-foreground',
              )}
            >
              {sub.count}
            </span>
          </button>
        )
      })}
    </>
  )

  // 渲染热门标签按钮组（带计数与选中态）
  const renderTagButtons = () => (
    <>
      {topTags.map(([tag, count]) => {
        const isSelected = selectedTag === tag
        return (
          <button
            key={tag}
            type="button"
            onClick={() => handleTagClick(tag)}
            className={cn(
              'inline-flex min-h-11 items-center px-3 py-0.5 rounded-none text-[11px] shrink-0 transition-colors cursor-pointer gap-1 border',
              isSelected
                ? 'bg-primary text-primary-foreground border-primary font-medium shadow-2xs'
                : 'bg-muted/40 text-muted-foreground hover:text-foreground border-border/60 hover:bg-muted'
            )}
          >
            <span>#{tag}</span>
            <span className={cn('text-[10px] font-mono', isSelected ? 'text-primary-foreground' : 'text-muted-foreground')}>
              {count}
            </span>
          </button>
        )
      })}
    </>
  )

  const hasQuickPills = subcategories.length > 0 || topTags.length > 0

  return (
    <div data-visual-role="cat-filter" className="space-y-1.5 pt-0 pb-0.5 sm:space-y-1.5 sm:pt-0.5">
      {/* 搜索与统计栏 */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
        <div className="relative flex-1">
          <label htmlFor={filterInputId} className="sr-only">
            在「{categoryName}」分类中即时筛选站点
          </label>
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-muted-foreground pointer-events-none" />
          <input
            id={filterInputId}
            type="search"
            inputMode="search"
            enterKeyHint="search"
            autoCapitalize="off"
            autoCorrect="off"
            value={query}
            onChange={(e) => handleQueryChange(e.target.value)}
            placeholder={`在「${categoryName}」本页 ${totalCount} 个站点中筛选…`}
            className="w-full h-11 sm:h-9 pl-9 pr-8 text-base sm:text-xs rounded-none border border-border/80 bg-background/80 shadow-2xs placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary/40 focus:border-primary/50 transition-all [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => handleQueryChange('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 rounded-full hover:bg-muted text-muted-foreground hover:text-foreground cursor-pointer after:absolute after:-inset-3.5 after:content-['']"
              title="清除关键词"
              aria-label="清除关键词"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        {/* 数量指示与清除筛选（移动端折叠态并入下方单行条，省一行 ~30px 首屏高度） */}
        <div className={cn('flex items-center justify-between sm:justify-end gap-2 text-xs shrink-0 px-1', !mobileExpanded && 'max-sm:hidden')}>
          <span role="status" aria-live="polite" className="text-muted-foreground text-xs">
            本页显示 <span className="font-mono font-semibold text-foreground">{matchedCount}</span> / {totalCount} 个站点
          </span>
          <button
            type="button"
            onClick={handleTrustedToggle}
            aria-pressed={trustedOnly}
            aria-busy={trustedPending || undefined}
            className={cn(
              'inline-flex min-h-11 sm:min-h-8 pointer-coarse:min-h-11 shrink-0 items-center whitespace-nowrap rounded-none border px-2.5 sm:px-2 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              trustedOnly
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-border/70 bg-background/80 text-foreground hover:border-primary hover:text-primary',
            )}
            title="仅显示已具备真实存活或公开排名依据的站点"
          >
            {trustedPending ? '有信任依据（加载中…）' : '有信任依据'}
          </button>
          <label className="flex items-center gap-1 text-xs text-muted-foreground">
            <span className="sr-only">本页排序</span>
            <select
              value={sortMode}
              onChange={(e) => handleSortChange(e.target.value as 'default' | 'trend' | 'visits')}
              title="仅排当前这一页（服务端分页，全量排序另单跟踪）"
              aria-label="本页排序"
              className="h-11 sm:h-8 rounded-none border border-border/70 bg-background/80 px-1.5 text-base sm:text-xs text-foreground cursor-pointer"
            >
              <option value="default">站内综合</option>
              <option value="trend">趋势热度</option>
              <option value="visits">访问量</option>
            </select>
          </label>
          {isFiltering && (
            <button
              type="button"
              onClick={handleReset}
              className="text-xs text-primary hover:underline cursor-pointer font-medium ml-1"
            >
              重置筛选
            </button>
          )}
        </div>
      </div>

      {trustedPending ? (
        <div role="status" aria-live="polite" data-testid="trust-filter-loading" className="rounded-none border border-border/70 bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
          正在加载信任信号，就绪后自动筛选「有信任依据」站点…
        </div>
      ) : null}
      {trustedError ? (
        <div role="alert" data-testid="trust-filter-error" className="flex flex-wrap items-center justify-between gap-2 rounded-none border border-destructive/40 bg-destructive/15 px-3 py-1.5 text-xs text-destructive-text">
          <span>信任信号暂时取不到，已保留显示全部站点（不误判为空列表）。</span>
          <button
            type="button"
            onClick={retrySignals}
            className="inline-flex min-h-11 sm:min-h-7 items-center rounded-none border border-destructive/40 bg-background px-2.5 text-xs font-medium text-foreground hover:bg-muted cursor-pointer"
          >
            重试
          </button>
        </div>
      ) : null}
      {/* 移动端折叠态（P0-2）：单行横滑 pill 条（分区+标签快选合并横滑）+ 展开钮，高 ≤40px。
          无快选 pill 时只留展开钮（全局检索出口在展开态里，移动端不许够不着）。 */}
      {showCollapsedBar && (hasQuickPills || categorySlug) ? (
        <div className="flex items-center gap-2 sm:hidden">
          {hasQuickPills ? (
            <HorizontalScrollFade
              className="min-w-0 flex-1"
              scrollClassName="flex items-center gap-1.5 text-xs"
              ariaLabel="筛选快选"
              showArrows={false}
            >
              {subcategories.length > 0 ? renderSubcategoryButtons() : null}
              {topTags.length > 0 ? renderTagButtons() : null}
            </HorizontalScrollFade>
          ) : null}
          <span className="ml-auto shrink-0 pl-1 font-mono tabular-nums text-[11px] text-muted-foreground" aria-label={`本页显示 ${matchedCount} / ${totalCount} 个站点`}>
            {matchedCount}/{totalCount}
          </span>
          {isFiltering && (
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex min-h-11 items-center px-1 shrink-0 text-[11px] text-primary hover:underline cursor-pointer font-medium"
            >
              重置
            </button>
          )}
          <button
            type="button"
            onClick={() => setMobileExpanded(true)}
            aria-expanded={false}
            className="inline-flex min-h-11 sm:min-h-0 shrink-0 items-center gap-0.5 rounded-none border border-border/60 bg-muted/40 px-3 sm:px-2 py-1 text-xs sm:text-[11px] font-medium text-foreground transition-colors hover:bg-muted cursor-pointer"
          >
            筛选
            <ChevronDown className="h-3 w-3" aria-hidden />
          </button>
        </div>
      ) : null}

      {/* 全量筛选区：桌面恒显；移动端仅展开态渲染（F3 条件渲染，折叠态不进 DOM；
          SSR 首帧 isMobile=false 时移动端靠 hidden sm:block 兜底防闪烁） */}
      {showFullFilter ? (
      <div className={cn('space-y-2 sm:space-y-3', mobileExpanded ? 'block' : 'hidden sm:block')}>
      {/* 全局检索出口：本地即时筛选只覆盖当前页，跨分页必须走服务端 /search。
          不写清楚这一点，用户在大分类里搜不到第二页的站点会以为「本站没有」。 */}
      {categorySlug ? (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-none border border-dashed border-border/70 bg-muted/20 px-3 py-2 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5 min-w-0">
            <Layers className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden />
            <span className="truncate">
              上方即时筛选仅覆盖<span className="font-medium text-foreground">当前这一页</span>的 {totalCount} 个站点
              {totalAcrossPages && totalAcrossPages > totalCount
                ? `；本分类共 ${totalAcrossPages} 个，跨页请用全局检索`
                : ''}
              。
            </span>
          </span>
          <Link
            href={searchHref({ q: query.trim(), category: categorySlug })}
            className="inline-flex items-center gap-1 shrink-0 rounded-none border border-primary/30 bg-primary/10 px-2.5 py-1 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20"
          >
            {query.trim() ? `在全部「${categoryName}」站点中搜索「${query.trim()}」` : `在全部「${categoryName}」站点中检索`}
            <ArrowRight className="w-3 h-3" aria-hidden />
          </Link>
        </div>
      ) : null}

      {/* 根分类内子切片快选（不跳转到独立薄页，页内实时过滤） */}
      {subcategories.length > 0 && (
        <HorizontalScrollFade
          scrollClassName="flex items-center gap-1.5 pb-0.5 text-xs"
          ariaLabel="分区筛选"
          showArrows={false}
        >
          <span className="text-[11px] text-muted-foreground shrink-0">分区筛选:</span>
          {renderSubcategoryButtons()}
        </HorizontalScrollFade>
      )}

      {/* 热门标签快选 */}
      {topTags.length > 0 && (
        <HorizontalScrollFade
          scrollClassName="flex items-center gap-1.5 pb-0.5 text-xs"
          ariaLabel="标签精选"
          showArrows={false}
        >
          <span className="text-[11px] text-muted-foreground shrink-0">标签精选:</span>
          {renderTagButtons()}
        </HorizontalScrollFade>
      )}

      {mobileExpanded ? (
        <button
          type="button"
          onClick={() => setMobileExpanded(false)}
          aria-expanded={true}
          className="inline-flex min-h-11 items-center gap-0.5 rounded-none border border-border/60 bg-muted/40 px-3 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted cursor-pointer sm:hidden"
        >
          收起筛选
          <ChevronDown className="h-3 w-3 rotate-180" aria-hidden />
        </button>
      ) : null}
      </div>
      ) : null}

      {/* 筛选零结果动态提示区（初始由 DOM 隐藏） */}
      <div
        id="category-filter-empty"
        style={{ display: 'none' }}
        className="p-6 rounded-none border border-dashed border-border/80 bg-muted/20 text-center space-y-3"
      >
        <p className="text-xs text-muted-foreground">
          在「{categoryName}」当前页未找到与「{query || selectedTag || (trustedOnly ? '有信任依据' : '')}」匹配的站点
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
          {query && (
            <Link
              href={`/search?q=${encodeURIComponent(query)}`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-none border border-border/70 bg-background text-xs font-medium text-foreground hover:bg-muted transition-colors"
            >
              <Search className="w-3.5 h-3.5 text-primary" />
              <span>全站搜索「{query}」</span>
            </Link>
          )}
          {isDrama ? (
            <Link
              href="/scenes/watch-drama"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-none bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition-colors shadow-2xs"
            >
              <MonitorPlay className="w-3.5 h-3.5" />
              <span>去追剧场景页找平台</span>
              <ArrowRight className="w-3 h-3" />
            </Link>
          ) : (
            <Link
              href={`/videos?q=${encodeURIComponent(query || categoryName)}`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-none bg-primary text-primary-foreground text-xs font-medium hover:bg-primary/90 transition-colors shadow-2xs"
            >
              <MonitorPlay className="w-3.5 h-3.5" />
              <span>在技术视频库搜索相关教程</span>
              <ArrowRight className="w-3 h-3" />
            </Link>
          )}
          <button
            type="button"
            onClick={handleReset}
            className="px-3 py-1.5 rounded-none border border-border/70 text-xs text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
          >
            清除当前筛选
          </button>
        </div>
      </div>
    </div>
  )
}
