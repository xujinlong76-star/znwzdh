import Link from 'next/link'
import { NewsItemCard } from './news-item-card'
import type { NewsCardModel } from './news-feed'
import { cn } from '@/lib/utils'

/**
 * 快讯内容区：骨架期的**状态机**（SPEC §3 AC-C3/C4、§7 状态规范）。
 *
 * 这里刻意不 fetch、不拿空清单冒充成功：调用方只传一个 state，三种出口可独立测。
 *   ready    → 有条目就渲染卡片；无条目显示「暂无快讯」，不显示 0 条计数（AC-C3）
 *   degraded → tab 仍在，内容区如实说明，不渲染任何条目（AC-C4）
 *   loading  → 骨架 + aria-busy（键盘/读屏不会被静默卡住）
 */
export type NewsStreamState =
  | { status: 'loading' }
  | { status: 'degraded'; message?: string }
  | { status: 'ready'; items: readonly NewsCardModel[] }

export interface NewsStreamProps {
  state: NewsStreamState
  /** 空态出口：默认回首页；调用方可传搜索入口 */
  emptyHref?: string
  now?: number
  className?: string
}

export function NewsStream({ state, emptyHref = '/', now, className }: NewsStreamProps) {
  const busy = state.status === 'loading'

  return (
    <div
      id="news-stream-panel"
      role="tabpanel"
      aria-label="快讯列表"
      aria-busy={busy || undefined}
      data-news-state={state.status}
      className={cn('space-y-3', className)}
    >
      {state.status === 'loading' ? (
        <>
          <span className="sr-only">快讯加载中</span>
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-xl border border-border bg-card p-4" aria-hidden="true">
              <div className="h-2.5 w-24 animate-pulse rounded bg-muted" />
              <div className="mt-3 h-3.5 w-2/3 animate-pulse rounded bg-muted" />
              <div className="mt-2 h-3 w-full animate-pulse rounded bg-muted" />
            </div>
          ))}
        </>
      ) : null}

      {state.status === 'degraded' ? (
        <p role="status" className="rounded-xl border border-border bg-muted/40 p-4 text-xs text-muted-foreground">
          快讯暂时不可用{state.message ? `：${state.message}` : '（中枢未响应）'}。稍后会自动恢复，不会显示过期条目。
        </p>
      ) : null}

      {state.status === 'ready' && state.items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-muted/20 p-6 text-center">
          <p className="text-sm text-muted-foreground">暂无快讯</p>
          <Link href={emptyHref} className="mt-2 inline-flex min-h-11 items-center px-3 text-xs text-primary hover:underline">
            去搜索站点
          </Link>
        </div>
      ) : null}

      {state.status === 'ready' && state.items.length > 0 ? (
        <div className="space-y-3">
          {state.items.map((item) => (
            <NewsItemCard key={item.id} item={item} now={now} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
