/**
 * A4 决策对比台 SSR 视图（无 'use client'，首字节 HTML 直出完整对比表与失效平替）。
 *
 * 纪律：
 *   - 只呈现站内真实证据，无证据格统一显「暂无证据」，不推测、不打分、不设赢家；
 *   - 失效站顶部显著展示自动匹配的平替与触发原因说明（含 7 天可达区分与快照恢复）；
 *   - 桌面端（lg+）定宽 table-fixed 并排对照，移动端卡片堆叠，零横向溢出；
 *   - 全站图片/图标容器直角（rounded-none）；仅使用语义主题 Token。
 */
import Link from 'next/link'
import { AlertTriangle, ExternalLink } from 'lucide-react'
import { SiteFavicon } from '@/components/site-favicon'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { safeHref } from '@/lib/safe-url'
import { cn } from '@/lib/utils'
import {
  COMPARE_DESK_DIMENSIONS,
  COMPARE_DESK_NO_EVIDENCE,
  type CompareDeskDedupedRef,
  type CompareDeskMatrix,
  type CompareDeskSite,
  type CompareEvidenceCell,
} from '@/lib/compare-desk'

function cellToneClass(cell: CompareEvidenceCell): string {
  if (cell.status === 'broken') return 'text-destructive-text font-semibold'
  if (cell.status === 'caution') return 'text-pinned-foreground font-medium'
  if (cell.status === 'missing') return 'text-muted-foreground'
  return 'text-foreground font-medium'
}

function statusBadge(cell: CompareEvidenceCell): { label: string; className: string } | null {
  if (cell.status === 'broken') {
    return {
      label: '已失效',
      className: 'border-destructive/30 bg-destructive/15 text-destructive-text',
    }
  }
  if (cell.stale) {
    return {
      label: '可能过期',
      className: 'border-pinned/30 bg-pinned/10 text-pinned-foreground',
    }
  }
  return null
}

function formatTimestampLabel(cell: CompareEvidenceCell): string {
  if (!cell.updatedAt) return '暂无时间'
  if (cell.timestampKind === 'verified') return `核验于 ${cell.updatedAt}`
  if (cell.timestampKind === 'checked') return `巡检于 ${cell.updatedAt}`
  return `记录更新于 ${cell.updatedAt}（非独立核验）`
}

function EvidenceCellView({ cell }: { cell: CompareEvidenceCell }) {
  const badge = statusBadge(cell)
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={cn('text-sm break-words leading-snug', cellToneClass(cell))}>
          {cell.value}
        </span>
        {badge && (
          <span
            className={cn(
              'inline-flex items-center rounded border px-1.5 py-px text-[11px] font-semibold',
              badge.className,
            )}
          >
            {badge.label}
          </span>
        )}
      </div>
      <div className="text-[11px] leading-relaxed text-muted-foreground break-words">
        {cell.value === COMPARE_DESK_NO_EVIDENCE
          ? (
            <>
              <span>来源：{cell.source}</span>
              <span> · 站内暂无真实字段，不推测不打分</span>
            </>
          )
          : (
            <>
              <span>来源：{cell.source}</span>
              <span> · {formatTimestampLabel(cell)}</span>
            </>
          )}
      </div>
      {cell.note && (
        <p className="text-[11px] leading-snug text-muted-foreground break-words">{cell.note}</p>
      )}
    </div>
  )
}

function SiteColumnHeader({ site }: { site: CompareDeskSite }) {
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex items-start gap-2.5 min-w-0">
        <div className="w-8 h-8 shrink-0 border border-border/60 bg-background rounded-none overflow-hidden flex items-center justify-center">
          <SiteFavicon
            title={site.title}
            url={site.url}
            icon={site.iconKey ?? undefined}
            className="w-8 h-8 object-contain rounded-none"
          />
        </div>
        <div className="min-w-0 flex-1">
          <Link
            href={site.detailPath}
            className="inline-flex min-h-11 items-center text-sm font-semibold text-foreground hover:text-primary hover:underline break-words"
          >
            {site.title}
          </Link>
          <p className="text-[11px] text-muted-foreground truncate">
            {site.categoryTitle ?? '未分类'}
            {site.dataSource === 'navigation-seed' ? ' · 种子快照（未实时核验）' : ''}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <SiteOutboundLink
          siteId={site.id}
          href={safeHref(site.url)}
          title={site.title}
          icon={site.iconKey ?? undefined}
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center gap-1 rounded-md border border-border/70 bg-background px-2.5 text-foreground hover:text-primary hover:border-primary/40"
        >
          <span>官网</span>
          <ExternalLink className="w-3 h-3" aria-hidden />
        </SiteOutboundLink>
        <Link
          href={site.detailPath}
          className="inline-flex min-h-11 items-center rounded-md border border-border/70 bg-background px-2.5 text-muted-foreground hover:text-primary hover:border-primary/40"
        >
          详情
        </Link>
      </div>
    </div>
  )
}

function BrokenAlternativesBanner({ site }: { site: CompareDeskSite }) {
  const notice = site.brokenNotice
  if (!notice.isBroken) return null
  return (
    <section
      aria-label={`${site.title} 失效平替说明`}
      className="rounded-xl border border-destructive/30 bg-destructive/15 p-4 space-y-3"
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-destructive-text" aria-hidden />
        <div className="min-w-0 space-y-1">
          <h2 className="text-sm font-bold text-destructive-text break-words">
            {notice.headline}
          </h2>
          <p className="text-xs leading-relaxed text-foreground break-words">
            {notice.explanation}
          </p>
        </div>
      </div>
      {notice.alternatives.length > 0 && (
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {notice.alternatives.map((alt) => (
            <li
              key={alt.id}
              className="rounded-lg border border-border/70 bg-card px-3 py-2 flex flex-col gap-1 min-w-0"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Link
                  href={alt.detailPath}
                  className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline break-words"
                >
                  {alt.title}
                </Link>
                <span
                  className={cn(
                    'inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-medium',
                    alt.reachabilityVerified
                      ? 'border-success/30 bg-success/10 text-success-foreground'
                      : !alt.statusVerified
                        ? 'border-pinned/30 bg-pinned/10 text-pinned-foreground'
                        : 'border-border/70 bg-muted/60 text-muted-foreground',
                  )}
                >
                  {alt.reachabilityVerified
                    ? '近 7 天可达'
                    : !alt.statusVerified
                      ? alt.statusSource === 'seed'
                        ? '种子候选 · 待核验'
                        : '状态待核验'
                      : '存活待核实'}
                </span>
              </div>
              <p className="text-[11px] text-muted-foreground break-words">
                来源：{alt.matchSource}
                {alt.note ? ` · ${alt.note}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
      {notice.waybackUrl && (
        <div>
          <a
            href={safeHref(notice.waybackUrl)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border/70 bg-card px-3 text-xs font-medium text-foreground hover:text-primary"
          >
            <span>查看历史网页快照</span>
            <ExternalLink className="w-3.5 h-3.5" aria-hidden />
          </a>
        </div>
      )}
    </section>
  )
}

export function CompareDeskView({
  matrix,
  missingRefs,
  truncatedRefs = [],
  dedupedRefs = [],
  hubDegraded = false,
}: {
  matrix: CompareDeskMatrix
  missingRefs: string[]
  truncatedRefs?: string[]
  dedupedRefs?: CompareDeskDedupedRef[]
  hubDegraded?: boolean
}) {
  const brokenSites = matrix.sites.filter((s) => s.brokenNotice.isBroken)
  const hasSeedSite = hubDegraded || matrix.sites.some((s) => s.dataSource === 'navigation-seed')
  const colCount = matrix.sites.length

  return (
    <div className="space-y-5 min-w-0">
      {truncatedRefs.length > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/15 px-4 py-3 text-xs leading-relaxed text-destructive-text break-words space-y-1"
        >
          <p className="font-semibold">已拒绝渲染对比表：请求站点数超过 4 站上限</p>
          <p>
            超出上限的站点引用：{truncatedRefs.join('、')}。请在上方移除多余站点，仅保留 2–4 个站点后再对比（不静默截断）。
          </p>
        </div>
      )}

      {dedupedRefs.length > 0 && (
        <div
          role="status"
          className="rounded-xl border border-primary/40 bg-primary/5 px-4 py-3 text-xs leading-relaxed text-foreground break-words"
        >
          已合并指向同一站点的重复引用：
          {dedupedRefs.map((d) => `「${d.ref}」→「${d.canonicalRef}」（${d.title}）`).join('、')}。
        </div>
      )}

      {hasSeedSite && truncatedRefs.length === 0 && (
        <div
          role="status"
          className="rounded-xl border border-pinned/30 bg-pinned/10 px-4 py-3 text-xs leading-relaxed text-pinned-foreground break-words"
        >
          降级提示：中枢接口暂不可达或未同步，部分站点/建议已回退本地 navigation.json 种子快照。
          种子不含实时 status/health 与独立核验字段，暂无法据此判定站点当前是否失效。
        </div>
      )}

      {missingRefs.length > 0 && truncatedRefs.length === 0 && (
        <div
          role="status"
          className="rounded-xl border border-pinned/30 bg-pinned/10 px-4 py-3 text-xs text-pinned-foreground break-words"
        >
          未在站内找到以下站点引用，未纳入对比：{missingRefs.join('、')}
        </div>
      )}

      {brokenSites.length > 0 && truncatedRefs.length === 0 && (
        <div className="space-y-3">
          {brokenSites.map((site) => (
            <BrokenAlternativesBanner key={site.id} site={site} />
          ))}
        </div>
      )}

      {truncatedRefs.length === 0 && colCount >= 2 && (
        <>
          {/* 桌面端（lg+）：定宽并排对照表，零横向溢出 */}
          <div className="hidden lg:block rounded-xl border border-border/70 bg-card overflow-hidden">
            <table className="w-full table-fixed border-collapse text-left">
              <thead>
                <tr className="border-b border-border/70 bg-muted/40 align-top">
                  <th scope="col" className="w-36 p-4 text-xs font-semibold text-muted-foreground">
                    对比维度
                  </th>
                  {matrix.sites.map((site) => (
                    <th key={site.id} scope="col" className="p-4 border-l border-border/60 align-top">
                      <SiteColumnHeader site={site} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {COMPARE_DESK_DIMENSIONS.map((dim) => {
                  const differs = matrix.diffByDimension[dim.key]
                  return (
                    <tr key={dim.key} className={cn(differs && 'bg-primary/5')}>
                      <th scope="row" className="p-4 align-top text-xs font-semibold text-muted-foreground">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>{dim.label}</span>
                          {differs && (
                            <span className="inline-flex items-center rounded border border-primary/40 bg-primary/10 px-1.5 py-px text-[11px] font-semibold text-primary">
                              差异
                            </span>
                          )}
                        </div>
                      </th>
                      {matrix.sites.map((site) => (
                        <td key={site.id} className="p-4 align-top border-l border-border/60 min-w-0">
                          <EvidenceCellView cell={site.cells[dim.key]} />
                        </td>
                      ))}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* 移动端 / 窄屏：单列卡片堆叠，零横向溢出 */}
          <div className="grid grid-cols-1 gap-4 lg:hidden">
            {matrix.sites.map((site) => (
              <article
                key={site.id}
                aria-label={`${site.title} 对比证据卡片`}
                className="rounded-xl border border-border/70 bg-card p-4 space-y-4 min-w-0"
              >
                <div className="border-b border-border/60 pb-3">
                  <SiteColumnHeader site={site} />
                </div>
                <dl className="space-y-3">
                  {COMPARE_DESK_DIMENSIONS.map((dim) => {
                    const differs = matrix.diffByDimension[dim.key]
                    return (
                      <div
                        key={dim.key}
                        className={cn(
                          'rounded-lg px-3 py-2.5 space-y-1',
                          differs ? 'border border-primary/40 bg-primary/5' : 'bg-muted/30',
                        )}
                      >
                        <dt className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                          <span>{dim.label}</span>
                          {differs && (
                            <span className="inline-flex items-center rounded border border-primary/40 bg-primary/10 px-1.5 py-px text-[11px] font-semibold text-primary">
                              差异
                            </span>
                          )}
                        </dt>
                        <dd>
                          <EvidenceCellView cell={site.cells[dim.key]} />
                        </dd>
                      </div>
                    )
                  })}
                </dl>
              </article>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs leading-relaxed text-muted-foreground">
            <p className="min-w-0">
              说明：高亮「差异」仅表示各站字段值不同，不代表优劣排名；「{COMPARE_DESK_NO_EVIDENCE}」表示站内尚无对应真实字段，不猜测、不打分。
            </p>
            <Link
              href={`/compare?siteIds=${matrix.sites.map((s) => encodeURIComponent(s.id)).join(',')}`}
              className="inline-flex min-h-11 items-center rounded-md border border-border/70 bg-card px-3 text-xs font-medium text-primary hover:border-primary/40 hover:underline shrink-0"
            >
              前往收藏横向对比
            </Link>
          </div>
        </>
      )}
    </div>
  )
}
