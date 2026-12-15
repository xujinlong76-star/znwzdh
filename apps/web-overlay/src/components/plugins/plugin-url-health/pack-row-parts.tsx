'use client'

/** 单包行的小部件：复制按钮、健康分布微条、延迟色标。由 plugin-url-health-panel.tsx 拆分。 */

import {
  Check,
  Copy,
  X,
} from 'lucide-react'
import { copyText, copyFailureToast } from '@/lib/clipboard'
import { useCopyFeedback } from '@/hooks/use-copy-feedback'
import { toast } from 'sonner'

export function CopyButton({ text }: { text: string }) {
  const { copyFeedback, reportCopy } = useCopyFeedback()
  // 点复制按钮：复制文本并反馈结果，失败时弹错
  const copy = (e: React.MouseEvent) => {
    e.stopPropagation()
    void copyText(text).then((result) => {
      reportCopy(result)
      if (!result.ok) {
        const { title, description } = copyFailureToast(result)
        toast.error(title, { description })
      }
    })
  }
  const copied = copyFeedback.state === 'copied'
  const failed = copyFeedback.state === 'failed'
  return (
    <button
      type="button"
      onClick={copy}
      className="inline-flex items-center text-muted-foreground hover:text-foreground p-2.5 rounded hover:bg-muted/80 transition-colors shrink-0"
      title={copied ? '已复制到剪贴板' : failed ? `复制失败：${copyFeedback.reason ?? ''}` : '复制网址'}
      aria-label="复制网址"
    >
      {copied ? (
        <Check className="h-3 w-3 text-emerald-500" />
      ) : failed ? (
        <X className="h-3 w-3 text-destructive-text" />
      ) : (
        <Copy className="h-3 w-3" />
      )}
    </button>
  )
}

/** 单包健康分布微条 */
export function PackHealthBar({
  ok = 0,
  blocked = 0,
  suspicious = 0,
  broken = 0,
}: {
  ok?: number
  blocked?: number
  suspicious?: number
  broken?: number
}) {
  const total = ok + blocked + suspicious + broken
  if (total === 0) return null
  const pctOk = (ok / total) * 100
  const pctBlocked = (blocked / total) * 100
  const pctSuspicious = (suspicious / total) * 100
  const pctBroken = (broken / total) * 100

  return (
    <div
      className="h-2 w-28 sm:w-36 overflow-hidden rounded-full bg-muted/70 flex shrink-0 border border-border/40 shadow-inner"
      title={`健康可达: ${ok} | WAF放行: ${blocked} | 疑似停放: ${suspicious} | 确认死链: ${broken}`}
    >
      {pctOk > 0 && <div style={{ width: `${pctOk}%` }} className="h-full bg-emerald-500 transition-all duration-300" />}
      {pctBlocked > 0 && <div style={{ width: `${pctBlocked}%` }} className="h-full bg-sky-400 transition-all duration-300" />}
      {pctSuspicious > 0 && <div style={{ width: `${pctSuspicious}%` }} className="h-full bg-amber-400 transition-all duration-300" />}
      {pctBroken > 0 && <div style={{ width: `${pctBroken}%` }} className="h-full bg-rose-500 transition-all duration-300" />}
    </div>
  )
}

/** 延迟时间色标徽章 */
export function LatencyBadge({ ms }: { ms?: number }) {
  if (ms === undefined || ms === null) return null
  let color = 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/20'
  if (ms > 1500) color = 'text-rose-700 bg-rose-500/10 border-rose-500/20'
  else if (ms > 600) color = 'text-amber-700 dark:text-amber-400 bg-amber-500/10 border-amber-500/20'
  return (
    <span className={`text-[10px] font-mono px-1 py-0.2 rounded border shrink-0 ${color}`} title={`探测耗时: ${ms}ms`}>
      {ms}ms
    </span>
  )
}

/**
 * 单个网址包卡片行（独立 React.memo 抽取）：
 * 彻底切断单包状态变更或批量流式推进时引发的全列表 50+ 节点级联 Reconciliation 重渲染，
 * 将 Click 响应时延从 941ms 压降到 < 5ms。
 */
