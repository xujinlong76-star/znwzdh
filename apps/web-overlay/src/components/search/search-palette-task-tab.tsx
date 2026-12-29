'use client'

/**
 * 统一搜索窗内的「任务直达」页签（阶段 2 收口，复用 A1 TaskIntel 确定性引擎）。
 *
 * 与顶栏 SearchPalette / 居中 SpotlightModal 共用同一个输入值，不再在首页另挂
 * TaskIntelBar 第二搜索框：
 *   - 确定性槽位拆解（resolveTaskQuery）+ 3-5 可信入口 + 证据徽章；
 *   - 追问胶囊一键收窄（applyTaskRefinement）；
 *   - 零结果按意图转外搜并复用 ZeroResultActions / WantedActions。
 */
import { useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { ExternalLink, RefreshCw, ShieldCheck } from 'lucide-react'
import { SiteFavicon } from '@/components/site-favicon'
import {
  applyTaskRefinement,
  type TaskRefinementAction,
  type TaskSlots,
} from '@/lib/task-intel/slots'
import { resolveTaskQuery, type TaskEvidenceBadge } from '@/lib/task-intel/engine'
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

export interface SearchPaletteTaskTabProps {
  query: string
  onQueryChange: (next: string) => void
  onClosePanel: () => void
}

export function SearchPaletteTaskTab({
  query,
  onQueryChange,
  onClosePanel,
}: SearchPaletteTaskTabProps) {
  const [overrideState, setOverrideState] = useState<{
    query: string
    slots: TaskSlots
  } | null>(null)

  const trimmed = query.trim()
  const activeOverride = overrideState?.query === trimmed ? overrideState.slots : undefined

  const result = useMemo(
    () => (trimmed ? resolveTaskQuery(trimmed, { overrideSlots: activeOverride }) : null),
    [trimmed, activeOverride],
  )

  const handleRefine = (action: TaskRefinementAction) => {
    if (!result) return
    setOverrideState({
      query: trimmed,
      slots: applyTaskRefinement(result.slots, action),
    })
  }

  if (!result) {
    return (
      <div className="p-3.5 space-y-2.5" data-testid="unified-task-tab-empty">
        <p className="text-xs font-medium text-foreground">
          输入一句话描述要办的任务，确定性拆解并给出已核验入口：
        </p>
        <div className="flex flex-wrap items-center gap-1.5">
          {EXAMPLE_TASKS.map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => onQueryChange(ex)}
              className="inline-flex min-h-10 sm:min-h-7 shrink-0 items-center rounded-full border border-border bg-background px-2.5 text-xs text-foreground transition-colors hover:border-primary/50 hover:text-primary cursor-pointer"
            >
              {ex}
            </button>
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">
          确定性解析依据站内证据，不确定的项如实标「未核验」，零广告混排。
        </p>
      </div>
    )
  }

  return (
    <div className="p-3 space-y-3" data-testid="unified-task-tab-results">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5" data-testid="unified-task-slots">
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
        <span className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-border bg-secondary/70 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span>{result.mode === 'ai_enhanced' ? 'AI 辅助改写（已核验）' : '确定性解析 · 依据站内证据'}</span>
        </span>
      </div>

      {result.fallbackNote ? (
        <p className="rounded-lg border border-pinned/30 bg-pinned/10 px-3 py-1.5 text-xs text-pinned-foreground">
          {result.fallbackNote}
        </p>
      ) : null}

      {result.entries.length > 0 ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {result.entries.map((entry) => (
            <article
              key={entry.id}
              className="flex min-w-0 flex-col justify-between gap-2 rounded-lg border border-border bg-background p-2.5 transition-colors hover:border-primary/50"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-none border border-border/70 bg-white">
                  <SiteFavicon
                    title={entry.title}
                    url={entry.host ? `https://${entry.host}` : undefined}
                    icon={entry.icon}
                    className="h-5 w-5 rounded-none object-contain"
                  />
                </span>
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex items-center justify-between gap-1.5 min-w-0">
                    <Link
                      href={safeHref(entry.href)}
                      prefetch={false}
                      onClick={onClosePanel}
                      className="truncate text-xs font-semibold text-foreground hover:text-link"
                    >
                      {entry.title}
                    </Link>
                    <Link
                      href={safeHref(entry.alternativeHref)}
                      prefetch={false}
                      onClick={onClosePanel}
                      className="shrink-0 text-[11px] font-medium text-muted-foreground hover:text-primary"
                    >
                      平替
                    </Link>
                  </div>
                  <p className="line-clamp-2 text-[11px] leading-relaxed text-muted-foreground">
                    {entry.reason}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1 border-t border-border/50 pt-1">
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
        <div className="space-y-2.5 rounded-lg border border-border bg-background p-3">
          <p className="text-xs font-medium text-foreground">
            站内暂未找到与「{trimmed.slice(0, 32)}」完全匹配的已核验入口
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">按意图直达外部引擎：</span>
            {result.zeroEngines.map((engine) => (
              <a
                key={engine.id}
                href={safeHref(engine.url)}
                target="_blank"
                rel="noopener noreferrer nofollow"
                className="inline-flex min-h-9 sm:min-h-7 items-center gap-1 rounded-lg border border-border bg-card px-2 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
              >
                <span>{engine.name}</span>
                <ExternalLink className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
              </a>
            ))}
          </div>
          <ZeroResultActions query={trimmed} />
          <WantedActions query={trimmed} />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2">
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
              onClick={onClosePanel}
              className="inline-flex min-h-9 sm:min-h-7 shrink-0 items-center rounded-full border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
            >
              {chip.label}
            </Link>
          ) : (
            <button
              key={chip.id}
              type="button"
              aria-pressed={Boolean(chip.active)}
              onClick={() => handleRefine(chip.id as TaskRefinementAction)}
              className={cn(
                'inline-flex min-h-9 sm:min-h-7 shrink-0 items-center rounded-full border px-2.5 text-xs font-medium transition-colors cursor-pointer',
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
  )
}
