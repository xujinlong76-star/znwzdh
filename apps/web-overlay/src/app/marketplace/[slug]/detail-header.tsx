'use client'

/**
 * 插件详情页头：面包屑返回、举报入口与降级提示。
 * 从 plugin-detail-view 壳抽出（壳瘦身守卫 <1150 行），静态导入保证首屏即见。
 */
import Link from 'next/link'
import { ArrowLeft, Flag } from 'lucide-react'
import { HubDegradedNotice } from '@/components/hub-degraded-notice'
import type { DegradeNotice } from '@/lib/degrade'

export function PluginDetailHeader({
  notice,
  onRetry,
  onReport,
}: {
  notice: DegradeNotice | null
  onRetry: () => void
  onReport: () => void
}) {
  return (
    <>
      {/* 面包屑与顶部返回 */}
      <div className="flex items-center justify-between">
        <Link
          href="/marketplace"
          className="inline-flex relative after:absolute after:-inset-y-3.5 after:-inset-x-1.5 after:content-[''] items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors px-2.5 py-1 rounded-md bg-background/60 hover:bg-background border border-border/60"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>返回插件列表</span>
        </Link>
        <button
          type="button"
          onClick={onReport}
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-pinned-foreground transition-colors px-2 py-1"
        >
          <Flag className="w-3.5 h-3.5" />
          <span>举报违规</span>
        </button>
      </div>

      {/* 降级提示 */}
      {notice && <HubDegradedNotice notice={notice} onRetry={onRetry} />}
    </>
  )
}
