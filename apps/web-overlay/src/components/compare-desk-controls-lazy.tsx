'use client'

/**
 * A4 决策对比台交互控件懒加载壳（dynamic + ssr:false），
 * 确保搜索/复制/托盘联动 JS 不进 /compare/desk 首屏 SSR 关键路径。
 */
import dynamic from 'next/dynamic'
import type { CompareDeskSuggestion } from '@/lib/compare-desk-refs'

const CompareDeskControlsInner = dynamic(
  () => import('@/components/compare-desk-controls').then((m) => m.CompareDeskControls),
  {
    ssr: false,
    loading: () => (
      <div className="rounded-xl border border-border/70 bg-card p-4 text-xs text-muted-foreground">
        正在加载选站与分享控件…
      </div>
    ),
  },
)

export function CompareDeskControlsLazy({
  activeRefs,
  activeIds = [],
  activeSlugs = [],
  activeTitles,
  suggestions,
  validationMessage,
}: {
  activeRefs: string[]
  activeIds?: string[]
  activeSlugs?: string[]
  activeTitles: Record<string, string>
  suggestions: CompareDeskSuggestion[]
  validationMessage: string | null
}) {
  return (
    <CompareDeskControlsInner
      activeRefs={activeRefs}
      activeIds={activeIds}
      activeSlugs={activeSlugs}
      activeTitles={activeTitles}
      suggestions={suggestions}
      validationMessage={validationMessage}
    />
  )
}
