'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { NewsItemCard } from './news-item-card'
import type { NewsCardModel } from './news-feed'
import { formatRelativeTime } from '@/lib/format-relative-time'
import { splitNewsByFreshness } from './news-feed'
import { cn } from '@/lib/utils'

/**
 * 快讯内容区：骨架期的**状态机**（SPEC §3 AC-C3/C4、§7 状态规范）。
 *
 * 这里刻意不 fetch、不拿空清单冒充成功：调用方只传一个 state，三种出口可独立测。
 *   ready    → 有条目就渲染卡片；无条目显示「暂无快讯」，不显示 0 条计数（AC-C3）
 *   degraded → tab 仍在，内容区如实说明，不渲染任何条目（AC-C4）
 *   loading  → 骨架 + aria-busy（键盘/读屏不会被静默卡住）
 */
export type NewsStreamState =
  | { status: 'loading' }
  | { status: 'degraded'; message?: string }
  | { status: 'ready'; items: readonly NewsCardModel[] }

export interface NewsStreamProps {
  state: NewsStreamState
  /** 空态出口：默认回首页；调用方可传搜索入口 */
  emptyHref?: string
  now?: number
  /**
   * 折叠态首屏最大展示条数（缺省不截断，保持独立组件/既有单测完整渲染口径；
   * 首页传入 3，以横向紧凑网格呈现，避免 20 条快讯把站点卡片挤出首屏）。
   */
  maxCollapsed?: number
  /** 是否处于展开态（仅在 maxCollapsed 生效时控制是否展示全量条目） */
  expanded?: boolean
  /** 首页紧凑排版开关 */
  compact?: boolean
  className?: string
}

export function NewsStream({
  state,
  emptyHref = '/',
  now,
  maxCollapsed,
  expanded = false,
  compact = false,
  className,
}: NewsStreamProps) {
  const busy = state.status === 'loading'

  return (
    <div
      id="news-stream-panel"
      role="tabpanel"
      aria-label="快讯列表"
      aria-busy={busy || undefined}
      data-news-state={state.status}
      className={cn(compact ? 'space-y-2' : 'space-y-3', className)}
    >
      {state.status === 'loading' ? (
        <>
          <span className="sr-only">快讯加载中</span>
          <div className={compact ? 'grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3' : 'space-y-3'}>
            {[0, 1, 2].map((i) => (
              <div key={i} className={cn('rounded-xl border border-border bg-card', compact ? 'p-2.5' : 'p-4')} aria-hidden="true">
                <div className="h-2.5 w-24 animate-pulse rounded bg-muted" />
                <div className="mt-2.5 h-3.5 w-2/3 animate-pulse rounded bg-muted" />
                <div className="mt-1.5 h-3 w-full animate-pulse rounded bg-muted" />
              </div>
            ))}
          </div>
        </>
      ) : null}

      {state.status === 'degraded' ? (
        <p
          role="status"
          className={cn(
            'rounded-xl border border-border bg-muted/40 text-xs text-muted-foreground',
            compact ? 'px-3 py-2' : 'p-4',
          )}
        >
          快讯暂时不可用{state.message ? `：${state.message}` : '（中枢未响应）'}。稍后会自动恢复；恢复后过期条目会单独标注，不会当作新鲜内容展示。
        </p>
      ) : null}

      {state.status === 'ready' && state.items.length === 0 ? (
        <div
          className={cn(
            'rounded-xl border border-dashed border-border bg-muted/20 text-center',
            compact ? 'flex items-center justify-center gap-3 px-4 py-2.5' : 'p-6',
          )}
        >
          <p className="text-xs sm:text-sm text-muted-foreground">暂无快讯</p>
          <Link
            href={emptyHref}
            className={cn(
              'inline-flex items-center px-3 text-xs text-primary hover:underline',
              compact ? 'min-h-8' : 'mt-2 min-h-11',
            )}
          >
            去搜索站点
          </Link>
        </div>
      ) : null}

      {state.status === 'ready' && state.items.length > 0 ? (
        <NewsStreamReady
          items={state.items}
          now={now}
          maxCollapsed={maxCollapsed}
          expanded={expanded}
          compact={compact}
        />
      ) : null}
    </div>
  )
}

/** ready 态：新鲜条目正常渲染；过期条目单独分区 + 顶部横幅，绝不混进新鲜流。 */
function NewsStreamReady({
  items,
  now,
  maxCollapsed,
  expanded,
  compact,
}: {
  items: readonly NewsCardModel[]
  now?: number
  maxCollapsed?: number
  expanded: boolean
  compact: boolean
}) {
  // 新鲜度依赖当前时刻：渲染期读 Date.now() 会被 Next 预渲染拒绝（unstable value）。
  // 未注入 now 时首帧先按原顺序渲染（卡片显绝对时间），挂载后再分区；注入 now（测试与服务端缓存快照）保持确定性。
  const [mountedNow, setMountedNow] = useState<number | undefined>(now)
  useEffect(() => {
    setMountedNow(now ?? Date.now())
  }, [now])

  const shouldSlice = typeof maxCollapsed === 'number' && maxCollapsed > 0 && !expanded
  const gridClass = compact
    ? 'grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3'
    : 'space-y-3'

  if (mountedNow == null) {
    const visibleItems = shouldSlice ? items.slice(0, maxCollapsed) : items
    return (
      <div className={gridClass}>
        {visibleItems.map((item) => (
          <NewsItemCard key={item.id} item={item} compact={compact} />
        ))}
      </div>
    )
  }

  const at = mountedNow
  const { fresh, stale } = splitNewsByFreshness(items, at)
  const visibleFresh = shouldSlice ? fresh.slice(0, maxCollapsed) : fresh
  const remainingSlots = shouldSlice ? Math.max(0, maxCollapsed - visibleFresh.length) : stale.length
  const visibleStale = shouldSlice ? stale.slice(0, remainingSlots) : stale
  const showStaleSection = visibleStale.length > 0

  return (
    <div className={compact ? 'space-y-2' : 'space-y-3'}>
      {stale.length > 0 ? (
        <p
          role="status"
          className={cn(
            'rounded-xl border border-border bg-muted/40 text-xs text-muted-foreground',
            compact ? 'px-3 py-1.5' : 'p-4',
          )}
        >
          {fresh.length === 0
            ? `快讯数据截至 ${formatRelativeTime(stale[0].publishedAt, at)}，未更新，下面是过期内容。`
            : `以下快讯已过期（最新一条为 ${formatRelativeTime(stale[0].publishedAt, at)}），单独列在下方。`}
        </p>
      ) : null}
      {visibleFresh.length > 0 ? (
        <div className={gridClass}>
          {visibleFresh.map((item) => (
            <NewsItemCard key={item.id} item={item} now={at} compact={compact} />
          ))}
        </div>
      ) : null}
      {showStaleSection ? (
        <div className={cn(gridClass, 'opacity-80')} aria-label="过期快讯">
          {visibleStale.map((item) => (
            <NewsItemCard key={item.id} item={item} now={at} compact={compact} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
