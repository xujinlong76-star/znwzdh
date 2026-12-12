// news-panel.tsx
'use client'

import { useMemo, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { DEFAULT_NEWS_TABS, NewsTabStrip } from './news-tab-strip'
import { NewsStream } from './news-stream'
import { toNewsCardModels, type NewsCardModel } from './news-feed'
import type { NewsItemDto } from '@/types/news'

/**
 * 快讯面板（SPEC-NEWS-PILOT-2026-12-04 §3/§7）：tab 条 + 内容区。
 *
 * 三个 tab 共用同一份 `/api/news` 数据（随首页 60s ISR，不另发请求）：
 *   - latest   最新收录：按 API 顺序（publishedAt DESC, id ASC）原样展示；
 *   - editor   编辑精选：`derivedFrom === null` 的人工撰写条目
 *              （C 管道派生内容带 derivedFrom 标记，见 SPEC §5）；
 *   - trending 标签趋势：按条目首个标签的全局出现频次降序，同频按发布时间降序。
 *
 * 空态/降级/骨架统一交给 NewsStream 的状态机（AC-C3/C4），本组件不另写一套：
 * 降级时 tab 仍在，内容区如实说明且**不渲染任何条目**（不拿旧数据冒充成功）。
 */
export interface NewsPanelProps {
  /** GET /api/news 的 items；null = 中枢不可达（降级，AC-C4） */
  rawItems: readonly NewsItemDto[] | null
  /** 是否降级：中枢不可达（hubGet 返回 null）或 API 自报 degraded */
  degraded: boolean
  /** 初始选中 tab（默认 latest；测试与深链可注入） */
  initialTab?: string
  /**
   * 首屏取数中（AC §7 loading）：面板在数据到达前可先渲染骨架。
   * 首页数据随 RSC 一起下发，不会经过这个态；客户端二次取数/预览壳按需传 true。
   */
  loading?: boolean
  /** 空态出口（默认搜索入口，DESIGN-SYSTEM §3：空态要给出去处而不是死胡同） */
  emptyHref?: string
  /** 相对时间基准（测试可注入固定 now，避免用真实时钟做断言） */
  now?: number
  /** 首屏折叠展示条数上限（首页传 3，避免 20 条快讯把站点卡片压出首屏） */
  maxCollapsed?: number
  /** 首页紧凑网格样式 */
  compact?: boolean
  className?: string
}

/** 取条目在「首个标签频次」排序里的权重；无标签记 0。 */
function leadTagCount(counts: ReadonlyMap<string, number>, tags: readonly string[] | null | undefined): number {
  const lead = tags?.[0]
  return lead ? counts.get(lead) ?? 0 : 0
}

export function NewsPanel({
  rawItems,
  degraded,
  initialTab = DEFAULT_NEWS_TABS[0]?.id ?? 'latest',
  loading = false,
  emptyHref = '/search',
  now,
  maxCollapsed,
  compact = false,
  className,
}: NewsPanelProps) {
  const [activeTab, setActiveTab] = useState(initialTab)
  const [expanded, setExpanded] = useState(false)

  const latest = useMemo<NewsCardModel[]>(
    () => (rawItems ? toNewsCardModels(rawItems) : []),
    [rawItems],
  )

  // 编辑精选：人工撰写（A 管道 derived_from=NULL）；派生内容不进「精选」。
  const editor = useMemo<NewsCardModel[]>(
    () => (rawItems ? toNewsCardModels(rawItems.filter((item) => item.derivedFrom === null)) : []),
    [rawItems],
  )

  // 标签趋势：频次按全部条目统计（不是只在当前 tab 内），同频按发布时间降序。
  const trending = useMemo<NewsCardModel[]>(() => {
    if (!rawItems || rawItems.length === 0) return []
    const counts = new Map<string, number>()
    for (const item of rawItems) {
      for (const tag of item.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    const ranked = rawItems
      .slice()
      .sort(
        (a, b) =>
          leadTagCount(counts, b.tags) - leadTagCount(counts, a.tags) ||
          b.publishedAt - a.publishedAt,
      )
    return toNewsCardModels(ranked)
  }, [rawItems])

  const activeItems =
    activeTab === 'editor' ? editor : activeTab === 'trending' ? trending : latest
  const canToggleExpand =
    !loading &&
    !degraded &&
    typeof maxCollapsed === 'number' &&
    maxCollapsed > 0 &&
    activeItems.length > maxCollapsed

  return (
    <div className={className} data-news-panel>
      <div className="mb-1.5 flex items-center justify-between gap-2 border-b border-border pb-1.5">
        <NewsTabStrip
          tabs={DEFAULT_NEWS_TABS}
          activeId={activeTab}
          onSelect={(next) => {
            setActiveTab(next)
            setExpanded(false)
          }}
          className="border-b-0 pb-0"
        />
        {canToggleExpand ? (
          <button
            type="button"
            onClick={() => setExpanded((prev) => !prev)}
            aria-expanded={expanded}
            aria-controls="news-stream-panel"
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
          >
            <span>{expanded ? '收起快讯' : `展开全部 ${activeItems.length} 条`}</span>
            {expanded ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        ) : null}
      </div>
      <NewsStream
        state={
          // loading 最高：首屏取数期间先给骨架，不能先按「空/降级」下结论。
          loading
            ? { status: 'loading' }
            : degraded
              ? { status: 'degraded' }
              : { status: 'ready', items: activeItems }
        }
        emptyHref={emptyHref}
        now={now}
        maxCollapsed={maxCollapsed}
        expanded={expanded}
        compact={compact}
      />
    </div>
  )
}
