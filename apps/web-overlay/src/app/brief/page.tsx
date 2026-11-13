import type { Metadata } from 'next'
import Link from 'next/link'
import { ArrowRight, ExternalLink, Flame, Newspaper, Sparkles } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { safeHref } from '@/lib/safe-url'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { EmptyState } from '@/components/ui/empty-state'
import { Button } from '@/registry/new-york/ui/button'
import {
  hotlistAllEmptyCopy,
  hotlistEmptyVariant,
  hotlistSourceEmptyCopy,
} from '@/lib/empty-states'
import {
  distinctHotDisplays,
  foldHotPicks,
  formatBriefAge,
  formatClock,
  formatHotValue,
  loadBriefToday,
  loadHotlist,
  nextBriefUpdateLabel,
  type FoldedHotPick,
  type HubBriefHotPick,
  type HubHotlistSource,
} from '@/lib/server/brief'
import BriefWatch from './brief-watch'
import BriefResurface from './brief-resurface'
import DailyFocus from '@/components/daily-focus'

/**
 * 每日简报页（/brief，服务端渲染）。
 *
 * 一页看完今天：小猫猫开场白（锚定真实条目生成、失败走模板）、在追剧
 * 今日提醒（客户端岛按登录身份补）、今日重温（客户端岛按本机收藏现算）、
 * 今日热榜精选、全网热榜（多源并列）、站内新收录。全部数据来自中枢的缓存管道（热榜每小时抓取、简报按天
 * 组版落库），本页不现算、不现抓；中枢不可达时降级为说明壳并 noindex，
 * 不拿空榜单冒充内容。
 */

export const revalidate = 300

const TITLE = '每日简报 - 今天值得看的，都在这一页'
const DESCRIPTION = '小猫猫每日简报：全网热榜精选（微博/百度/头条/抖音/B站）、站内新收录与在追短剧提醒，一页看完今天值得看的。'
const FALLBACK_DESCRIPTION = '每天一份的站内简报：全网热榜、站内新收录与在追短剧提醒汇总成一页。'

export async function generateMetadata(): Promise<Metadata> {
  const brief = await loadBriefToday()
  if (!brief) {
    return {
      title: '每日简报',
      description: FALLBACK_DESCRIPTION,
      alternates: { canonical: '/brief' },
      robots: { index: false, follow: true },
    }
  }
  return {
    title: TITLE,
    description: DESCRIPTION,
    alternates: { canonical: '/brief' },
    ...(await pageShareMetadata({ url: '/brief', title: TITLE, description: DESCRIPTION })),
  }
}

function HotRow({ item, hot }: { item: HubBriefHotPick; hot?: string | null }) {
  // hot 有值时直接用（SourceColumn 已做同榜去撞车）；未传时按单值换算。
  const display = hot === undefined ? formatHotValue(item.hotValue) : hot
  return (
    <li>
      <a
        href={safeHref(item.url)}
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-baseline gap-2 rounded-md px-1 py-1 hover:bg-accent transition-colors"
      >
        <span className="w-5 shrink-0 text-right text-xs font-semibold text-muted-foreground">{item.rank}</span>
        <span className="min-w-0 flex-1 truncate text-sm">{item.title}</span>
        {item.hotLabel ? <span className="shrink-0 text-[10px] text-orange-600 dark:text-orange-400">{item.hotLabel}</span> : null}
        {display ? <span className="shrink-0 text-xs text-muted-foreground">{display}</span> : null}
      </a>
    </li>
  )
}

/** 折叠后的精选行：同一话题一行，各源热度并列（无热度数的源只留源名，不编数字）。 */
function FoldedHotRow({ group, rank }: { group: FoldedHotPick; rank: number }) {
  return (
    <li>
      <a
        href={safeHref(group.url)}
        target="_blank"
        rel="noopener noreferrer"
        className="flex items-baseline gap-2 rounded-md px-1 py-1 hover:bg-accent transition-colors"
      >
        <span className="w-5 shrink-0 text-right text-xs font-semibold text-muted-foreground">{rank}</span>
        <span className="min-w-0 flex-1 truncate text-sm">{group.title}</span>
        {group.entries.map((entry) => {
          const hot = formatHotValue(entry.hotValue)
          const label = hot ?? entry.hotLabel
          return (
            <span key={entry.source} className="shrink-0 text-xs text-muted-foreground">
              {entry.sourceName}
              {label ? ` ${label}` : ''}
            </span>
          )
        })}
      </a>
    </li>
  )
}

function SourceColumn({ source }: { source: HubHotlistSource }) {
  const clock = formatClock(source.fetchedAt)
  // 同一榜单里 1 位小数万级换算会把相邻热度压成同一个显示值（走查 A4：
  // B 站第 10–30 项全是 "103.1万"），撞车的几条改显示精确数。
  const shown = source.items.slice(0, 30)
  const displays = distinctHotDisplays(shown.map((item) => item.hotValue))
  return (
    <section aria-label={source.name} className="rounded-xl border bg-card p-4">
      <header className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">{source.name}</h3>
        <a
          href={safeHref(source.homeUrl)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          完整榜单 <ExternalLink className="h-3 w-3" aria-hidden />
        </a>
      </header>
      <p className="mb-2 text-[11px] text-muted-foreground">
        {source.status === 'empty' || !clock
          ? '暂无数据（等待首次抓取）'
          : source.status === 'stale'
            ? `抓取暂时失败，下面是 ${clock} 的缓存`
            : `更新于 ${clock}`}
      </p>
      {source.items.length > 0 ? (
        <ol className="space-y-0.5">
          {shown.map((item, i) => (
            <HotRow key={`${source.id}-${item.rank}`} item={{ ...item, source: source.id, sourceName: source.name, fetchedAt: source.fetchedAt ?? 0 }} hot={displays[i] ?? null} />
          ))}
        </ol>
      ) : (
        <div className="py-4 text-center space-y-2">
          <p className="text-xs text-muted-foreground">{hotlistSourceEmptyCopy(source).why}</p>
          <a
            href={safeHref(source.homeUrl)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-foreground underline decoration-primary/40 underline-offset-2 hover:decoration-primary"
          >
            {hotlistSourceEmptyCopy(source).actionLabel}
            <ExternalLink className="h-3 w-3" aria-hidden />
          </a>
        </div>
      )}
    </section>
  )
}

export default async function BriefPage() {
  const [brief, hotlist] = await Promise.all([loadBriefToday(), loadHotlist()])
  // 全源皆空才是空态：中枢不可达（hotlist 为 null）是失败，走上面的降级壳；
  // 任一源有条目也不是空态。只有全空时才用解释 + 去 /hot 的出口代替一排死盒子。
  const hotlistVariant = hotlistEmptyVariant(hotlist)
  const hotlistCopy = hotlistVariant ? hotlistAllEmptyCopy(hotlistVariant) : null
  // 精选快照时间：各条精选的 fetchedAt（组版前刚刷新的同一轮缓存），与下方
  // 全网热榜的最新抓取不是同一时刻——同一话题两处热度数不同时，以各自标注的时间为准。
  const foldedPicks = brief ? foldHotPicks(brief.hotPicks) : []
  const picksSnapshotAt =
    brief && brief.hotPicks.length > 0 ? Math.max(...brief.hotPicks.map((p) => p.fetchedAt)) : null
  const picksSnapshotClock = picksSnapshotAt ? formatClock(picksSnapshotAt) : null

  return (
    <Container as="main" id="main-content">
      <div className="py-4 sm:py-8 space-y-6 sm:space-y-8">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '每日简报', path: '/brief' },
          ]}
        />

        {/* 今日专注是简报的第一块内容：本机岛，挂载前不渲染、SSR 不带用户数据。
            放在条件之外——哪怕中枢不可达、简报降级成说明壳，今天的专注也还在。 */}
        <DailyFocus />

        {!brief && !hotlist ? (
          <section className="rounded-xl border bg-card p-6 text-center">
            <Newspaper className="mx-auto mb-3 h-8 w-8 text-muted-foreground" aria-hidden />
            <h1 className="mb-2 text-lg font-semibold">每日简报暂时不可用</h1>
            <p className="mx-auto max-w-md text-sm text-muted-foreground">
              简报服务未启动或网络不可达，今天的热榜与新收录暂时取不到。稍后再来，或先去
              <Link href="/hot" className="font-medium text-foreground underline decoration-primary/40 underline-offset-2 hover:decoration-primary">站内热度榜</Link>
              看看。
            </p>
          </section>
        ) : (
          <>
            {brief && !brief.isToday ? (
              <p role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2 text-[11px] leading-relaxed text-amber-800 dark:text-amber-200">
                这份简报是 {brief.date} 的，今日简报尚未生成——看到的是最近一份，稍后再来看看。
              </p>
            ) : null}

            {brief ? (
              <section aria-label="今日简报" className="rounded-2xl border bg-gradient-to-br from-primary/10 via-card to-card p-5 sm:p-6">
                <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1 font-medium text-foreground">
                    <Sparkles className="h-4 w-4 text-primary" aria-hidden /> 小猫猫每日简报
                  </span>
                  <span aria-hidden>·</span>
                  <span>{brief.date}</span>
                  <span aria-hidden>·</span>
                  <span>生成于 {formatClock(brief.generatedAt) ?? ''}（{formatBriefAge(brief.generatedAt)}）</span>
                  <span aria-hidden>·</span>
                  <span>下次更新 {nextBriefUpdateLabel()}</span>
                </div>
                <p className="text-base leading-relaxed sm:text-lg">{brief.opening}</p>
              </section>
            ) : null}

            <BriefWatch />

            <BriefResurface />

            {brief && brief.hotPicks.length > 0 ? (
              <section aria-label="今日热榜精选">
                <h2 className="mb-1 flex items-center gap-2 text-base font-semibold">
                  <Flame className="h-5 w-5 text-orange-500" aria-hidden /> 今日热榜精选
                </h2>
                <p className="mb-3 text-xs text-muted-foreground">
                  {picksSnapshotClock
                    ? `快照于 ${picksSnapshotClock}，各源热度数为该时刻数据；下方全网热榜为最新抓取，同一话题两处数字不同是快照时间不同。`
                    : '各源热度数为组版时刻数据；下方全网热榜为最新抓取，同一话题两处数字不同是快照时间不同。'}
                  同一话题同时上多个平台榜时折成一行，各源热度并列展示。
                </p>
                <div className="rounded-xl border bg-card p-4">
                  <ol className="space-y-0.5">
                    {foldedPicks.map((group, i) => (
                      <FoldedHotRow key={group.key} group={group} rank={i + 1} />
                    ))}
                  </ol>
                </div>
              </section>
            ) : null}

            {brief && brief.newSites.length > 0 ? (
              <section aria-label="站内新收录">
                <div className="mb-3 flex items-baseline justify-between gap-2">
                  <h2 className="text-base font-semibold">
                    {brief.newSitesScope === 'today' ? '今日新收录' : '最近收录'}
                  </h2>
                  <Link href="/hot?tab=new" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
                    看新品榜 <ArrowRight className="h-3 w-3" aria-hidden />
                  </Link>
                </div>
                <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {brief.newSites.map((site) => (
                    <li key={site.id} className="rounded-xl border bg-card p-4">
                      <Link href={`/site/${encodeURIComponent(site.id)}`} className="text-sm font-medium hover:text-primary">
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

            {hotlist ? (
              <section aria-label="全网热榜" id="hotlist">
                <h2 className="mb-1 flex items-center gap-2 text-base font-semibold">
                  <Flame className="h-5 w-5 text-orange-500" aria-hidden /> 全网热榜
                </h2>
                <p className="mb-3 text-xs text-muted-foreground">
                  每小时更新一次；只汇总各平台的标题与链接，点任意条目直达原平台。各源热度口径不同，只并列展示、不混算总榜。
                </p>
                {hotlistCopy ? (
                  <EmptyState
                    icon={Flame}
                    iconTone="warning"
                    title={hotlistCopy.title}
                    description={
                      <>
                        {hotlistCopy.why} {hotlistCopy.next}
                      </>
                    }
                    action={
                      <Button asChild size="sm" variant="outline" className="text-xs">
                        <Link href={hotlistCopy.actionHref}>{hotlistCopy.actionLabel}</Link>
                      </Button>
                    }
                  />
                ) : (
                  <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                    {hotlist.sources.map((source) => (
                      <SourceColumn key={source.id} source={source} />
                    ))}
                  </div>
                )}
                {hotlist.uncovered.length > 0 ? (
                  <div className="mt-4 rounded-xl border border-dashed p-4 text-xs leading-relaxed text-muted-foreground">
                    <p className="mb-1 font-medium text-foreground">暂未覆盖的平台</p>
                    <ul className="list-disc space-y-1 pl-4">
                      {hotlist.uncovered.map((u) => (
                        <li key={u.id}>
                          {u.name}：{u.reason}（可先去
                          <a href={safeHref(u.homeUrl)} target="_blank" rel="noopener noreferrer" className="font-medium text-foreground underline decoration-primary/40 underline-offset-2 hover:decoration-primary">
                            官方热榜页
                          </a>
                          看）
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </section>
            ) : null}
          </>
        )}
      </div>
      <Footer />
    </Container>
  )
}
