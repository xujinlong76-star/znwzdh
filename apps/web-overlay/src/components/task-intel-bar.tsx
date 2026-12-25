'use client'

/**
 * A1 任务智能 2.0 · 傻瓜式一句话任务入口条（非聊天壳）。
 *
 * 定位：58q8 可信智能任务导航 —— 「说任务 → 3-5 可信入口 + 证据字段 + 追问一键收窄」，
 * 零广告混排、零假评分、未核验项诚实标注「未核验」；
 * 零结果按意图转百度/Google/Bing/360 直达并复用 ZeroResultActions / WantedActions 登记待收录。
 *
 * 性能约束：由 navigation-content-lazy.tsx 以 dynamic({ ssr: false }) 懒加载，
 * 不进入首页初始 SSR / JS 关键路径。
 */
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { ArrowRight, ExternalLink, RefreshCw, ShieldCheck, Sparkles, X } from 'lucide-react'
import { SiteFavicon } from '@/components/site-favicon'
import {
  applyTaskRefinement,
  type TaskRefinementAction,
  type TaskSlots,
} from '@/lib/task-intel/slots'
import {
  resolveTaskQuery,
  type TaskEvidenceBadge,
} from '@/lib/task-intel/engine'
import { safeHref } from '@/lib/safe-url'
import { cn } from '@/lib/utils'

const ZeroResultActions = dynamic(
  () => import('@/components/search/zero-result-actions').then((m) => m.ZeroResultActions),
  { ssr: false, loading: () => null },
)
const WantedActions = dynamic(
  () => import('@/components/search/wanted-actions').then((m) => m.WantedActions),
  { ssr: false, loading: () => null },
)

const EXAMPLE_TASKS: readonly string[] = [
  '免费不用注册的中文抠图',
  '给爸妈办社保',
  '国内直连免费的AI写论文工具',
  '在线查顺丰快递单号',
]

function badgeToneClass(status: TaskEvidenceBadge['status']): string {
  if (status === 'verified') return 'border-success/30 bg-success/10 text-success-foreground'
  if (status === 'caution') return 'border-pinned/30 bg-pinned/10 text-pinned-foreground'
  return 'border-border bg-secondary/70 text-muted-foreground'
}

export function TaskIntelBar() {
  const [input, setInput] = useState('')
  const [activeQuery, setActiveQuery] = useState('')
  const [overrideSlots, setOverrideSlots] = useState<TaskSlots | undefined>(undefined)

  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('taskq')?.trim()
      if (q) {
        setInput(q)
        setActiveQuery(q)
      }
    } catch {
      // 忽略异常 URL 查询参数
    }
  }, [])

  const result = useMemo(
    () => (activeQuery ? resolveTaskQuery(activeQuery, { overrideSlots }) : null),
    [activeQuery, overrideSlots],
  )

  const submitQuery = (nextQuery: string) => {
    const trimmed = nextQuery.trim()
    setInput(trimmed)
    setActiveQuery(trimmed)
    setOverrideSlots(undefined)
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href)
        if (trimmed) url.searchParams.set('taskq', trimmed)
        else url.searchParams.delete('taskq')
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
      } catch {
        // 忽略受限环境
      }
    }
  }

  const handleFormSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    submitQuery(input)
  }

  const handleRefine = (action: TaskRefinementAction) => {
    if (!result) return
    setOverrideSlots(applyTaskRefinement(result.slots, action))
  }

  const handleClear = () => {
    submitQuery('')
  }

  return (
    <section
      aria-label="58q8 任务智能直达"
      data-testid="task-intel-bar"
      className="mb-2.5 rounded-xl border border-border bg-card p-3 sm:p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-none border border-primary/30 bg-primary/10 text-primary">
            <Sparkles className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-foreground">
              58q8 任务直达 · 说一句话找可信入口
            </p>
            <p className="hidden sm:block truncate text-xs text-muted-foreground">
              确定性拆解需求，附真实核验口径与下一步；不确定的项如实标「未核验」。
            </p>
          </div>
        </div>
        {result && (
          <span
            data-testid="task-intel-mode"
            className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-border bg-secondary/70 px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            <span>{result.mode === 'ai_enhanced' ? 'AI 辅助改写（已核验）' : '确定性解析 · 依据站内证据'}</span>
          </span>
        )}
      </div>

      {/* 一句话输入 */}
      <form onSubmit={handleFormSubmit} className="flex items-stretch gap-2" data-testid="task-intel-form">
        <div className="relative min-w-0 flex-1">
          <input
            type="search"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            data-testid="task-intel-input"
            inputMode="search"
            enterKeyHint="search"
            aria-label="用一句话描述你要办的任务"
            placeholder="例如：免费不用注册的中文抠图 / 给爸妈办社保"
            className="h-11 w-full rounded-lg border border-border-strong bg-background pl-3 pr-12 text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
          {input && (
            <button
              type="button"
              onClick={handleClear}
              aria-label="清空任务输入"
              className="absolute right-0 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
        </div>
        <button
          type="submit"
          data-testid="task-intel-submit"
          className="inline-flex h-11 shrink-0 items-center justify-center gap-1 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground transition-opacity hover:opacity-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span>找入口</span>
          <ArrowRight className="h-4 w-4 hidden sm:inline" aria-hidden="true" />
        </button>
      </form>

      {/* 示例快捷词（单行或自动换行，移动端触控高度 >= 44px） */}
      {!result && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="shrink-0 text-[11px] font-medium text-muted-foreground">试试：</span>
          {EXAMPLE_TASKS.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => submitQuery(ex)}
              className="inline-flex min-h-11 sm:min-h-7 shrink-0 items-center rounded-full border border-border bg-background px-2.5 text-xs text-foreground transition-colors hover:border-primary/50 hover:text-primary cursor-pointer"
            >
              {ex}
            </button>
          ))}
        </div>
      )}

      {/* 结果区：槽位回显 + 3-5 证据入口 + 追问胶囊（非聊天壳） */}
      {result && (
        <div className="space-y-3 border-t border-border/60 pt-3" data-testid="task-intel-results">
          {/* 抽取槽位透明回显 */}
          <div className="flex flex-wrap items-center gap-1.5" data-testid="task-intel-slots">
            <span className="text-[11px] font-medium text-muted-foreground">已识别条件：</span>
            {result.slots.chips.map((chip) => (
              <span
                key={chip}
                className="inline-flex items-center rounded-sm border border-primary/25 bg-primary/8 px-2 py-0.5 text-[11px] font-medium text-primary"
              >
                {chip}
              </span>
            ))}
          </div>

          {result.fallbackNote && (
            <p className="rounded-lg border border-pinned/30 bg-pinned/10 px-3 py-1.5 text-xs text-pinned-foreground">
              {result.fallbackNote}
            </p>
          )}

          {result.entries.length > 0 ? (
            <div
              data-testid="task-intel-entries"
              className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3"
            >
              {result.entries.map((entry) => (
                <article
                  key={entry.id}
                  data-testid={`task-intel-entry-${entry.id}`}
                  className="flex min-w-0 flex-col justify-between gap-2 rounded-lg border border-border bg-background p-3 transition-colors hover:border-primary/50"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    {/* 图片与图标框统一保持直角 rounded-none + 白底兜底 */}
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-none border border-border/70 bg-white">
                      <SiteFavicon
                        title={entry.title}
                        url={entry.host ? `https://${entry.host}` : undefined}
                        icon={entry.icon}
                        className="h-6 w-6 rounded-none object-contain"
                      />
                    </span>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-1.5 min-w-0">
                        <Link
                          href={safeHref(entry.href)}
                          prefetch={false}
                          className="truncate text-sm font-semibold text-foreground hover:text-link"
                        >
                          {entry.title}
                        </Link>
                        <Link
                          href={safeHref(entry.alternativeHref)}
                          prefetch={false}
                          className="shrink-0 text-[11px] font-medium text-muted-foreground hover:text-primary"
                        >
                          平替
                        </Link>
                      </div>
                      <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                        {entry.reason}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-border/50">
                    {entry.evidenceBadges.map((b) => (
                      <span
                        key={b.key}
                        title={b.note}
                        className={cn(
                          'inline-flex items-center rounded-sm border px-1.5 py-0.5 text-[10px] font-medium leading-none',
                          badgeToneClass(b.status),
                        )}
                      >
                        {b.label}
                      </span>
                    ))}
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div
              data-testid="task-intel-zero"
              className="space-y-3 rounded-lg border border-border bg-background p-3.5"
            >
              <p className="text-sm font-medium text-foreground">
                站内暂未找到与「{activeQuery.slice(0, 32)}」完全匹配的已核验入口
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground">按意图直达外部引擎：</span>
                {result.zeroEngines.map((engine) => (
                  <a
                    key={engine.id}
                    href={safeHref(engine.url)}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="inline-flex min-h-11 sm:min-h-8 items-center gap-1 rounded-lg border border-border bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
                  >
                    <span>{engine.name}</span>
                    <ExternalLink className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                  </a>
                ))}
              </div>
              {/* 复用既有零结果与待找收录组件（零重造、零文件碰撞） */}
              <div className="space-y-2">
                <ZeroResultActions query={activeQuery} />
                <WantedActions query={activeQuery} />
              </div>
            </div>
          )}

          {/* 追问胶囊：一键收窄条件或跳转平替 */}
          <div
            data-testid="task-intel-followups"
            className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5"
          >
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-muted-foreground">
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              追问收窄：
            </span>
            {result.followUps.map((chip) =>
              chip.kind === 'link' && chip.href ? (
                <Link
                  key={chip.id}
                  href={safeHref(chip.href)}
                  prefetch={false}
                  className="inline-flex min-h-11 sm:min-h-7 shrink-0 items-center rounded-full border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
                >
                  {chip.label}
                </Link>
              ) : (
                <button
                  key={chip.id}
                  type="button"
                  data-testid={`followup-${chip.id}`}
                  aria-pressed={Boolean(chip.active)}
                  onClick={() => handleRefine(chip.id as TaskRefinementAction)}
                  className={cn(
                    'inline-flex min-h-11 sm:min-h-7 shrink-0 items-center rounded-full border px-2.5 text-xs font-medium transition-colors cursor-pointer',
                    chip.active
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-background text-foreground hover:border-primary/50 hover:text-primary',
                  )}
                >
                  {chip.label}
                </button>
              ),
            )}
          </div>
        </div>
      )}
    </section>
  )
}
