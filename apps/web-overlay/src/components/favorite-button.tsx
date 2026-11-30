'use client'

import { memo } from 'react'
import { Star } from 'lucide-react'
import {
  getFavoritesStorageBlocked,
  toggleFavoriteSite,
  useIsFavorite,
} from '@/hooks/useFavorites'
import { toast } from '@/components/ui/use-toast'

interface FavoriteButtonProps {
  site: { siteId: string; title: string; href: string; icon?: string; description?: string }
  className?: string
  /**
   * 卡片内的星标参与「整卡一个 Tab 停留点」的复合控件模型：
   * 由卡片操作区的方向键导航聚焦，因此传 -1 退出 Tab 序列。
   * 独立使用（搜索结果、详情页）时不传，保持原生可聚焦。
   */
  tabIndex?: number
  /** 标记为卡片操作项，供操作区 ←/→ 导航查询 */
  cardAction?: boolean
}

/**
 * 站点卡片上的收藏星标（React.memo + 细粒度单站布尔订阅）：
 * 收藏任意站点仅重渲染这 1 枚按钮，不触发首页数百张卡片联级重渲染。
 */
export const FavoriteButton = memo(function FavoriteButton({
  site,
  className,
  tabIndex,
  cardAction,
}: FavoriteButtonProps) {
  const faved = useIsFavorite(site.siteId)

  return (
    <button
      tabIndex={tabIndex}
      data-card-action={cardAction ? '' : undefined}
      title={faved ? `取消收藏${site.title ? '：' + site.title : ''}` : `收藏${site.title ? '：' + site.title : ''}`}
      aria-label={faved ? `取消收藏${site.title ? '：' + site.title : ''}` : `收藏${site.title ? '：' + site.title : ''}`}
      className={
        (cardAction
          ? "relative inline-flex items-center justify-center h-6.5 w-6.5 rounded-full transition-colors hover:bg-accent after:absolute after:-inset-[9px] after:content-[''] "
          : 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg p-1.5 transition-colors hover:bg-muted ') +
        (className ?? '')
      }
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        const storageBlocked = getFavoritesStorageBlocked()
        if (storageBlocked) {
          toast({ title: '这一下没能保存', description: storageBlocked, variant: 'destructive' })
          return
        }
        const wasFaved = faved
        void toggleFavoriteSite(site).then((nowFaved) => {
          if (nowFaved === wasFaved) {
            toast({
              title: '这一下没能保存',
              description: getFavoritesStorageBlocked() ?? '浏览器本地存储写入失败，请检查存储空间或隐私设置后重试。',
              variant: 'destructive',
            })
            return
          }
          toast({
            title: nowFaved
              ? `已收藏${site.title ? '：' + site.title : ''}`
              : `已取消收藏${site.title ? '：' + site.title : ''}`,
          })
        })
      }}
    >
      <Star className={(cardAction ? 'w-3.5 h-3.5 ' : 'h-4 w-4 ') + (faved ? 'fill-yellow-400 text-yellow-400' : 'text-muted-foreground')} />
    </button>
  )
})
