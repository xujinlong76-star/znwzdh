'use client'

/**
 * U-7 对比勾选（去门槛）：勾选按钮 + 对比托盘。
 *
 * 选择态只存本机 localStorage（`navhub.compare.selection.v1`，见
 * lib/compare.ts），匿名与登录用户共用，不写服务端用户数据。
 * 同页多处勾选靠自定义事件同步；跨标签页靠 storage 事件同步。
 * 托盘只在有已选站点时出现：已选 N/4、逐个可移除、满 2 个可去对比。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Check, GitCompareArrows, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  buildCompareHref,
  clearCompareSelection,
  MAX_COMPARE_SITES,
  MIN_COMPARE_SITES,
  readCompareSelection,
  toggleCompareSelection,
  type CompareSelectionEntry,
} from '@/lib/compare'
import { onStorageChange } from '@/lib/browser-storage'

const SELECTION_EVENT = 'navhub:compare-selection-changed'

function broadcastSelectionChange() {
  window.dispatchEvent(new Event(SELECTION_EVENT))
}

/** 本机对比选择态 hook：挂载后读存储，同页事件 + 跨标签 storage 事件双路同步。 */
export function useCompareSelection() {
  const [selection, setSelection] = useState<CompareSelectionEntry[]>([])
  const [blockedMessage, setBlockedMessage] = useState<string | null>(null)

  useEffect(() => {
    const sync = () => setSelection(readCompareSelection())
    sync()
    window.addEventListener(SELECTION_EVENT, sync)
    const offStorageChange = onStorageChange(sync)
    return () => {
      window.removeEventListener(SELECTION_EVENT, sync)
      offStorageChange()
    }
  }, [])

  const toggle = useCallback((entry: CompareSelectionEntry) => {
    const result = toggleCompareSelection(entry)
    setSelection(result.selection)
    setBlockedMessage(result.blocked ? result.message : null)
    broadcastSelectionChange()
    return result
  }, [])

  const clear = useCallback(() => {
    setSelection(clearCompareSelection())
    setBlockedMessage(null)
    broadcastSelectionChange()
  }, [])

  return { selection, toggle, clear, blockedMessage }
}

/**
 * 站卡上的「加入对比」勾选钮：点一次加入、再点取消；满 4 站时点击
 * 显示超限提示（不静默吞掉）。aria-pressed 表达勾选态。
 */
export function CompareToggleButton({
  site,
  className,
}: {
  site: CompareSelectionEntry
  className?: string
}) {
  const { selection, toggle, blockedMessage } = useCompareSelection()
  const picked = selection.some((e) => e.id === site.id)
  const [showBlocked, setShowBlocked] = useState(false)

  const handleToggle = () => {
    const result = toggle(site)
    setShowBlocked(result.blocked)
  }

  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        aria-pressed={picked}
        onClick={handleToggle}
        title={
          picked
            ? `已加入对比，点击取消「${site.title}」`
            : `把「${site.title}」加入对比（勾选 2–4 个站点并排对照，不用登录）`
        }
        aria-label={picked ? `取消对比「${site.title}」` : `加入对比「${site.title}」`}
        className={cn(
          'inline-flex min-h-11 items-center gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors shrink-0 cursor-pointer',
          picked
            ? 'bg-primary/10 text-primary border border-primary/40'
            : 'text-muted-foreground hover:text-primary hover:bg-primary/10 border border-transparent',
          className,
        )}
      >
        {picked ? <Check className="w-3.5 h-3.5" /> : <GitCompareArrows className="w-3.5 h-3.5" />}
        对比
      </button>
      {showBlocked && blockedMessage && (
        <span role="alert" className="text-[11px] text-destructive-text">
          {blockedMessage}
        </span>
      )}
    </span>
  )
}

/**
 * 对比托盘：已选 ≥1 站时固定在视口底部。已选清单可逐个移除；
 * 满 2 个后「去对比」可用；未满时明说还差几个。选择态跨页保留，
 * 在任何挂载了托盘的页面都能继续勾选或直接去对比。
 */
export function CompareTray() {
  const { selection, toggle, clear, blockedMessage } = useCompareSelection()
  /**
   * 托盘是 fixed 贴底，不占文档流：页面最底部那一行按钮（收藏、直达等）
   * 会被它盖住，实测点击报 `Blocked by element=<ul>`。这里量出托盘实际高度，
   * 在文档流里补一块等高占位，让页面底部内容能滚到托盘上方。
   */
  const barRef = useRef<HTMLDivElement | null>(null)
  const [barHeight, setBarHeight] = useState(0)

  useEffect(() => {
    const el = barRef.current
    if (!el) {
      setBarHeight(0)
      return
    }
    const sync = () => setBarHeight(el.getBoundingClientRect().height)
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [selection.length, blockedMessage])

  if (selection.length === 0) return null

  const canCompare = selection.length >= MIN_COMPARE_SITES
  return (
    <>
    {/* 兜底 96px 与托盘单行高度一致：测量拿不到高度时也不能让托盘盖住页面底部 */}
    <div
      aria-hidden="true"
      className="h-24"
      style={barHeight > 0 ? { height: barHeight } : undefined}
    />
    <div
      ref={barRef}
      role="region"
      aria-label="对比托盘"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border/70 bg-background/95 backdrop-blur px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))]"
    >
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <GitCompareArrows className="w-4 h-4 text-primary" />
          对比已选 {selection.length}/{MAX_COMPARE_SITES}
        </span>
        <ul className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {selection.map((entry) => (
            <li
              key={entry.id}
              className="inline-flex max-w-44 items-center gap-1 rounded-full border border-primary/30 bg-primary/5 py-0.5 pl-2.5 pr-1 text-xs text-foreground"
            >
              <span className="truncate" title={entry.title}>
                {entry.title}
              </span>
              <button
                type="button"
                onClick={() => toggle(entry)}
                aria-label={`从对比中移除「${entry.title}」`}
                title={`移除「${entry.title}」`}
                className="inline-flex min-h-11 min-w-6 items-center justify-center rounded-full text-muted-foreground hover:text-foreground"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </li>
          ))}
        </ul>
        {blockedMessage && (
          <span role="alert" className="text-[11px] text-destructive-text">
            {blockedMessage}
          </span>
        )}
        <span className="inline-flex items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            className="min-h-11 px-2 text-xs text-muted-foreground"
            onClick={clear}
            title="清空对比选择"
          >
            清空
          </Button>
          {canCompare ? (
            <Button asChild size="sm" className="min-h-11 px-3 text-xs">
              <Link href={buildCompareHref(selection.map((e) => e.id))}>去对比</Link>
            </Button>
          ) : (
            <Button
              size="sm"
              className="min-h-11 px-3 text-xs"
              disabled
              title={`再勾选 ${MIN_COMPARE_SITES - selection.length} 个站点即可对比`}
            >
              去对比
            </Button>
          )}
        </span>
        {!canCompare && (
          <span className="w-full text-[11px] text-muted-foreground">
            再勾选 {MIN_COMPARE_SITES - selection.length} 个站点即可并排对比（不用登录，选择保存在本机）。
          </span>
        )}
      </div>
    </div>
    </>
  )
}
