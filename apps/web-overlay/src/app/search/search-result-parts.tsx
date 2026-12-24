import Link from 'next/link'
import { AlertTriangle } from 'lucide-react'
import { Fragment } from 'react'
import { highlightParts } from '@/lib/highlight'
import { searchHref } from '@/lib/search-page'

/** 字面命中高亮：复用客户端同款 highlightParts（多词 / 正则转义 / 代理对安全） */
export function Highlight({ text, query }: { text: string; query: string }) {
  const segments = highlightParts(text, query)
  if (segments.length === 1 && !segments[0].hit) return <>{text}</>
  return (
    <>
      {segments.map((seg, i) =>
        seg.hit ? (
          <mark key={i} className="rounded-sm bg-primary/15 px-0.5 text-foreground">
            {seg.text}
          </mark>
        ) : (
          <Fragment key={i}>{seg.text}</Fragment>
        ),
      )}
    </>
  )
}

// 检索服务无响应提示条：说明不是「没有收录」，并给重试入口。
export function FailedNotice({ q, page, tag, category, facets }: { q: string; page: number; tag: string | null; category?: string | null; facets?: Record<string, string[]> }) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-xs text-amber-700 dark:text-amber-400"
    >
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
      <span>检索服务本次没有响应（不是「没有收录这个站点」）。稍后重试，或先按分类 / 标签浏览。</span>
      <Link
        href={searchHref({ q, page, tag, category, facets })}
        className="font-medium underline underline-offset-2 hover:no-underline"
      >
        重试
      </Link>
    </div>
  )
}
