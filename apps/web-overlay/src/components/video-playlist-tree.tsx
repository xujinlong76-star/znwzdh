'use client'

/**
 * 视频播放页的播放列表树（分类 → 子分类 → 视频）。
 *
 * 2026-11-09 A-2 第二步：从 video-player-page.tsx 原样搬出，纯搬家不改行为；
 * 展开状态仍由父组件持有（自动选中首个视频时要联动展开），这里只做展示与回调上抛。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { formatDuration } from '@/lib/video-format'
import { CheckCircle2, ChevronDown, ChevronRight, PlayCircle, Search, X } from 'lucide-react'
import type { NavigationCategory, NavigationItem, NavigationSubItem } from '@/types/navigation'

/** 播放列表索引条目（/api/videos?view=index）：只含展示所需字段、可选单集时长与 videoConfig 存在性标记。 */
export type PlaylistIndexItem = Pick<NavigationSubItem, 'id' | 'title' | 'enabled'> & {
  hasVideoConfig: boolean
  durationSec?: number
}
type PlaylistIndexSubCategory = Pick<NavigationCategory, 'id' | 'title' | 'enabled'> & { items?: PlaylistIndexItem[] }
export type PlaylistIndexCategory = Pick<NavigationItem, 'id' | 'title' | 'enabled'> & {
  items?: PlaylistIndexItem[]
  subCategories?: PlaylistIndexSubCategory[]
}
type TreeItem = NavigationSubItem | PlaylistIndexItem
type TreeCategory = NavigationItem | PlaylistIndexCategory

// 判断播放列表条目是否带可播视频配置
function itemHasVideo(item: TreeItem): boolean {
  return 'hasVideoConfig' in item ? item.hasVideoConfig : !!item.videoConfig
}

function itemDurationSec(item: TreeItem): number | undefined {
  if ('durationSec' in item && typeof item.durationSec === 'number' && item.durationSec > 0) {
    return item.durationSec
  }
  if ('videoConfig' in item && typeof item.videoConfig?.durationSec === 'number' && item.videoConfig.durationSec > 0) {
    return item.videoConfig.durationSec
  }
  return undefined
}

interface VideoPlaylistTreeProps {
  navigationItems: TreeCategory[]
  selectedVideo: NavigationSubItem | null
  onSelectVideo: (video: TreeItem) => void
  expandedCategories: Set<string>
  onToggleCategory: (categoryId: string) => void
  expandedSubCategories: Set<string>
  onToggleSubCategory: (subCategoryId: string) => void
  /** 各视频观看进度百分比映射（0–100），用于目录条目展示已看状态与进度条 */
  progressMap?: Record<string, number>
  /** 是否显示顶部即时搜索框（默认开启） */
  searchable?: boolean
}

/**
 * 视频播放列表树：分类、子分类与视频条目的可折叠列表，支持即时检索、单集时长与观看进度追踪。
 */
export function VideoPlaylistTree({
  navigationItems,
  selectedVideo,
  onSelectVideo,
  expandedCategories,
  onToggleCategory,
  expandedSubCategories,
  onToggleSubCategory,
  progressMap,
  searchable = true,
}: VideoPlaylistTreeProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const activeItemRef = useRef<HTMLButtonElement | null>(null)
  const normalizedQuery = searchQuery.trim().toLowerCase()

  // 当前播放项切换时平滑滚动至视口可见区
  useEffect(() => {
    if (!selectedVideo?.id || normalizedQuery) return
    activeItemRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [selectedVideo?.id, normalizedQuery])

  // 搜索态：扁平匹配所有启用的视频条目（支持按标题或分类名检索）
  const searchMatches = useMemo(() => {
    if (!normalizedQuery) return []
    const hits: Array<{ item: TreeItem; groupTitle: string }> = []
    for (const cat of navigationItems) {
      if (cat.enabled === false) continue
      const catMatch = cat.title.toLowerCase().includes(normalizedQuery)
      for (const it of cat.items || []) {
        if (it.enabled === false) continue
        if (catMatch || it.title.toLowerCase().includes(normalizedQuery)) {
          hits.push({ item: it, groupTitle: cat.title })
        }
      }
      for (const sub of cat.subCategories || []) {
        if (sub.enabled === false) continue
        const subMatch = catMatch || sub.title.toLowerCase().includes(normalizedQuery)
        for (const it of sub.items || []) {
          if (it.enabled === false) continue
          if (subMatch || it.title.toLowerCase().includes(normalizedQuery)) {
            hits.push({ item: it, groupTitle: `${cat.title} · ${sub.title}` })
          }
        }
      }
      if (hits.length >= 120) break
    }
    return hits.slice(0, 120)
  }, [navigationItems, normalizedQuery])

  // 渲染一条视频条目：无视频配置时置灰禁用，补齐单集时长与观看进度状态
  const renderVideoItem = (item: TreeItem, subtitle?: string) => {
    const isSelected = selectedVideo?.id === item.id
    const hasVideoConfig = itemHasVideo(item)
    const duration = itemDurationSec(item)
    const progress = progressMap?.[item.id] ?? 0
    const isCompleted = progress >= 90

    return (
      <button
        key={item.id}
        ref={isSelected ? activeItemRef : undefined}
        type="button"
        onClick={() => hasVideoConfig && onSelectVideo(item)}
        disabled={!hasVideoConfig}
        aria-current={isSelected ? 'true' : undefined}
        className={cn(
          "w-full text-left px-2.5 py-2 rounded-lg transition-all duration-150 flex flex-col gap-1",
          "hover:bg-accent/50",
          isSelected && "bg-primary/10 text-primary border-l-2 border-primary",
          !hasVideoConfig && "opacity-50 cursor-not-allowed"
        )}
      >
        <div className="flex items-start gap-2 min-w-0">
          {isCompleted ? (
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-success-foreground" aria-label="已看完" />
          ) : (
            <PlayCircle className={cn(
              "w-4 h-4 mt-0.5 shrink-0",
              isSelected ? "text-primary" : "text-muted-foreground"
            )} />
          )}
          <div className="min-w-0 flex-1">
            <span className="text-xs sm:text-[13px] leading-snug line-clamp-2 block">{item.title}</span>
            {(subtitle || duration || progress > 0) && (
              <div className="mt-1 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                <span className="truncate">{subtitle || (isCompleted ? '已看完' : progress > 0 ? `已看 ${Math.round(progress)}%` : '')}</span>
                {duration ? (
                  <span className="font-mono shrink-0 tabular-nums">{formatDuration(duration)}</span>
                ) : null}
              </div>
            )}
          </div>
        </div>
        {progress > 0 && progress < 90 && (
          <div className="w-full h-1 bg-muted rounded-full overflow-hidden pl-6">
            <div className="h-full bg-primary/80 rounded-full" style={{ width: `${Math.min(100, Math.max(4, progress))}%` }} />
          </div>        )}
      </button>
    )
  }

  // 渲染一个子分类：无可见视频条目时不渲染
  const renderSubCategory = (sub: NavigationCategory | PlaylistIndexSubCategory) => {
    const isExpanded = expandedSubCategories.has(sub.id)
    const videoItems = (sub.items || []).filter(item => item.enabled !== false)

    if (videoItems.length === 0) return null

    return (
      <div key={sub.id} className="ml-2">
        <button
          type="button"
          onClick={() => onToggleSubCategory(sub.id)}
          className="w-full flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground hover:text-foreground hover:bg-accent/30 rounded-md transition-colors"
        >
          {isExpanded ? (
            <ChevronDown className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0" />
          )}
          <span className="truncate text-left">{sub.title}</span>
          <span className="ml-auto text-[11px] font-mono text-muted-foreground shrink-0">{videoItems.length}</span>
        </button>
        {isExpanded && (
          <div className="ml-3 mt-1 space-y-0.5">
            {videoItems.map(item => renderVideoItem(item))}
          </div>
        )}
      </div>
    )
  }

  // 渲染一个分类：无视频时不渲染
  const renderCategory = (category: TreeCategory) => {
    const isExpanded = expandedCategories.has(category.id)
    const hasSubCategories = category.subCategories && category.subCategories.length > 0
    const directItems = (category.items || []).filter(item => item.enabled !== false)
    const totalItems = hasSubCategories
      ? category.subCategories!.reduce((sum, sub) => sum + (sub.items?.length || 0), 0)
      : directItems.length

    if (totalItems === 0) return null

    return (
      <div key={category.id} className="mb-1.5">
        <button
          type="button"
          onClick={() => onToggleCategory(category.id)}
          className="w-full flex items-center gap-2 px-2.5 py-2 text-sm font-medium hover:bg-accent/50 rounded-lg transition-colors"
        >
          {isExpanded ? (
            <ChevronDown className="w-4 h-4 text-primary shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 shrink-0" />
          )}
          <span className="truncate text-left">{category.title}</span>
          <span className="ml-auto text-[11px] font-mono text-muted-foreground bg-muted px-1.5 py-0.5 rounded-full shrink-0">
            {totalItems}
          </span>
        </button>
        {isExpanded && (
          <div className="mt-1 space-y-1">
            {hasSubCategories ? (
              category.subCategories!.map(sub => renderSubCategory(sub))
            ) : (
              <div className="ml-3 space-y-0.5">
                {directItems.map(item => renderVideoItem(item))}
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-2">
      {searchable && (
        <div className="sticky top-0 z-10 bg-muted/95 backdrop-blur pb-1.5">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索课程标题或分类..."
              aria-label="搜索课程目录"
              data-testid="playlist-search-input"
              className="w-full pl-8 pr-7 py-1.5 text-xs rounded-lg bg-background border border-border/60 focus:outline-none focus:ring-1 focus:ring-primary/50"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="清空目录搜索"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {normalizedQuery && (
            <p className="mt-1 px-0.5 text-[10px] text-muted-foreground">
              找到 {searchMatches.length}{searchMatches.length >= 120 ? '+' : ''} 条匹配课程
            </p>
          )}
        </div>
      )}

      {normalizedQuery ? (
        searchMatches.length === 0 ? (
          <p className="text-xs text-muted-foreground text-center py-8">未找到与「{searchQuery.trim()}」匹配的课程</p>
        ) : (
          <div className="space-y-1">
            {searchMatches.map(({ item, groupTitle }) => renderVideoItem(item, groupTitle))}
          </div>
        )
      ) : (
        navigationItems.map(category => renderCategory(category))
      )}
    </div>
  )
}
