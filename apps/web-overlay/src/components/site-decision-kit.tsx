'use client'

/**
 * 详情页首屏决策五件套（U-4/U-8）：价格 / 健康 / 名次 / 截图 / 适合谁
 * + 决策要点与 FAQ。全部信号来自中枢真实数据（/api/sites/:id/decision
 * 与站点自身字段），无数据格子明说「暂无…」，不拿占位冒充事实：
 * 截图无资产时是「图标 + 暂无截图」，不是假图。
 *
 * decision 为 null（中枢取数失败）时整块只渲染能从站点字段真实推出的
 * 部分（适合谁），其余格子明说「暂时取不到」，不把故障说成无数据。
 */
import { CircleDollarSign, Heart, LineChart, Trophy, Users } from 'lucide-react'
import { cn } from '@/lib/utils'
import { safeHref } from '@/lib/safe-url'
import { jsonLdScript } from '@/lib/seo/json-ld'
import { useCspNonce } from '@/lib/csp-nonce-hook'
import { healthDotClass, siteHealthState } from '@/lib/site-health'
import { useIsFavorite } from '@/hooks/useFavorites'
import { useState } from 'react'
import { TrustBadges } from '@/components/trust-badge'
import { filterServerTrustBadges, isInternalTrustAnomalyRepo, resolveTrustBadges } from '@/lib/trust-badge'
import {
  ALT_ATTRIBUTION_KEY,
  buildAlternativeDirectAnswer,
  buildDecisionFaq,
  faqPageJsonLd,
  buildSuitabilityLine,
  platformLabelsOf,
  popularityDisplay,
  pricingDisplay,
  rankDisplay,
  toolFactRows,
  trendDisplay,
  type AlternativeCandidate,
  type SiteDecision,
} from '@/lib/site-decision'
import type { HubSite } from '@/lib/navhub-api/types'
import { buildFactReportDetail } from '@/lib/site-report'
import { writeSessionJson } from '@/lib/browser-storage'

/** 平替内链点击写跨页归因（轮次20）：目标页主出站消费一次；无 siteId 不写 */
function rememberAltAttribution(siteId: string | null | undefined, source: 'detail_alt_answer' | 'detail_alt_list') {
  if (!siteId) return
  // 存储不可用时 writeSessionJson 返回 false，放弃归因不阻断导航
  writeSessionJson(ALT_ATTRIBUTION_KEY, { targetSiteId: siteId, source, at: Date.now() })
}

function KitCell({
  icon,
  label,
  value,
  sub,
  muted = false,
}: {
  icon: React.ReactNode
  label: string
  value: React.ReactNode
  sub?: string | null
  muted?: boolean
}) {
  return (
    <div className="rounded-xl border border-border/70 bg-card px-3 py-2.5 shadow-2xs min-w-0">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        {icon}
        <span>{label}</span>
      </div>
      <div
        className={cn(
          'mt-1 text-sm font-semibold leading-snug break-words',
          muted ? 'text-muted-foreground font-medium' : 'text-foreground',
        )}
      >
        {value}
      </div>
      {sub ? <div className="mt-0.5 text-[11px] text-muted-foreground leading-snug">{sub}</div> : null}
    </div>
  )
}

function screenshotSrc(key: string | null): string | null {
  if (!key) return null
  const v = key.trim()
  if (/^https?:\/\//i.test(v) || v.startsWith('/')) return v
  return null
}

export function SiteDecisionKit({
  site,
  decision,
  categoryTitle,
  categorySlug = null,
  alternatives,
  onReportFact,
}: {
  site: HubSite
  decision: SiteDecision | null
  categoryTitle: string | null
  /** 分类 slug（FAQ 分类问拼分类页路由；无则该句不拼路由） */
  categorySlug?: string | null
  /** 真实替代关系（relations 的 alternative），无则空数组 */
  alternatives: AlternativeCandidate[]
  /** 核验事实纠错入口：传入预填详情，由详情页打开既有纠错弹窗；不传则不渲染 */
  onReportFact?: (detail: string) => void
}) {
  const cspNonce = useCspNonce()
  // 收藏后站内收藏数即时刷新：服务端 favoritesCount 是 SSR 快照，
  // 本地收藏态变化时按相对首帧的增减乐观修正（不编造绝对数）。
  const isFavorite = useIsFavorite(site.id)
  const [initialFavorite] = useState(isFavorite)
  const displayFavoritesCount = decision
    ? Math.max(0, decision.favoritesCount + (isFavorite === initialFavorite ? 0 : isFavorite ? 1 : -1))
    : 0
  const pricing = pricingDisplay(decision?.pricing ?? null)
  const rank = rankDisplay(decision?.categoryRank ?? null)
  // 健康格与趋势/FAQ 必须同一份最新数据：decision.health 是最新巡检，
  // site.health 可能停在旧缓存时点，两者并排会自相矛盾。审计字段保留。
  const healthState = siteHealthState(
    decision
      ? {
          ...site.health,
          ok: decision.health.ok ?? undefined,
          httpStatus: decision.health.httpStatus,
          latencyMs: decision.health.latencyMs,
          lastCheckedAt: decision.health.lastCheckedAt,
        }
      : site.health,
  )
  const trend = decision ? trendDisplay(decision.health) : null
  const suitability = buildSuitabilityLine({
    tags: site.tags ?? [],
    categoryTitle,
    platformLabels: platformLabelsOf(site.facets),
  })
  const factRows = toolFactRows(decision?.toolFacts)
  const popularity = popularityDisplay(decision?.popularity)
  const shot = screenshotSrc(decision?.screenshotKey ?? site.screenshotKey ?? null)
  const directAnswer = buildAlternativeDirectAnswer({
    title: site.title,
    ownFacts: decision?.toolFacts,
    alternatives,
  })
  const faq = decision
    ? buildDecisionFaq(decision, {
        title: site.title,
        alternativeTitles: alternatives.map((a) => a.title),
        url: site.url,
        subLinkTitles: (site.actions ?? []).map((a) => a.label),
        categoryTitle,
        categorySlug,
        siteStatus: site.status,
        facets: site.facets,
      })
    : []

  const isHealthStale = decision?.health.freshness === 'stale'
  const isBrokenHealthConflict = site.status === 'broken' && healthState?.tone === 'ok'
  const healthValue = isBrokenHealthConflict
    ? '已标记失效'
    : decision
      ? decision.health.ok === null || !decision.health.lastCheckedAt || decision.health.freshness === 'unchecked'
        ? '尚未巡检'
        : isHealthStale
          ? `${healthState?.label ?? '历史记录'}（已过期）`
          : (healthState?.label ?? '检测异常')
      : (healthState?.label ?? '暂时取不到')
  const staleCheckedDate =
    decision?.health.lastCheckedAt
      ? new Date(decision.health.lastCheckedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })
      : null
  const healthStaleNote = isHealthStale
    ? staleCheckedDate
      ? `巡检已过期（最近巡检 ${staleCheckedDate}），结果仅供参考`
      : '巡检已过期，结果仅供参考'
    : null
  const healthAgeDays =
    decision?.health.freshness === 'fresh' && typeof decision.health.checkedAgeMs === 'number' && Number.isFinite(decision.health.checkedAgeMs)
      ? Math.max(0, Math.floor(decision.health.checkedAgeMs / 86_400_000))
      : null
  const healthAgeSuffix = healthAgeDays !== null ? (healthAgeDays === 0 ? ' · 今日巡检' : ` · ${healthAgeDays} 天前巡检`) : ''
  const healthSub = isBrokenHealthConflict
    ? staleCheckedDate
      ? `站内已标记失效（历史巡检 ${staleCheckedDate} 仅供参考）`
      : '站内已标记失效，历史巡检记录仅供参考'
    : decision
      ? (healthStaleNote ??
        (trend ? `${trend}${healthAgeSuffix}` : null) ??
        (decision.health.lastCheckedAt
          ? `最近巡检 ${new Date(decision.health.lastCheckedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}${healthAgeSuffix}`
          : '暂无巡检记录'))
      : '决策数据暂时取不到'

  const verifiedFactCount = factRows.filter((r) => r.verified && !r.stale).length
  const blockedAnomalyRepo = isInternalTrustAnomalyRepo(site.url)
  const trustBadgeInput = {
    url: site.url,
    health:
      site.status === 'broken'
        ? null
        : decision
          ? {
              ok: decision.health.ok,
              httpStatus: decision.health.httpStatus,
              trend: decision.health.trend,
              freshness: decision.health.freshness,
              lastCheckedAt: decision.health.lastCheckedAt,
            }
          : null,
    popularity: decision?.popularity ?? null,
    verifiedFactCount,
    includeFactsCount: true,
  }
  const hasPopularityBadge = resolveTrustBadges(trustBadgeInput).some((b) => b.kind === 'popularity')
  const serverTrustBadges = filterServerTrustBadges(decision?.trustBadges, {
    url: site.url,
    status: site.status,
    health: decision?.health ?? null,
    popularity: decision?.popularity ?? null,
    toolFacts: decision?.toolFacts ?? null,
    favoritesCount: decision?.favoritesCount,
  })

  return (
    <section aria-label="决策摘要" className="space-y-3.5">
      {/* 结论层（先结论后证据）：首选平替直答 → 适合谁+截图（有真图时）→ 真实信任徽标/全网知名度 */}
      <div data-decision-layer="conclusion" className="space-y-2.5">
        {directAnswer && (
          <div className="rounded-xl border border-border/70 border-l-2 border-l-primary bg-card px-3.5 py-3 shadow-2xs">
            <h2 className="text-sm font-semibold text-foreground">
              {site.title} 的首选平替：
              {directAnswer.topHref ? (
                <a href={safeHref(directAnswer.topHref)} className="text-primary hover:underline" onClick={() => rememberAltAttribution(directAnswer.topSiteId, 'detail_alt_answer')}>
                  {directAnswer.topTitle}
                </a>
              ) : (
                directAnswer.topTitle
              )}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-foreground">
              {directAnswer.reasons.join('；')}。{directAnswer.notFor}。
            </p>
            {directAnswer.runnersUp.length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                次选：
                {directAnswer.runnersUp.map((r, i) => (
                  <span key={r.title}>
                    {i > 0 ? '、' : ''}
                    {r.href ? (
                      <a href={safeHref(r.href)} className="text-primary hover:underline" onClick={() => rememberAltAttribution(r.siteId, 'detail_alt_answer')}>{r.title}</a>
                    ) : (
                      r.title
                    )}
                  </span>
                ))}
              </p>
            )}
            <p className="mt-1 text-[11px] text-muted-foreground">
              {directAnswer.basis}
              {directAnswer.verifiedAt ? `核验于 ${directAnswer.verifiedAt}，据官网。` : ''}
              <a href="/about#trust" className="text-primary hover:underline">排序与付费隔离规则</a>
            </p>
          </div>
        )}

        <div className={shot ? 'grid grid-cols-1 sm:grid-cols-[1fr_220px] gap-2.5' : 'grid grid-cols-1 gap-2.5'}>
          <div className="rounded-xl border border-border/70 bg-card px-3.5 py-3 shadow-2xs min-w-0 flex flex-col justify-between gap-2.5">
            <div>
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <Users className="w-3.5 h-3.5" aria-hidden />
                <span>适合谁</span>
              </div>
              <p className="mt-1 text-sm leading-relaxed text-foreground">{suitability}</p>
              {alternatives.length > 0 && (
                <p className="mt-2 text-xs text-muted-foreground leading-relaxed">
                  平替与同类替代：
                  {alternatives.slice(0, 5).map((a, i) => (
                    <span key={a.title}>
                      {i > 0 ? '、' : ''}
                      {a.href ? (
                        <a href={safeHref(a.href)} className="text-primary hover:underline" onClick={() => rememberAltAttribution(a.siteId, 'detail_alt_list')}>
                          {a.title}
                        </a>
                      ) : (
                        a.title
                      )}
                    </span>
                  ))}
                </p>
              )}
            </div>

            <div className="pt-2 border-t border-border/50 space-y-1.5">
              <div className="flex flex-wrap min-[1536px]:flex-nowrap items-center gap-x-2.5 gap-y-1">
                <TrustBadges size="detail" input={trustBadgeInput} className="min-w-0 max-w-full min-[1536px]:shrink-0" />
                {hasPopularityBadge && popularity ? (
                  <span className="basis-full min-[1536px]:basis-auto text-[11px] leading-snug text-muted-foreground min-[1536px]:whitespace-nowrap">
                    {popularity.sub}
                  </span>
                ) : null}
              </div>
              {serverTrustBadges.length > 0 && (
                <ul aria-label="信任徽标" className="flex flex-wrap gap-1.5">
                  {serverTrustBadges.map((b) => (
                    <li key={b.kind} title={b.evidence} className="rounded-none border border-border/70 bg-muted/40 px-2.5 py-0.5 text-[11px] text-foreground">{b.label}</li>
                  ))}
                </ul>
              )}
              {popularity && !blockedAnomalyRepo && !hasPopularityBadge && (
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <span className="text-[11px] text-muted-foreground">全网知名度</span>
                  <span className="text-xs font-semibold text-foreground">{popularity.value}</span>
                  <span className="text-[11px] text-muted-foreground">{popularity.sub}</span>
                </div>
              )}
            </div>
          </div>

          {shot ? (
            <div data-site-screenshot="" className="rounded-xl border border-border/70 bg-card shadow-2xs overflow-hidden min-h-[120px] flex flex-col">
              {/* eslint-disable-next-line @next/next/no-img-element -- 站点截图资产为站内静态图，不走优化器以免改写真实截图 */}
              <img
                src={shot}
                alt={`${site.title} 界面截图`}
                className="w-full h-full object-cover"
                loading="lazy"
              />
            </div>
          ) : null}
        </div>
      </div>

      {/* 指标快照层：价格 / 健康 / 分类展示名次 / 收藏 */}
      <div data-decision-layer="metrics" className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <KitCell
          icon={<CircleDollarSign className="w-3.5 h-3.5" aria-hidden />}
          label="价格"
          value={decision ? pricing.label : '暂时取不到'}
          sub={decision && pricing.known ? '付费模式（站内标注）' : decision ? '付费模式尚未核实' : null}
          muted={!decision || !pricing.known}
        />
        <KitCell
          icon={
            healthState && !isHealthStale && !isBrokenHealthConflict ? (
              <span className={cn('w-2 h-2 rounded-full', healthDotClass(healthState))} aria-hidden />
            ) : (
              <LineChart className="w-3.5 h-3.5" aria-hidden />
            )
          }
          label="健康"
          value={healthValue}
          sub={healthSub}
          muted={!decision || decision.health.ok === null || isHealthStale || isBrokenHealthConflict}
        />
        <KitCell
          icon={<Trophy className="w-3.5 h-3.5" aria-hidden />}
          label="分类展示名次"
          value={rank ? `第 ${decision!.categoryRank!.rank} 名` : decision ? '暂无名次' : '暂时取不到'}
          sub={rank ? rank.text : decision ? '分类数据不足' : null}
          muted={!rank}
        />
        <KitCell
          icon={<Heart className="w-3.5 h-3.5" aria-hidden />}
          label="收藏"
          value={
            decision
              ? displayFavoritesCount > 0
                ? `${displayFavoritesCount} 人收藏`
                : '暂无用户收藏'
              : '暂时取不到'
          }
          sub={
            decision && decision.visitCount > 0 ? `站内访问 ${decision.visitCount} 次` : null
          }
          muted={!decision || displayFavoritesCount === 0}
        />
      </div>

      {/* 证据层：逐字段核验事实 + 决策问答（含 FAQPage JSON-LD） */}
      {(factRows.length > 0 || faq.length > 0) && (
        <div data-decision-layer="evidence" className="space-y-2.5">
          {factRows.length > 0 && (() => {
            const verifiedFreshCount = factRows.filter((r) => r.verified && !r.stale).length
            const sampleInsufficient = verifiedFreshCount < 3
            return (
            <div className="rounded-xl border border-border/70 bg-card px-3.5 py-3 shadow-2xs">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-foreground">核验事实</h2>
                <span
                  data-testid="fact-sample-gate"
                  className={cn(
                    'rounded-none border px-1.5 py-0.5 text-[11px] font-medium',
                    sampleInsufficient
                      ? 'border-border/70 bg-muted/40 text-muted-foreground'
                      : 'border-primary/30 bg-primary/8 text-primary',
                  )}
                >
                  {sampleInsufficient ? `样本不足 · 已核 ${verifiedFreshCount}/${factRows.length}` : `核验充分 · ${verifiedFreshCount}/${factRows.length}`}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                逐字段标注证据来源（官网核验 / 待核验）与日期；未核验明示「待核验」，过期标「待复核」。最终以官网当前说明为准。
              </p>
              <dl className="mt-2 space-y-1.5">
                {factRows.map((row) => (
                  <div key={row.field} className="flex flex-wrap items-baseline gap-x-2 text-xs leading-relaxed">
                    <dt className="shrink-0 font-medium text-foreground">{row.label}</dt>
                    <dd className={row.verified ? 'text-foreground' : 'text-muted-foreground'}>
                      {row.valueText}
                      {row.verified && row.sourceUrl ? (
                        <span className="ml-1 rounded-none border border-border/60 bg-muted/30 px-1 py-0 text-[10px] text-muted-foreground">官网核验</span>
                      ) : null}
                      {row.verified && row.verifiedAt ? (
                        <span className="text-muted-foreground">
                          {' '}
                          · 核验于 {row.verifiedAt}
                          {row.stale ? ' · 已过期，待复核' : ''}
                        </span>
                      ) : null}
                      {row.verified && row.sourceUrl ? (
                        <>
                          {' '}
                          <a
                            href={safeHref(row.sourceUrl)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-primary hover:underline"
                          >
                            官方来源
                          </a>
                        </>
                      ) : null}
                      {row.note ? <span className="text-muted-foreground">（{row.note}）</span> : null}
                      {onReportFact ? (
                        <button
                          type="button"
                          className="ml-1 inline-flex min-h-11 min-w-11 items-center justify-center rounded px-2 text-[11px] text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-0 sm:min-w-0 sm:px-0"
                          aria-label={`报告${row.label}信息有误`}
                          onClick={() =>
                            onReportFact(
                              buildFactReportDetail({
                                label: row.label,
                                valueText: row.valueText,
                                verifiedAt: row.verifiedAt,
                              }),
                            )
                          }
                        >
                          纠错
                        </button>
                      ) : null}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
            )
          })()}

          {faq.length > 0 && (
            <div className="rounded-xl border border-border/70 bg-card px-4 py-3.5 shadow-2xs">
              <h2 className="text-sm font-semibold text-foreground">决策问答</h2>
              <dl className="mt-3 space-y-4">
                {faq.map((item) => (
                  <div key={item.q}>
                    <dt className="text-xs font-medium text-foreground">{item.q}</dt>
                    <dd className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{item.a}</dd>
                  </div>
                ))}
              </dl>
              <script
                type="application/ld+json"
                nonce={cspNonce}
                dangerouslySetInnerHTML={{
                  __html: jsonLdScript(faqPageJsonLd(faq)),
                }}
              />
            </div>
          )}
        </div>
      )}
    </section>
  )
}
