'use client'

import Link from 'next/link'
import { useState } from 'react'
import { ArrowRight, X } from 'lucide-react'

/**
 * 任务入口卡（203 单 B /search、单 C Spotlight 同卡，客户端岛仅管关闭态）。
 * 数据按 task-intent 静态映射传入（零新请求）；关闭态仅会话内 useState，
 * 不落库——误判纠正出口。不呈现属性筛选 chip（121 未达 L2，203 §2.3）。
 * onNavigate：Spotlight 浮层点链接先关浮层；/search 页不传。
 */
export function TaskEntryCard({
  term,
  categoryLabel,
  categoryHref,
  scenePackTitle,
  sceneHref,
  steps,
  onNavigate,
}: {
  term: string
  categoryLabel: string
  categoryHref: string
  scenePackTitle: string
  sceneHref: string
  steps: readonly string[]
  onNavigate?: () => void
}) {
  const [dismissed, setDismissed] = useState(false)
  if (dismissed) return null
  return (
    <section
      aria-label={`「${term}」任务入口`}
      className="rounded-xl border border-primary/25 bg-primary/5 px-4 py-3"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-semibold text-foreground">
          任务入口：{scenePackTitle}
        </p>
        <button
          type="button"
          aria-label="关闭任务入口卡"
          onClick={() => setDismissed(true)}
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      {steps.length > 0 ? (
        <ol className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          {steps.map((step, i) => (
            <li key={step} className="inline-flex items-center gap-2">
              <span>{step}</span>
              {i < steps.length - 1 ? <ArrowRight className="h-3 w-3" aria-hidden /> : null}
            </li>
          ))}
        </ol>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <Link
          href={categoryHref}
          onClick={onNavigate}
          className="inline-flex min-h-11 items-center rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent"
        >
          进入「{categoryLabel}」分类
        </Link>
        <Link
          href={sceneHref}
          onClick={onNavigate}
          className="inline-flex min-h-11 items-center rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent"
        >
          打开「{scenePackTitle}」任务包
        </Link>
      </div>
    </section>
  )
}
