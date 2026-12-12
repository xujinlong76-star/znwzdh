'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { cn } from '@/lib/utils'
import { formatAbsoluteTime, formatRelativeTime } from '@/lib/format-relative-time'
import type { NewsCardModel } from './news-feed'

/**
 * 快讯条目卡片（设计规范 docs/design/quick-news-column-visual-spec-2026-12-04.md §二）。
 *
 * 解剖：来源 — 标题 — 摘要 — 时间 — 标签。壳与触达沿用 site-card 的
 * 「兄弟节点覆盖层」模型：整卡可点由一层 absolute inset-0 的 Link 承担，
 * 正文包在 relative z-10 pointer-events-none 里——所以卡内有链接时，
 * 点卡面不会和正文抢命中，键盘焦点环落在唯一那个 Link 上。
 *
 * 骨架期不取数、不带状态：所有输入来自 props（见 news-feed.ts 的视图模型）。
 */
export interface NewsItemCardProps {
  item: NewsCardModel
  /** 关联站点名（可选）：让覆盖层链路的可读名是「站点名」而不是复述标题 */
  siteName?: string | null
  /** 相对时间的基准（测试可注入固定 now，避免用真实时钟做断言） */
  now?: number
  /** 首页首屏紧凑态：单行摘要与精简内边距，降低首屏占高 */
  compact?: boolean
  className?: string
}

export function NewsItemCard({ item, siteName, now, compact = false, className }: NewsItemCardProps) {
  // 相对时间依赖当前时刻：渲染期读 Date.now() 会被 Next 预渲染拒绝（unstable value）。
  // 未注入 now 时首帧（SSR/预渲染）显绝对时间，挂载后再切相对时间；注入 now（测试）保持确定性。
  const [mountedNow, setMountedNow] = useState<number | undefined>(now)
  useEffect(() => {
    if (now == null) setMountedNow(Date.now())
  }, [now])
  const publishedLabel =
    mountedNow != null ? formatRelativeTime(item.publishedAt, mountedNow) : formatAbsoluteTime(item.publishedAt)
  const publishedTitle = formatAbsoluteTime(item.publishedAt)
  const overlayLabel = item.siteHref
    ? `查看关联站点：${siteName ?? item.title}`
    : null
  const visibleTags = compact ? item.tags.slice(0, 2) : item.tags

  return (
    <article
      data-news-card={item.id}
      className={cn(
        'relative rounded-xl border border-border bg-card transition-colors hover:border-primary/35',
        compact ? 'p-2.5' : 'p-4',
        className,
      )}
    >
      {item.siteHref && overlayLabel ? (
        <Link
          href={item.siteHref}
          aria-label={overlayLabel}
          className="absolute inset-0 z-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        />
      ) : null}

      <div className={cn('flex flex-col', compact ? 'gap-0.5' : 'gap-1', item.siteHref ? 'relative z-10 pointer-events-none' : undefined)}>
        <div className="flex items-start justify-between gap-2">
          <span className="min-w-0 truncate text-[11px] font-medium text-muted-foreground">
            {item.sourceLabel ?? '本站快讯'}
          </span>
          <time
            dateTime={new Date(item.publishedAt).toISOString()}
            title={publishedTitle}
            className="shrink-0 font-mono text-[10px] text-muted-foreground"
          >
            {publishedLabel}
          </time>
        </div>

        <h3 className={cn('font-semibold text-foreground line-clamp-1', compact ? 'text-xs' : 'text-sm')}>
          {item.title}
        </h3>

        {item.summary ? (
          <p className={cn('text-xs text-muted-foreground', compact ? 'line-clamp-1' : 'line-clamp-2')}>
            {item.summary}
          </p>
        ) : null}

        {visibleTags.length > 0 ? (
          <ul className="mt-1 flex flex-wrap gap-1" aria-label="标签">
            {visibleTags.map((tag) => (
              <li key={tag} className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {tag}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </article>
  )
}
