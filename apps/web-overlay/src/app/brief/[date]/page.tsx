import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { connection } from 'next/server'
import { ArrowLeft, ExternalLink, Flame, Search, Sparkles } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { safeHref } from '@/lib/safe-url'
import { humanizeBriefOpening } from '@/lib/brief-copy'
import { formatHotValue, localizeHotLabel } from '@/lib/format-hot-value'
import { formatClock, loadBriefByDate } from '@/lib/server/brief'
import { siteDetailPath } from '@/lib/seo/site-url'
import { pageShareMetadata } from '@/lib/seo/metadata'

/**
 * 某一天的简报详情（/brief/YYYY-MM-DD）。
 *
 * 历史时间线只放截断摘要（新收录 4 个 / 热榜 3 条），此前无处可点看
 * 全量——本页按日期取那一天的落库快照全量展示：热榜精选每条可点
 * 直达原平台并可站内搜，新收录每站可点进站内详情。
 * 日期非法或那一天没有简报：如实 404，不拿今日版冒充往期。
 */

function isRealDateKey(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!m) return false
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return (
    dt.getUTCFullYear() === Number(m[1]) &&
    dt.getUTCMonth() === Number(m[2]) - 1 &&
    dt.getUTCDate() === Number(m[3])
  )
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ date: string }>
}): Promise<Metadata> {
  const { date } = await params
  // 垃圾日期不生成 title/canonical，直接 404（与页面同口径）
  if (!isRealDateKey(date)) notFound()
  const title = `${date} 每日简报`
  const description = `${date} 的每日简报详情：当天的全网热榜精选与站内新收录全量条目。`
  return {
    title,
    description,
    alternates: { canonical: `/brief/${date}` },
    // 往期快照不进索引，避免与 /brief 今日版重复收录
    robots: { index: false, follow: true },
    // 分享卡与 /brief 同口径：og:url 自指本日期页，标题/描述与本页一致，
    // 不让分享回退到根布局默认卡（fixall 2026-12-24 实测此页漏补）
    ...(await pageShareMetadata({ url: `/brief/${date}`, title, description })),
  }
}

export default async function BriefDetailPage({
  params,
}: {
  params: Promise<{ date: string }>
}) {
  const { date } = await params
  if (!isRealDateKey(date)) notFound()
  await connection()
  const probe = await loadBriefByDate(date)
  // 中枢确认不存在才 404；中枢故障走错误边界，不伪装成 404
  if (probe.status === 'miss') notFound()
  if (probe.status === 'failed') throw new Error('brief-detail-unavailable')
  const brief = probe.data
  if (brief.date !== date) notFound()

  return (
    <Container as="main" id="main-content">
      <div className="space-y-6 py-4 sm:space-y-8 sm:py-8">
        {/* 本页 noindex（往期快照）：面包屑只留可见 DOM，不出结构化数据，
            与 Breadcrumbs 组件口径一致（noindex 页传 jsonLd={false}） */}
        <Breadcrumbs
          jsonLd={false}
          items={[
            { label: '首页', path: '/' },
            { label: '每日简报', path: '/brief' },
            { label: date, path: `/brief/${date}` },
          ]}
        />
        <div>
          <Link
            href="/brief"
            className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden /> 回到每日简报
          </Link>
          <h1 className="mt-1 text-2xl font-bold tracking-tight">{date} 每日简报</h1>
        </div>

        <section
          aria-label={`${date} 简报`}
          className="rounded-2xl border bg-gradient-to-br from-primary/10 via-card to-card p-5 sm:p-6"
        >
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1 font-medium text-foreground">
              <Sparkles className="h-4 w-4 text-primary" aria-hidden /> 小猫猫每日简报
            </span>
            <span aria-hidden>·</span>
            <span>{brief.date}</span>
            <span aria-hidden>·</span>
            <span>生成于 {formatClock(brief.generatedAt) ?? ''}（北京时间）</span>
          </div>
          <p className="text-base leading-relaxed sm:text-lg">{humanizeBriefOpening(brief.opening)}</p>
        </section>

        {brief.hotPicks.length > 0 ? (
          <section aria-label="热榜精选">
            <h2 className="mb-3 flex items-center gap-2 text-base font-semibold">
              <Flame className="h-5 w-5 text-pinned" aria-hidden /> 热榜精选（{brief.hotPicks.length} 条）
            </h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {[...new Set(brief.hotPicks.map((p) => p.source))].map((sourceId) => {
                const picks = brief.hotPicks.filter((p) => p.source === sourceId)
                const first = picks[0]
                if (!first) return null
                return (
                  <div key={sourceId} className="min-w-0 rounded-xl border bg-card p-4">
                    <h3 className="mb-2 text-sm font-semibold">{first.sourceName}</h3>
                    <ol className="space-y-0.5">
                      {picks.map((pick) => {
                        const hot = formatHotValue(pick.hotValue)
                        const hotLabel = localizeHotLabel(pick.hotLabel)
                        return (
                          <li key={`${sourceId}-${pick.rank}`} className="flex items-center gap-1">
                            <a
                              href={safeHref(pick.url)}
                              target="_blank"
                              rel="nofollow noopener noreferrer"
                              className="flex min-w-0 flex-1 items-baseline gap-2 rounded-md px-1 py-1 transition-colors hover:bg-accent"
                            >
                              <span className="min-w-0 flex-1 truncate text-sm">{pick.title}</span>
                              {hotLabel ? (
                                <span className="shrink-0 text-[10px] text-pinned-foreground">{hotLabel}</span>
                              ) : null}
                              {hot ? <span className="shrink-0 text-xs text-muted-foreground">{hot}</span> : null}
                              <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
                            </a>
                            {/* rel=nofollow 与 /brief HotRow 同口径：每行一个唯一
                                /search?q=<新闻标题> URL，/search 为 noindex,follow，
                                follow 只会让爬虫逐个抓取无收录价值的搜索页、
                                烧抓取预算；用户点击行为不变 */}
                            <Link
                              href={`/search?q=${encodeURIComponent(pick.title)}`}
                              rel="nofollow"
                              aria-label={`站内搜「${pick.title}」`}
                              className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-link"
                            >
                              <Search className="h-3.5 w-3.5" aria-hidden />
                              <span>站内搜</span>
                            </Link>
                          </li>
                        )
                      })}
                    </ol>
                  </div>
                )
              })}
            </div>
          </section>
        ) : null}

        {brief.newSites.length > 0 ? (
          <section aria-label={brief.newSitesScope === 'today' ? '当日新收录' : '最近收录'}>
            <h2 className="mb-3 text-base font-semibold">
              {brief.newSitesScope === 'today' ? '当日新收录' : '最近收录'}（{brief.newSites.length} 个）
            </h2>
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {brief.newSites.map((site) => (
                <li key={site.id} className="rounded-xl border bg-card p-4">
                  <Link href={siteDetailPath(site)} className="text-sm font-medium hover:text-link">
                    {site.title}
                  </Link>
                  {site.description ? (
                    <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{site.description}</p>
                  ) : null}
                  <p className="mt-2 text-[11px] text-muted-foreground">收录于 {site.addedOn}</p>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {brief.hotPicks.length === 0 && brief.newSites.length === 0 ? (
          <p className="rounded-xl border border-dashed bg-card p-4 text-sm text-muted-foreground">
            这一天的简报没有热榜精选和新收录条目，只有开场白存档。
          </p>
        ) : null}
      </div>
      <Footer />
    </Container>
  )
}
