'use client'

/**
 * 收藏体检区块（/favorites 页内，2026-12-30 同行研究落地）。
 *
 * 只增强现有收藏页，不新增路由/导航入口：汇总失效（巡检持续不可达，
 * 带巡检日期 + /similar 平替入口）、巡检异常、重复（规范化 URL 本机
 * 判定）、未核查（自定义/导入网址不做服务端探测，给手动打开）。
 * 久未访问同屏已有横幅与专页承接，这里不重复。
 *
 * 只提示、绝不自动删除或替换：本组件不调用任何收藏写操作，处置由
 * 用户自己在下方收藏列表里做。目录站健康信号走已有 decision-batch
 * 批量端点（useSiteSignals，与卡片信号同源同缓存），单次最多核查
 * 600 条目录收藏，超出部分如实计入未核查并注明。
 */
import { useMemo, useState } from 'react'
import Link from 'next/link'
import { Activity, ChevronDown, ChevronUp, Copy, ExternalLink, HelpCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { safeHref } from '@/lib/safe-url'
import { useSiteSignals } from '@/lib/site-signals'
import {
  buildFavoritesHealthReport,
  isCatalogFavoriteId,
  type FavoriteHealthItem,
  type FavoriteHealthSignal,
} from '@/lib/favorites-health'

/** 单次体检最多向服务端核查的目录收藏数（3 批 decision-batch）。 */
const MAX_PROBED_FAVORITES = 600
/** 每类清单默认展示条数，其余折叠计数，避免区块压过收藏列表本身。 */
const LIST_PREVIEW = 5

function formatCheckedDate(ts: number | null): string | null {
  if (!ts) return null
  return new Date(ts).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })
}

export function FavoritesHealthSection({ items }: { items: readonly FavoriteHealthItem[] }) {
  const [expanded, setExpanded] = useState(false)

  const catalogIds = useMemo(
    () => items.filter((i) => isCatalogFavoriteId(i.siteId)).map((i) => i.siteId),
    [items],
  )
  const probedIds = useMemo(() => catalogIds.slice(0, MAX_PROBED_FAVORITES), [catalogIds])
  const signals = useSiteSignals(probedIds)

  const report = useMemo(() => {
    const byId = new Map<string, FavoriteHealthSignal>()
    for (const [id, signal] of signals) byId.set(id, signal.health)
    return buildFavoritesHealthReport(items, byId)
  }, [items, signals])

  if (items.length === 0) return null

  const issueCount =
    report.broken.length + report.suspect.length + report.duplicateExtraCount
  const truncated = catalogIds.length > probedIds.length
  const preview = <T,>(list: T[]): T[] => (expanded ? list : list.slice(0, LIST_PREVIEW))
  const hasMore =
    report.broken.length > LIST_PREVIEW ||
    report.suspect.length > LIST_PREVIEW ||
    report.duplicates.length > LIST_PREVIEW ||
    report.unchecked.length > LIST_PREVIEW

  return (
    <section
      aria-label="收藏体检"
      className="rounded-xl border border-border/70 bg-card/50 p-3 space-y-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          <Activity className="h-3.5 w-3.5" aria-hidden />
          收藏体检
        </span>
        <span className="text-xs text-muted-foreground">
          共 {report.total} 条，已核查 {report.checkedCount} 条
          {report.broken.length > 0 ? ` · 失效 ${report.broken.length}` : ''}
          {report.suspect.length > 0 ? ` · 巡检异常 ${report.suspect.length}` : ''}
          {report.duplicateExtraCount > 0 ? ` · 重复多余 ${report.duplicateExtraCount}` : ''}
          {report.unchecked.length > 0 ? ` · 未核查 ${report.unchecked.length}` : ''}
        </span>
      </div>

      {issueCount === 0 && report.unchecked.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          收藏都健康：没有失效或重复的。体检只提示、不会自动删除任何收藏。
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          以下只是提示、不会自动删除或替换任何收藏，怎么处理由你决定。
          {truncated
            ? `目录收藏超过 ${MAX_PROBED_FAVORITES} 条，本次只核查了前 ${MAX_PROBED_FAVORITES} 条，其余计入未核查。`
            : ''}
        </p>
      )}

      {report.broken.length > 0 && (
        <ul className="space-y-1.5">
          {preview(report.broken).map((item) => {
            const date = formatCheckedDate(item.lastCheckedAt)
            return (
              <li key={item.siteId} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium text-destructive-text">失效</span>
                <span className="min-w-0 truncate">{item.title}</span>
                <span className="text-muted-foreground">
                  巡检持续不可达{date ? `（最近巡检 ${date}）` : ''}
                </span>
                {item.similarPath && (
                  <Link
                    href={item.similarPath}
                    className="font-medium underline underline-offset-2 hover:text-foreground"
                  >
                    看平替
                  </Link>
                )}
                <a
                  href={safeHref(item.href)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-muted-foreground underline underline-offset-2 hover:text-foreground"
                >
                  手动打开
                  <ExternalLink className="h-3 w-3" aria-hidden />
                </a>
              </li>
            )
          })}
        </ul>
      )}

      {report.suspect.length > 0 && (
        <ul className="space-y-1.5">
          {preview(report.suspect).map((item) => {
            const date = formatCheckedDate(item.lastCheckedAt)
            return (
              <li key={item.siteId} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium text-amber-700 dark:text-amber-400">巡检异常</span>
                <span className="min-w-0 truncate">{item.title}</span>
                <span className="text-muted-foreground">
                  {item.label}
                  {date ? `（最近巡检 ${date}）` : ''}，不等于失效，可手动打开确认
                </span>
                <a
                  href={safeHref(item.href)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-muted-foreground underline underline-offset-2 hover:text-foreground"
                >
                  手动打开
                  <ExternalLink className="h-3 w-3" aria-hidden />
                </a>
              </li>
            )
          })}
        </ul>
      )}

      {report.duplicates.length > 0 && (
        <ul className="space-y-1.5">
          {preview(report.duplicates).map((group) => (
            <li key={group.fingerprint} className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1 font-medium text-muted-foreground">
                <Copy className="h-3 w-3" aria-hidden />
                重复
              </span>
              <span className="min-w-0 truncate">
                {group.items.map((i) => i.title).join(' / ')}
              </span>
              <span className="text-muted-foreground">
                共 {group.items.length} 条指向同一网址，建议保留最早收藏的一条
              </span>
            </li>
          ))}
        </ul>
      )}

      {report.unchecked.length > 0 && (
        <ul className="space-y-1.5">
          {preview(report.unchecked).map((item) => (
            <li key={item.siteId} className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1 font-medium text-muted-foreground">
                <HelpCircle className="h-3 w-3" aria-hidden />
                未核查
              </span>
              <span className="min-w-0 truncate">{item.title}</span>
              <span className="text-muted-foreground">
                {item.reason === 'custom'
                  ? '自定义/导入网址不做服务端探测'
                  : '暂无巡检数据'}
              </span>
              <a
                href={safeHref(item.href)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                手动打开
                <ExternalLink className="h-3 w-3" aria-hidden />
              </a>
            </li>
          ))}
        </ul>
      )}

      {hasMore && (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
        >
          {expanded ? (
            <>
              收起 <ChevronUp className="ml-1 h-3.5 w-3.5" aria-hidden />
            </>
          ) : (
            <>
              展开全部 <ChevronDown className="ml-1 h-3.5 w-3.5" aria-hidden />
            </>
          )}
        </Button>
      )}
    </section>
  )
}
