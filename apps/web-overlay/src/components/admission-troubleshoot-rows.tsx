'use client'

import { useEffect, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import {
  isAdmissionTroubleshootPinned,
  type AdmissionTroubleshootRow,
} from '@/lib/exam-calendar'
import { safeHref } from '@/lib/safe-url'

/**
 * 自查卡五处行（客户端岛，436 轮 W1）：
 * 挂载前按服务端顺序渲染（水合一致），挂载后 60 秒 tick 重算——
 * 截止前 2 小时该行置顶标红（「距截止不足 2 小时」），已截止行标
 * 「已截止」且不再置顶；四川无时刻行永不置顶。服务端页 revalidate
 * 1 小时，时刻级翻态只靠客户端 tick（国考提醒岛同款做法）。
 * 外链走 safeHref；入口按钮 min-h-11；链接文本 select-all 可复制。
 */
export function AdmissionTroubleshootRows({ rows }: { rows: AdmissionTroubleshootRow[] }) {
  const [nowMs, setNowMs] = useState<number | null>(null)
  useEffect(() => {
    setNowMs(Date.now())
    const timer = window.setInterval(() => setNowMs(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const ordered =
    nowMs === null
      ? rows
      : [...rows].sort((a, b) => {
          const pa = isAdmissionTroubleshootPinned(a, nowMs) ? 0 : 1
          const pb = isAdmissionTroubleshootPinned(b, nowMs) ? 0 : 1
          return pa - pb
        })

  return (
    <ul className="space-y-3">
      {ordered.map((row) => {
        const pinned = nowMs !== null && isAdmissionTroubleshootPinned(row, nowMs)
        const ended =
          nowMs !== null && row.deadlineMs !== undefined && nowMs >= row.deadlineMs
        const href = row.url === undefined ? undefined : safeHref(row.url)
        return (
          <li
            key={`${row.exam.id}:${row.node.label}`}
            className={
              pinned
                ? 'rounded-xl border border-red-500/40 bg-red-500/5 p-4'
                : 'rounded-xl border border-border bg-card p-4'
            }
          >
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-semibold text-foreground">{row.title}</p>
              {pinned ? (
                <span className="inline-flex items-center rounded-full border border-red-500/40 bg-red-500/10 px-2 py-0.5 text-xs font-medium text-red-700 dark:text-red-400">
                  距截止不足 2 小时
                </span>
              ) : null}
              {ended ? (
                <span className="inline-flex items-center rounded-full border border-border bg-background/60 px-2 py-0.5 text-xs font-medium text-muted-foreground">
                  已截止
                </span>
              ) : null}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {row.deadlineLabel}
              {pinned ? `：先点入口直达打印；打不开立即按下面四项自查；仍打不出，去官网公告页查招考办电话求助，别等到最后一刻。` : ''}
            </p>
            {href !== undefined && row.url !== undefined ? (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 items-center gap-1 rounded-full border border-sky-500/25 bg-sky-500/5 px-3.5 text-sm font-medium text-sky-700 dark:text-sky-400"
                >
                  去打印入口
                  <ArrowUpRight className="h-4 w-4" aria-hidden />
                </a>
                <span className="min-w-0 flex-1 select-all break-all text-xs text-muted-foreground">
                  {row.url}
                </span>
              </div>
            ) : null}
            {row.linkNote ? (
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                {row.linkNote}
              </p>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
