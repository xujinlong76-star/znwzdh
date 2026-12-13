'use client'

/**
 * 视频播放页的播放列表树（分类 → 子分类 → 视频）。
 *
 * 2026-11-09 A-2 第二步：从 video-player-page.tsx 原样搬出，纯搬家不改行为；
 * 展开状态仍由父组件持有（自动选中首个视频时要联动展开），这里只做展示与回调上抛。
 */
import { cn } from '@/lib/utils'
import { ChevronDown, ChevronRight, PlayCircle } from 'lucide-react'
import type { NavigationCategory, NavigationItem, NavigationSubItem } from '@/types/navigation'

/** 播放列表索引条目（/api/videos?view=index）：只含展示所需字段与 videoConfig 存在性标记。 */
export type PlaylistIndexItem = Pick<NavigationSubItem, 'id' | 'title' | 'enabled'> & { hasVideoConfig: boolean }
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

interface VideoPlaylistTreeProps {
  navigationItems: TreeCategory[]
  selectedVideo: NavigationSubItem | null
  onSelectVideo: (video: TreeItem) => void
  expandedCategories: Set<string>
  onToggleCategory: (categoryId: string) => void
  expandedSubCategories: Set<string>
  onToggleSubCategory: (subCategoryId: string) => void
}

/**
 * 视频播放列表树：分类、子分类与视频条目的可折叠列表。
 * @param navigationItems 分类与条目
 * @param selectedVideo 当前选中视频
 * @param onSelectVideo 选中视频回调
 * @param expandedCategories 已展开分类
 * @param onToggleCategory 分类展开切换回调
 * @param expandedSubCategories 已展开子分类
 * @param onToggleSubCategory 子分类展开切换回调
 * @returns 播放列表树
 */
export function VideoPlaylistTree({
  navigationItems,
  selectedVideo,
  onSelectVideo,
  expandedCategories,
  onToggleCategory,
  expandedSubCategories,
  onToggleSubCategory,
}: VideoPlaylistTreeProps) {
  // 渲染一条视频条目：无视频配置时置灰禁用
  const renderVideoItem = (item: TreeItem) => {
    const isSelected = selectedVideo?.id === item.id
    const hasVideoConfig = itemHasVideo(item)

    return (
      <button
        key={item.id}
        onClick={() => hasVideoConfig && onSelectVideo(item)}
        disabled={!hasVideoConfig}
        aria-current={isSelected ? 'true' : undefined}
        className={cn(
          "w-full text-left px-3 py-2 rounded-lg transition-all duration-200 flex items-start gap-2",
          "hover:bg-accent/50",
          isSelected && "bg-primary/10 text-primary border-l-2 border-primary",
          !hasVideoConfig && "opacity-50 cursor-not-allowed"
        )}
      >
        <PlayCircle className={cn(
          "w-4 h-4 mt-0.5 flex-shrink-0",
          isSelected ? "text-primary" : "text-muted-foreground"
        )} />
        <span className="text-sm line-clamp-2">{item.title}</span>
        {isSelected && (
          <span className="ml-auto shrink-0 rounded-full bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary">
            正在播放
          </span>
        )}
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
          onClick={() => onToggleSubCategory(sub.id)}
          className="w-full flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground hover:text-foreground hover:bg-accent/30 rounded-md transition-colors"
        >
          {isExpanded ? (
            <ChevronDown className="w-4 h-4" />
          ) : (
            <ChevronRight className="w-4 h-4" />
          )}
          <span>{sub.title}</span>
          <span className="ml-auto text-xs text-muted-foreground">{videoItems.length}</span>
        </button>
        {isExpanded && (
          <div className="ml-4 mt-1 space-y-0.5">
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
      <div key={category.id} className="mb-2">
        <button
          onClick={() => onToggleCategory(category.id)}
          className="w-full flex items-center gap-2 px-3 py-2 font-medium hover:bg-accent/50 rounded-lg transition-colors"
        >
          {isExpanded ? (
            <ChevronDown className="w-5 h-5 text-primary" />
          ) : (
            <ChevronRight className="w-5 h-5" />
          )}
          <span>{category.title}</span>
          <span className="ml-auto text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded-full">
            {totalItems}
          </span>
        </button>
        {isExpanded && (
          <div className="mt-1 space-y-1">
            {hasSubCategories ? (
              category.subCategories!.map(sub => renderSubCategory(sub))
            ) : (
              <div className="ml-4 space-y-0.5">
                {directItems.map(item => renderVideoItem(item))}
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  return <>{navigationItems.map(category => renderCategory(category))}</>
}
