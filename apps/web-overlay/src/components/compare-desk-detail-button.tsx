'use client'

/**
 * 详情页主操作栏「加入对比」最小接入按钮（A4 决策对比台）。
 * 复用既有本机选择态 navhub.compare.selection.v1，选中后就地提供
 * /compare/desk?sites=... 分享可读直达入口（优先使用 slug）。
 */
import { useState } from 'react'
import Link from 'next/link'
import { Check, GitCompareArrows } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useCompareSelection } from '@/components/compare-tray'
import {
  buildCompareDeskHref,
  canonicalCompareSiteRef,
} from '@/lib/compare-desk-refs'

export function CompareDeskDetailButton({
  siteId,
  slug,
  title,
  url,
}: {
  siteId: string
  slug?: string | null
  title: string
  url: string
}) {
  const { selection, toggle, blockedMessage } = useCompareSelection()
  const [showBlocked, setShowBlocked] = useState(false)
  const picked = selection.some((item) => item.id === siteId)
  const currentRef = canonicalCompareSiteRef({ id: siteId, slug })
  const deskRefs = picked
    ? [currentRef, ...selection.filter((item) => item.id !== siteId).map((item) => item.id)]
    : [currentRef]
  const deskHref = buildCompareDeskHref(deskRefs, { allowPartial: true })

  const handleClick = () => {
    const res = toggle({ id: siteId, title, url })
    setShowBlocked(res.blocked)
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Button
        type="button"
        variant={picked ? 'secondary' : 'outline'}
        size="sm"
        aria-pressed={picked}
        onClick={handleClick}
        className="min-h-11 sm:min-h-9 text-xs px-3 gap-1.5 font-medium cursor-pointer"
        title={picked ? `已加入对比，点击移除「${title}」` : `将「${title}」加入决策对比台（2–4 站）`}
      >
        {picked ? <Check className="w-3.5 h-3.5 text-primary" /> : <GitCompareArrows className="w-3.5 h-3.5 text-muted-foreground" />}
        <span>{picked ? '已加入对比' : '加入对比'}</span>
      </Button>
      {picked && (
        <Button asChild variant="outline" size="sm" className="min-h-11 sm:min-h-9 text-xs px-3 font-medium">
          <Link href={deskHref}>去对比台</Link>
        </Button>
      )}
      {showBlocked && blockedMessage && (
        <span role="alert" className="text-[11px] text-destructive-text">
          {blockedMessage}
        </span>
      )}
    </span>
  )
}
