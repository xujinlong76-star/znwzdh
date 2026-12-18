'use client'

/**
 * 站点真实能力体检与避坑档案（2026-12-14 深度升级）：
 *   1. 移除与首屏截图自相矛盾的重复「暂无截图」占位槽；
 *   2. 移除复读数据库字段的模板化「决策问答」视觉区块；
 *   3. 升级为「核心指标条 + 真实能力与收费边界矩阵 + 一键避坑口碑票选」，
 *      全部信号来自中枢真实数据与用户本机票选，不编造外部数据。
 */
import { useEffect, useState } from 'react'
import {
  CheckCircle2,
  CircleDollarSign,
  Globe,
  Heart,
  LineChart,
  ShieldAlert,
  Sparkles,
  Trophy,
  Users,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { safeHref } from '@/lib/safe-url'
import { jsonLdScript } from '@/lib/seo/json-ld'
import { useCspNonce } from '@/lib/csp-nonce-hook'
import { SiteFavicon } from '@/components/site-favicon'
import { healthDotClass, siteHealthState } from '@/lib/site-health'
import { useIsFavorite } from '@/hooks/useFavorites'
import { useState } from 'react'
import {
  ALT_ATTRIBUTION_KEY,
  buildAlternativeDirectAnswer,
  buildDecisionFaq,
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

const PITFALL_VOTE_OPTIONS = [
  { key: 'cn_fast', label: '国内直连流畅', tone: 'positive' as const },
  { key: 'free_enough', label: '免费额度够用', tone: 'positive' as const },
  { key: 'core_strong', label: '核心能力靠谱', tone: 'positive' as const },
  { key: 'login_wall', label: '需账号/手机登录', tone: 'warn' as const },
  { key: 'member_upsell', label: '高级功能含会员', tone: 'warn' as const },
  { key: 'slow_sometimes', label: '偶发响应偏慢', tone: 'warn' as const },
] as const

type PitfallVoteKey = (typeof PITFALL_VOTE_OPTIONS)[number]['key']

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
    <div className="rounded-xl border border-border/60 bg-background/70 px-3 py-2.5 min-w-0">
      <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        {icon}
        <span>{label}</span>
      </div>
      <div
        className={cn(
          'mt-1 text-sm font-semibold leading-snug break-words tabular-nums',
          muted ? 'text-muted-foreground font-medium' : 'text-foreground',
        )}
      >
        {value}
      </div>
      {sub ? <div className="mt-0.5 text-[11px] text-muted-foreground leading-snug">{sub}</div> : null}
    </div>
  )
}

function buildPricingBoundaryDetail(rawPricing: string | null | undefined): {
  headline: string
  detail: string
} {
  switch (rawPricing) {
    case 'open_source':
      return {
        headline: '开源免费',
        detail: '遵循开源协议发布，核心能力可免费使用或自托管部署。',
      }
    case 'free':
      return {
        headline: '基础免费（以站方规则为准）',
        detail: '基础核心能力可免费体验；部分商业平台的高级模型、高频额度或导出功能可能设会员档位。',
      }
    case 'freemium':
      return {
        headline: '免费增值（基础免费 · 高级含会员）',
        detail: '日常基础使用免费，高阶配额、长文档深度导出或团队协作通常需开通会员/订阅。',
      }
    case 'paid':
      return {
        headline: '商业付费 / 订阅制',
        detail: '完整功能需付费订阅或按量购买，建议先核实官网当前定价页。',
      }
    default:
      return {
        headline: '收费边界待核实',
        detail: '站内尚未收录该站点的完整付费档位，请以官网最新说明为准。',
      }
  }
}

export function SiteDecisionKit({
  site,
  decision,
  categoryTitle,
  alternatives,
  onReportFact,
}: {
  site: HubSite
  decision: SiteDecision | null
  categoryTitle: string | null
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
  const pricingCode = decision?.pricing?.value ?? site.facets?.pricing?.[0] ?? null
  const pricingBoundary = buildPricingBoundaryDetail(pricingCode)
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
  const platformLabels = platformLabelsOf(site.facets)
  const suitability = buildSuitabilityLine({
    tags: site.tags ?? [],
    categoryTitle,
    platformLabels,
  })
  // 决策问答（CSP nonce JSON-LD，main #??）：与首屏决策摘要同一数据源；
  // 无 decision（中枢取数失败）时不渲染，不用空数据冒充。
  const factRows = toolFactRows(decision?.toolFacts)
  const popularity = popularityDisplay(decision?.popularity)
  const directAnswer = buildAlternativeDirectAnswer({
    title: site.title,
    ownFacts: decision?.toolFacts,
    alternatives,
  })
  const faq = decision
    ? buildDecisionFaq(decision, {
        title: site.title,
        alternativeTitles: alternatives.map((a) => a.title),
      })
    : []

  // 一键避坑票选（存本机浏览器，支持多选表态，零登录门槛）
  const [selectedVotes, setSelectedVotes] = useState<PitfallVoteKey[]>([])
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(`navhub:pitfall-votes:${site.id}`)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          setSelectedVotes(parsed.filter((k): k is PitfallVoteKey => typeof k === 'string'))
        }
      } else {
        setSelectedVotes([])
      }
    } catch {
      setSelectedVotes([])
    }
  }, [site.id])

  const toggleVote = (key: PitfallVoteKey) => {
    setSelectedVotes((prev) => {
      const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
      try {
        window.localStorage.setItem(`navhub:pitfall-votes:${site.id}`, JSON.stringify(next))
      } catch {
        // ignore storage quota
      }
      return next
    })
  }

  const healthValue = decision
    ? decision.health.ok === null
      ? '尚未巡检'
      : (healthState?.label ?? (decision.health.ok ? '可正常打开' : '暂时打不开'))
    : (healthState?.label ?? '暂时取不到')
  const healthStaleNote =
    decision?.health.freshness === 'stale' ? '巡检已过期，结果仅供参考' : null
  const healthSub = decision
    ? (healthStaleNote ??
      trend ??
      (decision.health.lastCheckedAt
        ? `最近巡检 ${new Date(decision.health.lastCheckedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}`
        : '暂无巡检记录'))
    : '决策数据暂时取不到'

  const accessVals = site.facets?.access ?? []
  const accessSummary = accessVals.includes('cn_direct')
    ? '国内网络可直连访问'
    : accessVals.some((v) => v === 'overseas' || v === 'proxy_needed')
      ? '通常需要海外网络环境'
      : '建议点击右上角「本机测速」实测当前网络'

  const langVals = site.facets?.lang ?? site.facets?.language ?? []
  const langSummary = langVals.includes('zh')
    ? '原生中文 / 中文友好'
    : langVals.includes('multilingual')
      ? '多语言支持'
      : langVals.includes('en')
        ? '英文界面为主'
        : '以官网默认语言为准'

  return (
    <section
      aria-label="决策摘要：工具能力体检与避坑档案"
      data-testid="site-decision-kit"
      className="rounded-2xl border border-border/70 bg-card/70 p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Sparkles className="w-3.5 h-3.5" aria-hidden />
          </span>
          <h2 className="text-sm font-bold text-foreground">工具体检与避坑档案</h2>
        </div>
        <span className="text-[11px] text-muted-foreground">
          帮你 10 秒看清收费边界、访问门槛与适用人群
        </span>
      </div>

      {/* 4 项核心实测摘要 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        <KitCell
          icon={<CircleDollarSign className="w-3.5 h-3.5" aria-hidden />}
          label="收费模式"
          value={decision ? (pricingCode === 'free' ? '基础免费' : pricing.label) : '暂时取不到'}
          sub={decision && pricing.known ? '高阶额度/会员以站方为准' : decision ? '付费模式尚未核实' : null}
          muted={!decision || !pricing.known}
        />
        <KitCell
          icon={
            healthState ? (
              <span className={cn('w-2 h-2 rounded-full', healthDotClass(healthState))} aria-hidden />
            ) : (
              <LineChart className="w-3.5 h-3.5" aria-hidden />
            )
          }
          label="连通健康"
          value={healthValue}
          sub={healthSub}
          muted={!decision || decision.health.ok === null}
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
          label="站内关注"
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

      {popularity && (
        <div className="rounded-xl border border-border/60 bg-background/60 px-3.5 py-2.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-[11px] text-muted-foreground">全网知名度</span>
          <span className="text-sm font-medium text-foreground">{popularity.value}</span>
          <span className="text-[11px] text-muted-foreground">{popularity.sub}</span>
        </div>
      )}

      {directAnswer && (
        <div className="rounded-xl border border-border/60 bg-background/60 px-3.5 py-3">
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

      {/* 结构化能力体检矩阵（2 列） */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <div className="rounded-xl border border-border/60 bg-background/70 px-3.5 py-3 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <CircleDollarSign className="w-3.5 h-3.5 text-pinned-foreground" aria-hidden />
            <span>真实收费边界 · {pricingBoundary.headline}</span>
          </div>
          <p className="text-xs leading-relaxed text-foreground">{pricingBoundary.detail}</p>
        </div>

        <div className="rounded-xl border border-border/60 bg-background/70 px-3.5 py-3 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <Globe className="w-3.5 h-3.5 text-sky-info-foreground" aria-hidden />
            <span>网络、语言与端支持</span>
          </div>
          <p className="text-xs leading-relaxed text-foreground">
            {accessSummary} · {langSummary}
            {platformLabels.length > 0 ? ` · 支持 ${platformLabels.join(' / ')}` : ''}。
          </p>
        </div>

        <div className="sm:col-span-2 rounded-xl border border-border/60 bg-background/70 px-3.5 py-3 space-y-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
            <Users className="w-3.5 h-3.5 text-primary" aria-hidden />
            <span>适合谁与典型场景</span>
          </div>
          <p className="text-xs sm:text-sm leading-relaxed text-foreground">{suitability}</p>
          {alternatives.length > 0 && (
            <p className="mt-2 text-xs text-muted-foreground leading-relaxed">
              平替与同类替代：
              {alternatives.slice(0, 5).map((a, i) => (
                <span key={a.title}>
                  {i > 0 ? '、' : ''}
                  {a.href ? (
                    <a href={safeHref(a.href)} className="text-primary hover:underline font-medium" onClick={() => rememberAltAttribution(a.siteId, 'detail_alt_list')}>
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
      </div>

      {/* 轻量 UGC：一键实测体验与避坑表态 */}
      <div
        data-testid="site-pitfall-votes"
        className="rounded-xl border border-border/60 bg-muted/25 px-3.5 py-3 space-y-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
            <ShieldAlert className="w-3.5 h-3.5 text-pinned-foreground" aria-hidden />
            <span>实测体验与避坑速投（点一下标记你的真实感受）</span>
          </span>
          {selectedVotes.length > 0 && (
            <span className="text-[11px] text-success-foreground font-medium">
              已记录 {selectedVotes.length} 项体验标记
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {PITFALL_VOTE_OPTIONS.map((opt) => {
            const active = selectedVotes.includes(opt.key)
            return (
              <button
                key={opt.key}
                type="button"
                aria-pressed={active}
                onClick={() => toggleVote(opt.key)}
                className={cn(
                  'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors cursor-pointer',
                  active
                    ? opt.tone === 'positive'
                      ? 'border-success/40 bg-success/15 text-success-foreground'
                      : 'border-pinned/45 bg-pinned/15 text-pinned-foreground'
                    : 'border-border/70 bg-background text-muted-foreground hover:border-foreground/40 hover:text-foreground',
                )}
              >
                {active && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden />}
                <span>{opt.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      {factRows.length > 0 && (
        <div className="rounded-xl border border-border/60 bg-background/60 px-3.5 py-3">
          <h2 className="text-sm font-semibold text-foreground">核验事实</h2>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            逐字段据官网核验，带核验日期与来源；未核验明示「待核验」，过期标「待复核」。最终以官网当前说明为准。
          </p>
          <dl className="mt-2 space-y-1.5">
            {factRows.map((row) => (
              <div key={row.field} className="flex flex-wrap items-baseline gap-x-2 text-xs leading-relaxed">
                <dt className="shrink-0 font-medium text-foreground">{row.label}</dt>
                <dd className={row.verified ? 'text-foreground' : 'text-muted-foreground'}>
                  {row.valueText}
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
                      className="ml-1 text-[11px] text-muted-foreground hover:text-foreground hover:underline"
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
      )}

      {faq.length > 0 && (
        <div className="rounded-xl border border-border/60 bg-background/60 px-3.5 py-3">
          <h2 className="text-sm font-semibold text-foreground">决策问答</h2>
          <dl className="mt-2 space-y-2.5">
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
              __html: jsonLdScript({
                '@context': 'https://schema.org',
                '@type': 'FAQPage',
                mainEntity: faq.map((item) => ({
                  '@type': 'Question',
                  name: item.q,
                  acceptedAnswer: { '@type': 'Answer', text: item.a },
                })),
              }),
            }}
          />
        </div>
      )}
    </section>
  )
}
