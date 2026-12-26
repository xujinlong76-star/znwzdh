'use client'

/**
 * A5 今日简报活信息岛（懒加载动态岛）。
 *
 * - 由 navigation-content-lazy.tsx 以 dynamic({ ssr: false }) 懒加载，首屏 SSR HTML 增量为 0；
 * - 复用现有公开数据源：热榜（/api/hotlist）、追剧快照（/api/hub/drama/unified）、
 *   本地收藏存活变化（/api/hub/sites/:id/health-history）、场景包今日入口（/api/hub/scenes）；
 * - 源失败/503 自动回落旧缓存并显式标出缓存时间；部分失败显式标注降级且不覆盖完整缓存；
 * - 四域皆空保留最小控制条，使用户仍可关闭或重选域；
 * - 总开关关闭、单域关闭或一键关闭本地个性化时清除对应缓存、中止在途请求并保证零后续请求。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  Activity,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Clapperboard,
  ExternalLink,
  Flame,
  Layers,
  ShieldOff,
  SlidersHorizontal,
  UserCheck,
  X,
} from 'lucide-react'
import {
  BRIEF_ISLAND_DEFAULT_PREFS,
  BRIEF_ISLAND_DOMAINS,
  areAllBriefIslandDomainsDisabled,
  buildBriefIslandVisibleDomains,
  buildCachedSnapshot,
  formatIslandTimestamp,
  loadBriefIslandSnapshot,
  readBriefIslandCache,
  readBriefIslandPrefs,
  resolveBriefIslandEmptyMessage,
  sanitizeBriefIslandCacheForPrefs,
  shanghaiDateKey,
  stripLocalPersonalizationFromSnapshot,
  writeBriefIslandCache,
  writeBriefIslandPrefs,
  type BriefIslandDomainId,
  type BriefIslandPrefs,
  type BriefIslandSnapshot,
} from '@/lib/brief-island'
import { safeHref } from '@/lib/safe-url'
import { siteDetailPath } from '@/lib/seo/site-url'
import { setOwnRecordValue } from '@/lib/set-own-record-value'

function TimestampBadge({
  sourceTs,
  cachedAt,
  fromCache,
  sourceStale = false,
  partialDegraded = false,
  nonToday = false,
  rotationDateKey,
  degradedReason,
  fallbackText,
  now,
}: {
  sourceTs: number | null
  cachedAt: number | null
  fromCache: boolean
  sourceStale?: boolean
  partialDegraded?: boolean
  nonToday?: boolean
  rotationDateKey?: string
  degradedReason: string | null
  fallbackText: string
  now: number
}) {
  const srcTime = sourceTs ? formatIslandTimestamp(sourceTs, now) : null
  const todayKey = shanghaiDateKey(now)
  const rotationNonToday = Boolean(rotationDateKey && rotationDateKey !== todayKey)

  if (fromCache && cachedAt) {
    const cacheTime = formatIslandTimestamp(cachedAt, now)
    const tip = [degradedReason, srcTime?.full ? `源时间：${srcTime.full}（上海时间）` : null]
      .filter(Boolean)
      .join(' · ')
    const rotationPrefix = rotationDateKey
      ? cacheTime.full?.startsWith(rotationDateKey)
        ? '轮换 · '
        : `按 ${rotationDateKey} 轮换 · `
      : ''
    const nonTodayPrefix = nonToday || rotationNonToday ? '非今日 · ' : ''
    return (
      <span
        data-testid="brief-island-cache-badge"
        title={tip || undefined}
        className="inline-flex max-w-full items-center gap-1 rounded-sm border border-pinned/30 bg-pinned/10 px-2 py-0.5 text-[11px] font-medium text-pinned-foreground"
      >
        <span className="truncate">
          旧缓存 · {rotationPrefix}
          {nonTodayPrefix}
          {cacheTime.full ?? cacheTime.relative ?? '时间未知'}
        </span>
      </span>
    )
  }
  if (sourceStale) {
    return (
      <span
        data-testid="brief-island-cache-badge"
        title={srcTime?.full ? `源抓取时间：${srcTime.full}（上海时间）` : '源抓取暂时失败，展示上次成功缓存'}
        className="inline-flex max-w-full items-center gap-1 rounded-sm border border-pinned/30 bg-pinned/10 px-2 py-0.5 text-[11px] font-medium text-pinned-foreground"
      >
        <span className="truncate">源旧缓存 · {srcTime?.full ?? srcTime?.relative ?? '时间未知'}</span>
      </span>
    )
  }
  if (partialDegraded) {
    const rotationPart = rotationDateKey ? `按 ${rotationDateKey} 轮换 · ` : ''
    const agePart =
      nonToday || rotationNonToday
        ? `非今日${srcTime?.relative || srcTime?.full ? ` ${srcTime.relative ?? srcTime.full}` : ''}`
        : srcTime?.relative ?? srcTime?.full ?? fallbackText
    return (
      <span
        data-testid="brief-island-degraded-badge"
        title={degradedReason ?? undefined}
        className="inline-flex max-w-full items-center gap-1 rounded-sm border border-pinned/30 bg-pinned/10 px-2 py-0.5 text-[11px] font-medium text-pinned-foreground"
      >
        <span className="truncate">
          部分降级 · {rotationPart}
          {agePart}
        </span>
      </span>
    )
  }
  if (rotationDateKey) {
    const contentHint = rotationNonToday
      ? '非今日轮换'
      : srcTime?.relative || srcTime?.full
        ? nonToday
          ? `内容非今日 ${srcTime.relative ?? srcTime.full}`
          : `更新 ${srcTime.relative ?? srcTime.full}`
        : '非今日 · 更新时间未知'
    return (
      <span
        title={srcTime?.full ? `内容时间：${srcTime.full}（上海时间）` : '按上海日期确定性轮换站内场景包'}
        className="inline-flex max-w-full items-center rounded-sm border border-border bg-secondary/70 px-2 py-0.5 text-[11px] text-muted-foreground"
      >
        <span className="truncate">
          {rotationNonToday ? `非今日 · 按 ${rotationDateKey} 轮换` : `按 ${rotationDateKey} 轮换 · ${contentHint}`}
        </span>
      </span>
    )
  }
  if (nonToday) {
    return (
      <span
        title={srcTime?.full ? `源时间：${srcTime.full}（上海时间）` : undefined}
        className="inline-flex max-w-full items-center rounded-sm border border-pinned/30 bg-pinned/10 px-2 py-0.5 text-[11px] font-medium text-pinned-foreground"
      >
        <span className="truncate">
          非今日 · {srcTime?.full ?? srcTime?.relative ?? fallbackText}
        </span>
      </span>
    )
  }
  if (sourceTs && srcTime) {
    return (
      <span
        title={srcTime.full ? `源时间：${srcTime.full}（上海时间）` : undefined}
        className="inline-flex max-w-full items-center rounded-sm border border-border bg-secondary/70 px-2 py-0.5 text-[11px] text-muted-foreground"
      >
        <span className="truncate">{srcTime.relative ?? srcTime.full}</span>
      </span>
    )
  }
  return (
    <span className="inline-flex max-w-full items-center rounded-sm border border-border bg-secondary/70 px-2 py-0.5 text-[11px] text-muted-foreground">
      <span className="truncate">{fallbackText}</span>
    </span>
  )
}

function DomainPickerPanel({
  prefs,
  onToggleDomain,
}: {
  prefs: BriefIslandPrefs
  onToggleDomain: (domainId: BriefIslandDomainId) => void
}) {
  return (
    <div
      data-testid="brief-island-domain-picker"
      className="flex flex-wrap gap-2 rounded-lg border border-border/80 bg-background/80 p-2.5"
    >
      {BRIEF_ISLAND_DOMAINS.map((meta) => {
        const active = prefs.enabledDomains[meta.id]
        return (
          <button
            key={meta.id}
            type="button"
            aria-pressed={active}
            data-testid={`brief-island-toggle-${meta.id}`}
            onClick={() => onToggleDomain(meta.id)}
            className={
              active
                ? 'inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-primary/40 bg-primary/10 px-3 text-xs font-medium text-primary cursor-pointer'
                : 'inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs text-muted-foreground cursor-pointer'
            }
          >
            <span>{meta.label}</span>
            {meta.usesLocalData ? (
              <span className="rounded-sm bg-secondary px-1.5 py-0.5 text-[10px] text-secondary-foreground">
                本地
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

export function BriefIslandView({
  prefs,
  snapshot,
  showDomainPicker,
  nowMs,
  onUpdatePrefs,
  onToggleDomainPicker,
  onToggleDomain,
}: {
  prefs: BriefIslandPrefs
  snapshot: BriefIslandSnapshot | null
  showDomainPicker: boolean
  nowMs: number
  onUpdatePrefs: (next: BriefIslandPrefs) => void
  onToggleDomainPicker: () => void
  onToggleDomain: (domainId: BriefIslandDomainId) => void
}) {
  const visibleDomains = useMemo(
    () => buildBriefIslandVisibleDomains(prefs, snapshot),
    [prefs, snapshot],
  )

  if (!prefs.enabled) {
    return (
      <div className="mb-3 flex items-center justify-end" data-testid="brief-island-closed">
        <button
          type="button"
          data-testid="brief-island-reopen"
          onClick={() => onUpdatePrefs({ ...prefs, enabled: true })}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground cursor-pointer"
        >
          <Flame className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span>今日简报岛已关闭 · 开启</span>
        </button>
      </div>
    )
  }

  if (!prefs.expanded) {
    return (
      <section
        aria-label="今日简报活信息岛"
        data-testid="brief-island-collapsed"
        className="mb-3 min-w-0 rounded-xl border border-border bg-card px-3 py-2 space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border border-primary/30 bg-primary/10 text-primary">
              <Flame className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold text-foreground">今日简报活信息岛</h2>
              <p className="truncate text-[11px] text-muted-foreground">
                默认收起 · 热榜与追剧默认关闭，展开后按所选域加载
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="brief-island-domain-toggle"
              aria-expanded={showDomainPicker}
              onClick={onToggleDomainPicker}
              className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>选域</span>
            </button>

            <button
              type="button"
              data-testid="brief-island-expand-toggle"
              aria-expanded={false}
              aria-label="展开今日简报岛"
              onClick={() => onUpdatePrefs({ ...prefs, expanded: true })}
              className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2.5 text-xs font-medium text-primary transition-colors hover:bg-primary/15 cursor-pointer"
            >
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span>展开</span>
            </button>

            <button
              type="button"
              data-testid="brief-island-close"
              aria-label="关闭今日简报岛"
              onClick={() => onUpdatePrefs({ ...prefs, enabled: false })}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
        {showDomainPicker ? (
          <DomainPickerPanel prefs={prefs} onToggleDomain={onToggleDomain} />
        ) : null}
      </section>
    )
  }

  const allDomainsDisabled = areAllBriefIslandDomainsDisabled(prefs)

  if (visibleDomains.length === 0) {
    if (!snapshot && !allDomainsDisabled) return null
    return (
      <section
        aria-label="今日简报活信息岛"
        data-testid="brief-island-empty"
        className="mb-3 min-w-0 rounded-xl border border-border bg-card px-3 py-2 space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border border-border bg-secondary/70 text-muted-foreground">
              <Flame className="h-4 w-4" aria-hidden="true" />
            </span>
            <p className="min-w-0 break-words text-xs leading-snug text-muted-foreground">
              {resolveBriefIslandEmptyMessage(prefs, snapshot)}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="brief-island-domain-toggle"
              aria-expanded={showDomainPicker}
              onClick={onToggleDomainPicker}
              className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>选域</span>
            </button>
            <button
              type="button"
              data-testid="brief-island-close"
              aria-label="关闭今日简报岛"
              onClick={() => onUpdatePrefs({ ...prefs, enabled: false })}
              className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
        {showDomainPicker ? (
          <DomainPickerPanel prefs={prefs} onToggleDomain={onToggleDomain} />
        ) : null}
      </section>
    )
  }

  if (!snapshot) return null

  const anyDegraded = visibleDomains.some((id) => {
    const res = snapshot.domains[id]
    if (res.status === 'stale' || res.fromCache || Boolean(res.degradedReason)) return true
    if (id === 'hotlist' && Boolean(snapshot.domains.hotlist.data?.isStale)) return true
    return id === 'scenes' && Boolean(snapshot.domains.scenes.data?.isDegraded)
  })

  return (
    <section
      aria-label="今日简报活信息岛"
      data-testid="brief-island"
      className="mb-3 min-w-0 rounded-xl border border-border bg-card p-3 sm:p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm border border-primary/30 bg-primary/10 text-primary">
            <Flame className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">今日简报活信息岛</h2>
            <p className="truncate text-[11px] text-muted-foreground">
              {anyDegraded ? '部分源降级或缓存展示 · 以标注时间为准' : '仅展示真实源与时间戳 · 无源板块自动隐藏'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            data-testid="brief-island-personalization-toggle"
            aria-pressed={prefs.localPersonalization}
            onClick={() => onUpdatePrefs({ ...prefs, localPersonalization: !prefs.localPersonalization })}
            className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 cursor-pointer"
          >
            {prefs.localPersonalization ? (
              <>
                <UserCheck className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>本地个性化开</span>
              </>
            ) : (
              <>
                <ShieldOff className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                <span>本地个性化关</span>
              </>
            )}
          </button>

          <button
            type="button"
            data-testid="brief-island-domain-toggle"
            aria-expanded={showDomainPicker}
            onClick={onToggleDomainPicker}
            className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 cursor-pointer"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            <span>选域</span>
          </button>

          <button
            type="button"
            data-testid="brief-island-expand-toggle"
            aria-expanded={prefs.expanded}
            aria-label={prefs.expanded ? '收起今日简报岛' : '展开今日简报岛'}
            onClick={() => onUpdatePrefs({ ...prefs, expanded: !prefs.expanded })}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:text-foreground cursor-pointer"
          >
            {prefs.expanded ? (
              <ChevronUp className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            data-testid="brief-island-close"
            aria-label="关闭今日简报岛"
            onClick={() => onUpdatePrefs({ ...prefs, enabled: false })}
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      {showDomainPicker ? (
        <DomainPickerPanel prefs={prefs} onToggleDomain={onToggleDomain} />
      ) : null}

      {prefs.expanded && (
        <div
          className={
            visibleDomains.length === 1
              ? 'grid min-w-0 grid-cols-1 gap-3'
              : 'grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2'
          }
        >
          {visibleDomains.includes('hotlist') && snapshot.domains.hotlist.data ? (
            <div
              data-testid="brief-island-domain-hotlist"
              className="min-w-0 rounded-lg border border-border/80 bg-background/70 p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Flame className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span>热榜缓存精选</span>
                </span>
                <TimestampBadge
                  sourceTs={snapshot.domains.hotlist.data.sourceTimestamp}
                  cachedAt={snapshot.domains.hotlist.cachedAt}
                  fromCache={snapshot.domains.hotlist.fromCache}
                  sourceStale={snapshot.domains.hotlist.data.isStale}
                  degradedReason={snapshot.domains.hotlist.degradedReason}
                  fallbackText="源时间未知"
                  now={nowMs}
                />
              </div>
              <div className="space-y-2">
                {snapshot.domains.hotlist.data.sources.map((src) => (
                  <div key={src.id} className="min-w-0 space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {src.name}
                        {src.status === 'stale' ? '（旧缓存）' : ''}
                      </span>
                      <span className="shrink-0">
                        {formatIslandTimestamp(src.fetchedAt, nowMs).relative ?? ''}
                      </span>
                    </div>
                    <ul className="space-y-1">
                      {src.items.map((item) => (
                        <li key={`${src.id}-${item.url}`} className="min-w-0">
                          <a
                            href={safeHref(item.url)}
                            target="_blank"
                            rel="nofollow noopener noreferrer"
                            className="flex min-h-11 min-w-0 items-center gap-2 rounded-md px-2 text-xs text-foreground transition-colors hover:bg-accent"
                          >
                            <span className="min-w-0 flex-1 truncate">{item.title}</span>
                            {item.hotLabel ? (
                              <span className="shrink-0 rounded-sm border border-pinned/30 bg-pinned/10 px-1.5 py-0.5 text-[10px] font-medium text-pinned-foreground">
                                {item.hotLabel}
                              </span>
                            ) : null}
                            {item.hotText ? (
                              <span className="shrink-0 text-[11px] text-muted-foreground">{item.hotText}</span>
                            ) : null}
                            <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-3 border-t border-border/60 pt-1">
                <Link
                  href="/brief"
                  className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-link hover:underline"
                >
                  <span>查看完整简报</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
                <Link
                  href="/hot"
                  className="inline-flex min-h-11 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                >
                  <span>站内热度榜</span>
                </Link>
              </div>
            </div>
          ) : null}

          {visibleDomains.includes('drama') && snapshot.domains.drama.data ? (
            <div
              data-testid="brief-island-domain-drama"
              className="min-w-0 rounded-lg border border-border/80 bg-background/70 p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Clapperboard className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span>追剧更新</span>
                </span>
                <TimestampBadge
                  sourceTs={snapshot.domains.drama.data.sourceTimestamp}
                  cachedAt={snapshot.domains.drama.cachedAt}
                  fromCache={snapshot.domains.drama.fromCache}
                  nonToday={Boolean(snapshot.domains.drama.data.isNonToday)}
                  degradedReason={snapshot.domains.drama.degradedReason}
                  fallbackText={
                    snapshot.domains.drama.data.snapshotDate
                      ? `快照 ${snapshot.domains.drama.data.snapshotDate}`
                      : snapshot.domains.drama.data.items.length > 0
                        ? '快照时间未知'
                        : '本地追剧清单'
                  }
                  now={nowMs}
                />
              </div>

              {snapshot.domains.drama.data.localDue.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-[11px] font-medium text-muted-foreground">
                    按你本地标注的节奏今日待看
                  </p>
                  <ul className="space-y-1">
                    {snapshot.domains.drama.data.localDue.map((w) => (
                      <li key={w.key} className="min-w-0">
                        {w.playUrl ? (
                          <a
                            href={safeHref(w.playUrl)}
                            target="_blank"
                            rel="nofollow noopener noreferrer"
                            className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-md px-2 text-xs text-foreground hover:bg-accent"
                          >
                            <span className="min-w-0 flex-1 truncate">{w.title}</span>
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              {w.platformTitle} · 第 {w.episode} 集
                            </span>
                          </a>
                        ) : (
                          <Link
                            href="/me/watchlist"
                            className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-md px-2 text-xs text-foreground hover:bg-accent"
                          >
                            <span className="min-w-0 flex-1 truncate">{w.title}</span>
                            <span className="shrink-0 text-[11px] text-muted-foreground">
                              {w.reserved ? '预计今日开播 · 平台待确认' : w.platformTitle}
                            </span>
                          </Link>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {snapshot.domains.drama.data.items.length > 0 ? (
                <ul className="space-y-1">
                  {snapshot.domains.drama.data.items.map((item) => {
                    const rowContent = (
                      <>
                        <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          {item.rankLabel ?? item.releaseDate ?? item.platform ?? ''}
                          {item.metricText ? ` · ${item.metricText}` : ''}
                          {item.isPeakMetric ? ' · 历史峰值' : ''}
                        </span>
                      </>
                    )
                    return (
                      <li key={item.id} className="min-w-0">
                        {item.url ? (
                          <a
                            href={safeHref(item.url)}
                            target="_blank"
                            rel="nofollow noopener noreferrer"
                            className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-md px-2 text-xs text-foreground hover:bg-accent"
                          >
                            {rowContent}
                          </a>
                        ) : (
                          <Link
                            href="/drama"
                            className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-md px-2 text-xs text-foreground hover:bg-accent"
                          >
                            {rowContent}
                          </Link>
                        )}
                      </li>
                    )
                  })}
                </ul>
              ) : null}

              <div className="flex flex-wrap items-center gap-3 border-t border-border/60 pt-1">
                <Link
                  href="/drama"
                  className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-link hover:underline"
                >
                  <span>进入短剧专区</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
                {prefs.localPersonalization ? (
                  <Link
                    href="/me/watchlist"
                    className="inline-flex min-h-11 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                  >
                    <span>我的追剧清单</span>
                  </Link>
                ) : null}
              </div>
            </div>
          ) : null}

          {visibleDomains.includes('favorites-health') && snapshot.domains['favorites-health'].data ? (
            <div
              data-testid="brief-island-domain-favorites-health"
              className="min-w-0 rounded-lg border border-border/80 bg-background/70 p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Activity className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span>收藏站存活变化</span>
                </span>
                <TimestampBadge
                  sourceTs={snapshot.domains['favorites-health'].data.sourceTimestamp}
                  cachedAt={snapshot.domains['favorites-health'].cachedAt}
                  fromCache={snapshot.domains['favorites-health'].fromCache}
                  partialDegraded={
                    !snapshot.domains['favorites-health'].fromCache &&
                    Boolean(snapshot.domains['favorites-health'].degradedReason)
                  }
                  nonToday={Boolean(snapshot.domains['favorites-health'].data.isNonToday)}
                  degradedReason={snapshot.domains['favorites-health'].degradedReason}
                  fallbackText="最近巡检"
                  now={nowMs}
                />
              </div>
              <ul className="space-y-1">
                {snapshot.domains['favorites-health'].data.items.map((item) => (
                  <li key={`${item.siteId}-${item.checkedAt}`} className="min-w-0">
                    <Link
                      href={siteDetailPath({ id: item.siteId })}
                      className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-md px-2 text-xs text-foreground hover:bg-accent"
                    >
                      <span className="min-w-0 flex-1 truncate">{item.title}</span>
                      <span
                        className={
                          item.kind === 'recovered'
                            ? 'shrink-0 rounded-sm border border-success/30 bg-success/10 px-1.5 py-0.5 text-[10px] font-medium text-success-foreground'
                            : 'shrink-0 rounded-sm border border-pinned/30 bg-pinned/10 px-1.5 py-0.5 text-[10px] font-medium text-pinned-foreground'
                        }
                      >
                        {item.kind === 'recovered' ? '检测恢复可访问' : '检测转为异常'}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              <p className="text-[11px] text-muted-foreground">
                {(snapshot.domains['favorites-health'].data.failedCount ?? 0) > 0
                  ? `仅基于本机成功返回巡检记录的 ${snapshot.domains['favorites-health'].data.probedCount} 个收藏对比（共尝试 ${
                      snapshot.domains['favorites-health'].data.probedCount +
                      (snapshot.domains['favorites-health'].data.failedCount ?? 0)
                    } 个，${snapshot.domains['favorites-health'].data.failedCount} 个失败已降级），以实际访问为准。`
                  : `仅基于本机最近 ${snapshot.domains['favorites-health'].data.probedCount} 个收藏的巡检记录对比，以实际访问为准。`}
              </p>
            </div>
          ) : null}

          {visibleDomains.includes('scenes') && snapshot.domains.scenes.data ? (
            <div
              data-testid="brief-island-domain-scenes"
              className={
                visibleDomains.length > 1 && visibleDomains.length % 2 === 1
                  ? 'min-w-0 rounded-lg border border-border/80 bg-background/70 p-3 space-y-2 lg:col-span-2'
                  : 'min-w-0 rounded-lg border border-border/80 bg-background/70 p-3 space-y-2'
              }
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <Layers className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                  <span>场景包今日入口</span>
                </span>
                <TimestampBadge
                  sourceTs={snapshot.domains.scenes.data.sourceTimestamp}
                  cachedAt={snapshot.domains.scenes.cachedAt}
                  fromCache={snapshot.domains.scenes.fromCache}
                  partialDegraded={
                    !snapshot.domains.scenes.fromCache &&
                    (snapshot.domains.scenes.data.isDegraded || Boolean(snapshot.domains.scenes.degradedReason))
                  }
                  nonToday={Boolean(
                    snapshot.domains.scenes.data.isNonToday ||
                      (snapshot.domains.scenes.data.sourceTimestamp !== null &&
                        shanghaiDateKey(snapshot.domains.scenes.data.sourceTimestamp) !==
                          snapshot.domains.scenes.data.dateKey),
                  )}
                  rotationDateKey={snapshot.domains.scenes.data.dateKey}
                  degradedReason={snapshot.domains.scenes.degradedReason}
                  fallbackText={`按 ${snapshot.domains.scenes.data.dateKey} 轮换`}
                  now={nowMs}
                />
              </div>
              {snapshot.domains.scenes.data.isDegraded ? (
                <p className="text-[11px] text-pinned-foreground">部分检索降级，仅展示已召回站点。</p>
              ) : null}
              <ul className="space-y-1">
                {snapshot.domains.scenes.data.items.map((scene) => (
                  <li key={scene.id} className="min-w-0">
                    <Link
                      href={`/scenes/${encodeURIComponent(scene.id)}`}
                      className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-md px-2 text-xs text-foreground hover:bg-accent"
                    >
                      <span className="min-w-0 flex-1 truncate font-medium">{scene.title}</span>
                      <span className="shrink-0 text-[11px] text-muted-foreground">
                        {scene.siteCount} 站
                        {scene.resolvedStepCount > 0 ? ` · ${scene.resolvedStepCount} 步` : ''}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
              <div className="border-t border-border/60 pt-1">
                <Link
                  href="/scenes"
                  className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-link hover:underline"
                >
                  <span>查看全部场景包</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </Link>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </section>
  )
}

export function BriefIsland() {
  const [mounted, setMounted] = useState(false)
  const [prefs, setPrefs] = useState<BriefIslandPrefs>(BRIEF_ISLAND_DEFAULT_PREFS)
  const [snapshot, setSnapshot] = useState<BriefIslandSnapshot | null>(null)
  const [showDomainPicker, setShowDomainPicker] = useState(false)
  const [nowMs, setNowMs] = useState(0)
  const abortRef = useRef<AbortController | null>(null)
  const snapshotRef = useRef<BriefIslandSnapshot | null>(null)
  const prefsRef = useRef<BriefIslandPrefs>(prefs)

  useEffect(() => {
    snapshotRef.current = snapshot
  }, [snapshot])

  useEffect(() => {
    prefsRef.current = prefs
  }, [prefs])

  useEffect(() => {
    const loadedPrefs = readBriefIslandPrefs()
    prefsRef.current = loadedPrefs
    setPrefs(loadedPrefs)
    setNowMs(Date.now())
    setMounted(true)
  }, [])

  const domainsKey = `${prefs.enabled}|${prefs.expanded}|${prefs.localPersonalization}|${prefs.enabledDomains.hotlist}|${prefs.enabledDomains.drama}|${prefs.enabledDomains['favorites-health']}|${prefs.enabledDomains.scenes}`

  useEffect(() => {
    if (!mounted) return
    abortRef.current?.abort()
    abortRef.current = null

    const activePrefs = prefsRef.current
    if (!activePrefs.enabled || !activePrefs.expanded) {
      if (!activePrefs.enabled) setSnapshot(null)
      return
    }

    const cache = sanitizeBriefIslandCacheForPrefs(readBriefIslandCache(), activePrefs)
    const now = Date.now()
    if (!snapshotRef.current) {
      const initialCached = buildCachedSnapshot(activePrefs, cache, now)
      if (buildBriefIslandVisibleDomains(activePrefs, initialCached).length > 0) {
        setSnapshot(initialCached)
      }
    }

    const controller = new AbortController()
    abortRef.current = controller
    let timerId: ReturnType<typeof setTimeout> | null = null
    let idleId: number | null = null
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }

    const runLoad = () => {
      if (controller.signal.aborted) return
      void loadBriefIslandSnapshot({
        prefs: activePrefs,
        cache,
        signal: controller.signal,
        now: Date.now(),
      }).then((res) => {
        if (controller.signal.aborted) return
        writeBriefIslandCache(res.nextCache)
        setNowMs(res.updatedAt)
        setSnapshot({ updatedAt: res.updatedAt, domains: res.domains })
      })
    }

    if (typeof win.requestIdleCallback === 'function') {
      idleId = win.requestIdleCallback(runLoad, { timeout: 1500 })
    } else {
      timerId = setTimeout(runLoad, 120)
    }

    return () => {
      controller.abort()
      if (idleId !== null && typeof win.cancelIdleCallback === 'function') {
        win.cancelIdleCallback(idleId)
      }
      if (timerId !== null) clearTimeout(timerId)
    }
  }, [mounted, domainsKey])

  const updatePrefs = (next: BriefIslandPrefs) => {
    prefsRef.current = next
    setPrefs(next)
    writeBriefIslandPrefs(next)
    writeBriefIslandCache(sanitizeBriefIslandCacheForPrefs(readBriefIslandCache(), next))
    if (!next.enabled) {
      abortRef.current?.abort()
      abortRef.current = null
      setShowDomainPicker(false)
      setSnapshot(null)
    } else {
      if (!next.expanded) {
        abortRef.current?.abort()
        abortRef.current = null
      }
      setSnapshot((prev) => {
        const updated = !next.localPersonalization ? stripLocalPersonalizationFromSnapshot(prev) : prev
        if (!updated) return null
        let changed = updated !== prev
        const nextDomains = { ...updated.domains }
        for (const meta of BRIEF_ISLAND_DOMAINS) {
          if (!next.enabledDomains[meta.id] && nextDomains[meta.id].status !== 'disabled') {
            changed = true
            setOwnRecordValue(nextDomains, meta.id, {
              status: 'disabled',
              data: null,
              cachedAt: null,
              fromCache: false,
              degradedReason: null,
            })
          }
        }
        return changed ? { ...updated, domains: nextDomains } : updated
      })
    }
  }

  const toggleDomain = (domainId: BriefIslandDomainId) => {
    updatePrefs({
      ...prefs,
      enabledDomains: {
        ...prefs.enabledDomains,
        [domainId]: !prefs.enabledDomains[domainId],
      },
    })
  }

  if (!mounted) return null

  return (
    <BriefIslandView
      prefs={prefs}
      snapshot={snapshot}
      showDomainPicker={showDomainPicker}
      nowMs={nowMs}
      onUpdatePrefs={updatePrefs}
      onToggleDomainPicker={() => setShowDomainPicker((v) => !v)}
      onToggleDomain={toggleDomain}
    />
  )
}
