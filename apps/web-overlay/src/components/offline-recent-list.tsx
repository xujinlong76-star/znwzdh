"use client"

import { useEffect, useState } from "react"
import { SiteOutboundLink } from '@/components/site-outbound-link'
import Link from "next/link"
import { History, Trash2 } from "lucide-react"
import { SiteFavicon } from "@/components/site-favicon"
import { clearOfflineVisits, readOfflineVisits, type RecentVisit } from "@/lib/offline-recent"
import { matchesOfflineTitle } from "@/lib/offline-shell"
import { safeHref } from "@/lib/safe-url"
import { EmptyState } from "@/components/ui/empty-state"
import { Button } from "@/components/ui/button"

/**
 * 最近访问（本机快照）。
 *
 * `query` 由 /offline 页的标题过滤框传入：只过滤本机标题，不调
 * /api/search。查询非空且无匹配时不谎报「还没有离线记录」，而是
 * 明说没有匹配该标题的本机内容。
 */
export function OfflineRecentList({ query = "" }: { query?: string }) {
  const [visits, setVisits] = useState<RecentVisit[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let alive = true
    void readOfflineVisits(50).then((rows) => {
      if (!alive) return
      setVisits(rows)
      setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [])

  // 清空离线最近访问记录（本机与界面同步清空）
  const clear = async () => {
    await clearOfflineVisits()
    setVisits([])
  }

  const filtered = visits.filter((v) => matchesOfflineTitle(v.title, query))
  const filtering = query.trim() !== ""

  if (loading) {
    return (
      <div aria-busy="true" aria-live="polite" aria-label="正在读取本地记录" className="mt-6 space-y-3">
        <span className="sr-only">正在读取本地记录…</span>
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="flex items-center gap-3 rounded-xl border border-border/70 bg-card/50 p-3 animate-pulse"
          >
            <div className="h-9 w-9 rounded-lg bg-muted shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-3.5 w-1/3 rounded bg-muted" />
              <div className="h-3 w-2/3 rounded bg-muted" />
            </div>
          </div>
        ))}
      </div>
    )
  }

  if (visits.length === 0) {
    return (
      <div className="mt-6">
        <EmptyState
          icon={History}
          iconTone="muted"
          title="还没有离线记录"
          description="联网时打开任意站点，这里就会留下可离线查看的入口；记录只保存在本机，可随时清空。"
          action={
            <Button asChild size="sm" variant="outline" className="text-xs">
              <Link href="/">去主页浏览站点</Link>
            </Button>
          }
        />
      </div>
    )
  }

  if (filtering && filtered.length === 0) {
    return (
      <div className="mt-6">
        <p className="text-xs text-muted-foreground">
          没有标题包含「{query.trim()}」的本机内容——过滤只搜本机快照，不联网搜索。
        </p>
      </div>
    )
  }

  return (
    <div className="mt-6">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">
          {filtering ? `共 ${filtered.length} 条匹配 · 只保存在本机` : `共 ${visits.length} 条 · 只保存在本机`}
        </p>
        <button onClick={clear} className="inline-flex min-h-11 min-w-11 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:text-foreground">
          <Trash2 className="h-3.5 w-3.5" />
          清空
        </button>
      </div>
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {filtered.map((v) => (
          <li key={v.id}>
            <SiteOutboundLink siteId={v.id} title={v.title} href={safeHref(v.href)} className="flex items-center gap-3 rounded-xl border border-border/70 glass-surface p-3 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md" rel="noreferrer">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/50 bg-muted/60 p-1">
                <SiteFavicon
                  title={v.title}
                  url={v.href}
                  icon={v.icon ?? undefined}
                  className="h-full w-full rounded object-contain"
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{v.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{v.href}</span>
              </span>
            </SiteOutboundLink>
          </li>
        ))}
      </ul>
    </div>
  )
}
