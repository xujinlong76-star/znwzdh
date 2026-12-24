'use client'

import { useState } from 'react'
import Link from 'next/link'
import { CalendarDays, ExternalLink } from 'lucide-react'
import { safeHref } from '@/lib/safe-url'
import {
  projectBriefHistoryDay,
  type BriefTimelineDay,
  type BriefTimelineHistory,
} from '@/lib/brief-history-projection'
import { humanizeBriefOpening } from '@/lib/brief-copy'
import { siteDetailPath } from '@/lib/seo/site-url'

/**
 * 历史简报时间线（/brief 页底部区块）。
 *
 * 契约：docs/specs/SPEC-brief-history-contract-2026-12-02.md
 * PRD：docs/specs/SPEC-brief时间线-2026-12-02.md §4 UI 状态规范
 *
 * 三态严格分开（契约 §1.4 / AC-S1、S3）：
 *  - 命中：days.length > 0 → 按 date 倒序分组，每组日期头 + 新收录/热榜摘要；
 *  - 空态：days.length === 0（端点 200）→ AC-S1 文案，不渲染空列表；
 *  - 降级：history === null（中枢不可达 / 非 200）→ 不渲染本区块内容，
 *    由页面既有「每日简报暂时不可用」壳承担（AC-S3：故障不冒充空态）。
 *
 * R1 红线（契约 §3）：措辞只用「每日 / 按天 / 最近 N 天」，
 * 禁止「实时 / 快讯 / 秒级 / 最新动态」等暗示高频更新的词。
 * R2：数字只能由数组长度实算，≤0 时不写（AC-M1/M2）；实算在投影处
 * （lib/brief-history-projection），本组件只收瘦身形状，完整对象不进 flight。
 */

/** AC-S1 原文文案（契约 §5 与 PRD §4 同款，逐字使用） */
export const BRIEF_HISTORY_EMPTY_COPY = '还没有历史简报，明天再来看看'

/**
 * 加载骨架：纯静态、无数据依赖。
 * AC-S2 要求带 aria-busy="true"，供加载中断言（W316 方案 A：route 延迟 1500ms 捕获窗口）。
 */
export function BriefTimelineSkeleton() {
  return (
    <section aria-label="历史简报" aria-busy="true" data-testid="brief-timeline-skeleton">
      <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">
        <CalendarDays className="h-5 w-5 text-muted-foreground" aria-hidden /> 最近几天的简报
      </h2>
      <div className="space-y-3">
        {[0, 1].map((i) => (
          <div key={i} className="rounded-xl border bg-card p-4">
            <div className="h-4 w-28 animate-pulse rounded bg-muted" />
            <div className="mt-2 h-3 w-full animate-pulse rounded bg-muted/60" />
            <div className="mt-1.5 h-3 w-2/3 animate-pulse rounded bg-muted/60" />
          </div>
        ))}
      </div>
    </section>
  )
}

/** 单日条目：日期头 + 新收录 + 热榜精选摘要 */
function TimelineDay({ day }: { day: BriefTimelineDay }) {
  // R2：计数由投影时数组长度实算（lib/brief-history-projection），≤0 不写
  const newCount = day.newSiteCount
  const pickCount = day.hotPickCount
  return (
    <li id={`brief-${day.date}`} className="scroll-mt-20 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <CalendarDays className="h-4 w-4 text-muted-foreground" aria-hidden />
          {/* AC-D1：日期直接取 daily_briefs.date 原值，不做时区换算 */}
          <time dateTime={day.date}>{day.date}</time>
        </h3>
        <Link href={`/brief/${day.date}`} className="text-[11px] font-medium text-link hover:underline">
          看这一天详情
        </Link>
        {/* 计数由数组长度实算；为 0 时整段不渲染（AC-M2） */}
        {newCount > 0 || pickCount > 0 ? (
          <p className="text-[11px] text-muted-foreground">
            {/* 口径与下方分区一致（fullscan-1211 ⑨）：recent 档是同一批
                最近收录在多日简报里重复出现，日期头写「新收录」会误读成
                每天真有新增。 */}
            {newCount > 0 ? `${day.newSitesScope === 'today' ? '新收录' : '最近收录'} ${newCount} 个` : null}
            {newCount > 0 && pickCount > 0 ? ' · ' : null}
            {pickCount > 0 ? `热榜精选 ${pickCount} 条` : null}
          </p>
        ) : null}
      </div>

      {/* AC-D4：开场白原样透传，openingMode 标明来源（ai / template），不二次编造 */}
      {day.opening ? (
        <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{humanizeBriefOpening(day.opening)}</p>
      ) : null}

      {/* AC-D3：新收录如实标注口径——today 才写「今日」，否则写「最近」 */}
      {newCount > 0 ? (
        <div className="mt-2.5">
          <p className="text-[11px] font-medium text-muted-foreground">
            {day.newSitesScope === 'today' ? '今日新收录' : '最近收录'}
          </p>
          <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
            {day.newSites.map((site) => (
              <li key={site.id} className="min-w-0">
                <Link href={siteDetailPath(site)} className="text-link hover:underline">
                  {site.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {pickCount > 0 ? (
        <ul className="mt-2 space-y-1 text-xs">
          {day.hotPicks.map((pick) => (
            <li key={`${pick.source}-${pick.rank}`} className="flex items-start gap-1.5">
              <span className="shrink-0 font-mono text-muted-foreground">{pick.rank}</span>
              <a
                href={safeHref(pick.url)}
                target="_blank"
                rel="nofollow noopener noreferrer"
                className="min-w-0 flex-1 truncate text-link hover:underline"
              >
                {pick.title}
                <ExternalLink className="ml-1 inline h-3 w-3" aria-hidden />
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  )
}

/**
 * 续拉合并：按 date 去重，保持倒序（服务端已倒序，合并只防重叠日）。
 */
export function mergeHistoryDays(
  existing: BriefTimelineDay[],
  incoming: BriefTimelineDay[],
): BriefTimelineDay[] {
  const seen = new Set(existing.map((d) => d.date))
  return [...existing, ...incoming.filter((d) => !seen.has(d.date))]
}

/**
 * 时间线区块。
 *
 * history === null 时返回 null：不在本组件里写降级文案，
 * 让页面既有的降级壳统一承担（AC-S3），避免同一故障出现两套说法。
 *
 * 「加载更早」经 BFF /api/brief/history 以 beforeDate 续拉（D-13）；
 * 失败显可重试错误，不把故障冒充「没有更早」。
 */
export function BriefTimeline({ history }: { history: BriefTimelineHistory | null }) {
  const [days, setDays] = useState<BriefTimelineDay[]>(history?.days ?? [])
  const [hasMore, setHasMore] = useState(history?.hasMore ?? false)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  if (history === null) return null

  const loadEarlier = async () => {
    const last = days[days.length - 1]
    if (!last || loading) return
    setLoading(true)
    setLoadError(null)
    try {
      const res = await fetch(`/api/brief/history?beforeDate=${encodeURIComponent(last.date)}&limit=14`)
      const body = (await res.json().catch(() => { /* 非 JSON 响应按加载失败处理，下行统一报错 */ return null })) as { days?: Parameters<typeof projectBriefHistoryDay>[0][]; hasMore?: boolean; error?: string; message?: string } | null
      if (!res.ok || !body || !('days' in body)) {
        throw new Error((body && 'message' in body && body.message) || (body && 'error' in body && body.error) || '加载失败，请稍后重试')
      }
      setDays((prev) => mergeHistoryDays(prev, (body.days ?? []).map(projectBriefHistoryDay)))
      setHasMore(body.hasMore ?? false)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : '加载失败，请稍后重试')
    } finally {
      setLoading(false)
    }
  }

  return (
    <section aria-label="历史简报">
      <h2 className="mb-1 flex items-center gap-2 text-base font-semibold">
        <CalendarDays className="h-5 w-5 text-muted-foreground" aria-hidden /> 最近几天的简报
      </h2>
      {/* R1：措辞只说按天，不说实时/快讯 */}
      <p className="mb-3 text-xs text-muted-foreground">
        每日一版，按天往回看；这里放的是那一天的快照，不用今天的数据重算。当天还没生成简报是正常的。
      </p>

      {days.length > 1 ? (
        // 日期跳转行：历史只有列表没有切换控件时，逐日锚点是最小可用导航
        <nav aria-label="按日期跳转" className="mb-3 flex flex-wrap gap-1.5">
          {days.map((day) => (
            <a
              key={day.date}
              href={`#brief-${day.date}`}
              className="rounded-full border border-border/60 bg-background/60 px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-primary/30 hover:text-foreground"
            >
              {day.date}
            </a>
          ))}
        </nav>
      ) : null}

      {days.length === 0 ? (
        // AC-S1：空态文案，不渲染空白列表、不报错、无 role=alert
        <p className="rounded-xl border border-dashed bg-card/50 p-4 text-sm text-muted-foreground">
          {BRIEF_HISTORY_EMPTY_COPY}
        </p>
      ) : (
        <ul className="space-y-3">
          {days.map((day) => (
            <TimelineDay key={day.date} day={day} />
          ))}
        </ul>
      )}

      {/* 「加载更早」：还有更早记录时可续拉（D-13） */}
      {hasMore && days.length > 0 ? (
        <div className="mt-3">
          <button
            type="button"
            onClick={loadEarlier}
            disabled={loading}
            className="rounded-lg border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:border-primary/40 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? '加载中…' : '加载更早的简报'}
          </button>
          {loadError ? (
            <p role="alert" className="mt-2 text-xs text-destructive-text">
              {loadError}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
