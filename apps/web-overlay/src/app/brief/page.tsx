import { Suspense } from 'react'
import type { Metadata } from 'next'
import Link from 'next/link'
import { io } from 'next/cache'
import { connection } from 'next/server'
import { ArrowRight, ExternalLink, Flame, MessageCircleQuestion, Newspaper, Search, Sparkles } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Skeleton } from '@/components/ui/skeleton'
import { Footer } from '@/components/footer'
import { HubDegradedNotice } from '@/components/hub-degraded-notice'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { safeHref } from '@/lib/safe-url'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { briefHotlistMetaDescription, briefMetaDescription } from '@/lib/seo/site-description'
import BriefEmptyState from './brief-empty-state'
import {
  hotlistAllEmptyCopy,
  hotlistAllStaleBannerCopy,
  hotlistEmptyVariant,
  hotlistSourceEmptyCopy,
  hotlistSourceStatusLabel,
} from '@/lib/empty-states'
import {
  formatClock,
  loadBriefHistoryCached,
  loadBriefTodayCached,
  loadHotlistCached,
  type HubBriefHotPick,
  type HubHotlist,
  type HubHotlistSource,
} from '@/lib/server/brief'
import { formatHotValue, localizeHotLabel } from '@/lib/format-hot-value'
import { humanizeBriefOpening } from '@/lib/brief-copy'
import { isBriefFresh } from '@/lib/homepage-slim'
import { formatFreshness, formatFullTimestamp, formatHotlistSubline, hotlistSourceBadge, isHotlistCacheExpired, shouldFoldHotlistSource, STALE_ESCALATION_MS } from '@/lib/relative-time'
import BriefRegionOrder from './brief-region-order'
import { briefRegionDatasetAttrs } from '@/lib/brief-region-rank'
import BriefWatch from './brief-watch'
import BriefResurface from './brief-resurface'
import HotlistFreshness from './hotlist-freshness'
import BriefTriage from './brief-triage'
import DailyFocus from '@/components/daily-focus'
import { BriefTimeline } from './brief-timeline'
import { projectBriefHistory } from '@/lib/brief-history-projection'
import { siteDetailPath } from '@/lib/seo/site-url'

/**
 * 每日简报页（/brief，服务端渲染）。
 *
 * 一页看完今天：小猫猫开场白（锚定真实条目生成、失败走模板）、在追剧
 * 今日提醒（客户端岛按登录身份补）、今日重温（客户端岛按本机收藏现算）、
 * 今日热榜精选、全网热榜（多源并列）、站内新收录。全部数据来自中枢的缓存管道（热榜每小时抓取、简报按天
 * 组版落库），本页不现算、不现抓；中枢不可达时降级为说明壳并 noindex，
 * 不拿空榜单冒充内容。
 */

// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

const TITLE = '每日简报 - 今天值得看的，都在这一页'
const FALLBACK_DESCRIPTION = '每天一份的站内简报：全网热榜、站内新收录与在追短剧提醒汇总成一页。'

/** 每日简报元数据：标题与描述取自今日简报（真实条目数）；取不到用默认描述。 */
export async function generateMetadata(): Promise<Metadata> {
  // 构建期中枢不可达（CI/镜像构建均无中枢进程）：数据段一律推迟到请求时
  // 渲染，'use cache' 在运行时填充。否则缓存加载器按「失败抛错不进缓存」
  // 口径抛错，会让 /brief 静态预渲染直接失败、整个 next build 退出
  // （PR #615 E2E 两作业实证）。运行时语义不变：成功进缓存、失败不进。
  await connection()
  const brief = await loadBriefTodayCached()
  const briefHasItems = brief !== null && brief.hotPicks.length + brief.newSites.length > 0
  if (brief && briefHasItems && isBriefFresh(brief.date)) {
    // description 合成真实条目数 + 实际贡献精选的源名集（199 D 单：
    // 源名由载荷生成、扩源自动跟随，不再硬编码源名单）
    const description = briefMetaDescription({
      hotPicks: brief.hotPicks.length,
      newSites: brief.newSites.length,
      sourceNames: brief.hotPicks.map((pick) => pick.sourceName),
    })
    return {
      title: TITLE,
      description,
      alternates: { canonical: '/brief' },
      ...(await pageShareMetadata({ url: '/brief', title: TITLE, description })),
    }
  }
  // 无新鲜简报时正文仍渲染全网热榜（每小时更新）：热榜有真实条目即
  // 可索引，描述只报热榜真实条数，不冒充简报/新收录已生成。
  const hotlist = await loadHotlistCached()
  const hotlistItems = (hotlist?.sources ?? []).reduce((sum, source) => sum + source.items.length, 0)
  if (hotlistItems > 0) {
    // 源名集只取真有条目的源（empty 源不进描述冒充有数据），条数实算
    const description = briefHotlistMetaDescription({
      sourceNames: (hotlist?.sources ?? [])
        .filter((source) => source.items.length > 0)
        .map((source) => source.name),
      totalItems: hotlistItems,
    })
    return {
      title: TITLE,
      description,
      alternates: { canonical: '/brief' },
      ...(await pageShareMetadata({ url: '/brief', title: TITLE, description })),
    }
  }
  return {
    title: brief ? `每日简报（${brief.date} 存档）` : '每日简报',
    description: FALLBACK_DESCRIPTION,
    alternates: { canonical: '/brief' },
    robots: { index: false, follow: true },
    // 降级分支同样补分享卡（main 口径）：og:url 自指、标题与本页一致。
    ...(await pageShareMetadata({
      url: '/brief',
      title: brief ? `每日简报（${brief.date} 存档）` : '每日简报',
      description: FALLBACK_DESCRIPTION,
    })),
  }
}

function HotRow({ item }: { item: HubBriefHotPick }) {
  const hot = formatHotValue(item.hotValue)
  const hotLabel = localizeHotLabel(item.hotLabel)
  return (
    // 标题外链与站内搜是两个并列的独立链接：站内搜绝不嵌进标题 <a> 里，
    // 标题仍是直达原平台的主链路，搜按钮只做站内跳转（同页，不开新标签）。
    // 搜按钮可点目标 44×44（min-h-11 min-w-11，WCAG 2.5.5）：图标仍 14px，
    // 外框达标并带可见「站内搜」文字；行高随之 28px → 44px（+16px/行），
    // 换手机端不再误点跳外站。
    // 不展示 item.rank：各源热度口径不同、部分源（如知乎）无数值热度，
    // 序号会暗示并不存在的统一排名；只并列展示标题与链接。
    <li className="flex items-center gap-1">
      <a
        href={safeHref(item.url)}
        target="_blank"
        rel="nofollow noopener noreferrer"
        className="flex min-w-0 flex-1 items-baseline gap-2 rounded-md px-1 py-1 hover:bg-accent transition-colors"
      >
        <span className="min-w-0 flex-1 truncate text-sm">{item.title}</span>
        {hotLabel ? <span className="shrink-0 text-[10px] text-orange-700 dark:text-orange-400">{hotLabel}</span> : null}
        {hot ? <span className="shrink-0 text-xs text-muted-foreground">{hot}</span> : null}
      </a>
      {/* rel=nofollow：每行一个唯一 /search?q=<新闻标题> URL，/brief 一页
          200+ 个；/search 为 noindex,follow，follow 只会让爬虫逐个抓取
          无收录价值的搜索结果页、烧抓取预算（fixall 2026-12-22 05:47
          实测：线上 /brief 205 个此类链接，批量抓取触发 /search 429）。
          用户点击行为不变。 */}
      <Link
        href={`/search?q=${encodeURIComponent(item.title)}`}
        rel="nofollow"
        aria-label={`站内搜「${item.title}」`}
        title={`站内搜「${item.title}」`}
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-link"
      >
        <Search className="h-3.5 w-3.5" aria-hidden />
        <span>站内搜</span>
      </Link>
    </li>
  )
}

function SourceColumn({ source }: { source: HubHotlistSource }) {
  // 超过一天的旧缓存 title 带完整日期，只给 HH:mm 会被误读成今天的时间
  const clock =
    source.fetchedAt && Date.now() - source.fetchedAt >= 24 * 60 * 60_000
      ? formatFullTimestamp(source.fetchedAt)
      : formatClock(source.fetchedAt)
  // 副行文案是本站抓取时刻的相对时间（非平台更新时间）；首帧由 SSR 算出，
  // 客户端小岛每 60 秒按同一 fetchedAt 重算，不发请求。
  const subline = formatHotlistSubline(source.status, source.fetchedAt)
  // 过期旧缓存（≥48h）不再整列展示：828 小时前的知乎榜单挂在「全网
  // 热榜」里会被误读成今日榜单；只报失败、上次成功时间与官方入口。
  const cacheExpired = isHotlistCacheExpired(source.status, source.fetchedAt)
  // 分源状态徽标（199 B 单）：升级/折叠/过期/暂无数据档位与源名同行
  // 打标，fresh 与 stale<2h 只靠副行说明、不加徽标噪音（204 G2 口径）。
  const badge = hotlistSourceBadge(source.status, source.fetchedAt)
  // stale ≥6h 默认折叠（199 B 单）：旧榜单不再整列占据版面，details
  // 原生展开、无 JS 依赖；≥48h 走下方过期隐藏分支、不折叠。
  const foldStale = shouldFoldHotlistSource(source.status, source.fetchedAt)
  const visibleItems = source.items.slice(0, 30)
  const itemList = (
    <ol className="space-y-0.5">
      {visibleItems.map((item) => (
        <HotRow key={`${source.id}-${item.rank}`} item={{ ...item, source: source.id, sourceName: source.name, fetchedAt: source.fetchedAt ?? 0 }} />
      ))}
    </ol>
  )
  return (
    // data-brief-source-column + data-region-*：本国优先小岛（272 定版 A）
    // 挂载后按国家偏好设 CSS order；SSR 恒载荷原序，region 缺席不输出
    // 属性、按 unknown 档降级。只动 order，折叠/徽标零扰动。
    <section
      aria-label={source.name}
      data-brief-source-column=""
      {...briefRegionDatasetAttrs(source.region)}
      className="min-w-0 rounded-xl border bg-card p-4"
    >
      <header className="mb-2 flex items-baseline justify-between gap-2">
        <h3 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
          <span className="truncate">{source.name}</span>
          {badge ? (
            <span
              data-hotlist-badge={badge.tier}
              className="shrink-0 rounded-full bg-pinned/15 px-1.5 py-0.5 text-[10px] font-medium text-pinned-foreground"
            >
              {badge.label}
            </span>
          ) : null}
        </h3>
        <a
          href={safeHref(source.homeUrl)}
          target="_blank"
          rel="nofollow noopener noreferrer"
          className="inline-flex min-h-6 items-center gap-1 py-1 text-xs text-muted-foreground hover:text-foreground"
        >
          完整榜单 <ExternalLink className="h-3 w-3" aria-hidden />
        </a>
      </header>
      <HotlistFreshness
        status={source.status}
        fetchedAt={source.fetchedAt}
        clock={clock}
        ssrText={subline}
      />
      {cacheExpired ? (
        <div className="py-4 text-center space-y-2">
          <p className="text-xs text-muted-foreground">
            本站抓取持续失败，上次成功{clock ? ` ${clock}` : '时间未知'}；旧榜单已过期，不再展示，避免误读成今日热榜。
          </p>
          <a
            href={safeHref(source.homeUrl)}
            target="_blank"
            rel="nofollow noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 text-xs text-link hover:underline"
          >
            去{source.name}看实时热搜
            <ExternalLink className="h-3 w-3" aria-hidden />
          </a>
        </div>
      ) : source.items.length > 0 ? (
        foldStale ? (
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center text-xs text-muted-foreground hover:text-foreground">
              展开旧榜单（{visibleItems.length} 条，{clock ? `本站 ${clock} 抓取` : '抓取时间未知'}）
            </summary>
            {itemList}
          </details>
        ) : (
          itemList
        )
      ) : (
        <div className="py-4 text-center space-y-2">
          <p className="text-xs text-muted-foreground">{hotlistSourceEmptyCopy(source).why}</p>
          <a
            href={safeHref(source.homeUrl)}
            target="_blank"
            rel="nofollow noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 text-xs text-link hover:underline"
          >
            {hotlistSourceEmptyCopy(source).actionLabel}
            <ExternalLink className="h-3 w-3" aria-hidden />
          </a>
        </div>
      )}
    </section>
  )
}

/**
 * Cache Components 试点结构：
 * - 页面壳（面包屑/专注岛/问答卡）静态预渲染，首屏不等中枢；
 * - BriefBody 在 Suspense 内流式：今日简报（use cache 300s）先行，
 *   全网热榜段独立 Suspense（慢段不阻塞简报主体）；
 * - 历史时间线独立 Suspense + use cache，取数失败降级为不渲染（AC-S3）。
 * 降级口径与迁移前一致：brief 与 hotlist 双双取不到才出「暂时不可用」壳。
 */
export default function BriefPage() {
  return (
    <Container as="main" id="main-content">
      <div className="py-4 sm:py-8 space-y-6 sm:space-y-8">
        <Breadcrumbs
          items={[
            { label: '首页', path: '/' },
            { label: '每日简报', path: '/brief' },
          ]}
        />

        {/* 页级 h1（DS1204-A2）：正常态主标题；降级壳标题降为 h2，保证单 h1。 */}
        <h1 className="text-2xl font-bold tracking-tight">每日简报</h1>

        {/* 今日专注是简报的第一块内容：本机岛，挂载前渲染静态骨架（U-61，
            与终态同高不跳动）、SSR 不带用户数据。
            放在条件之外——哪怕中枢不可达、简报降级成说明壳，今天的专注也还在。
            顺序裁决（199 B 单）：本卡与下方问问收藏卡是 139 六段外的页头
            附属，登记为有意偏差保留在简报主体前（专注/问答入口优先、
            降级壳时仍可用），位置由 brief-stale-fold-b 守卫锁定；
            六段本体顺序（页头→精选→新收录→分源→个性化三岛→历史）已移正。 */}
        <DailyFocus />

        {/* 问问我的收藏：只是一张跳转卡片，不在简报页内嵌问答；点进去到 /ask 再问。 */}
        <section
          aria-label="问问我的收藏"
          className="rounded-xl border bg-card p-4"
        >
          <Link href="/ask" className="flex items-center gap-3">
            <MessageCircleQuestion className="h-5 w-5 shrink-0 text-primary" aria-hidden />
            <span className="flex-1">
              <span className="block text-sm font-semibold">问问我的收藏</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                在自己的收藏里带引用问答：每条结论都链到原收藏条目，找不到就老实说不知道。
              </span>
            </span>
            <ArrowRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          </Link>
        </section>

        <Suspense fallback={<BriefBodySkeleton />}>
          <BriefBody />
        </Suspense>

        {/* 历史简报时间线（契约 SPEC-brief-history-contract §1.3 / PRD §4）。
            history === null 表示中枢不可达——此时本区块整体不渲染，
            由上面的「每日简报暂时不可用」降级壳统一承担（AC-S3：故障不冒充空态）。
            days:[] 才是空态（AC-S1），两者在组件里是不同分支。 */}
        <Suspense fallback={null}>
          <BriefTimelineSection />
        </Suspense>
      </div>
      <Footer />
    </Container>
  )
}

function BriefBodySkeleton() {
  return (
    <div aria-hidden className="space-y-6 sm:space-y-8">
      <Skeleton className="h-36 rounded-2xl" />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Skeleton className="h-48 rounded-xl" />
        <Skeleton className="h-48 rounded-xl" />
        <Skeleton className="h-48 rounded-xl" />
      </div>
    </div>
  )
}

async function BriefBody() {
  await connection()
  const brief = await loadBriefTodayCached()
  // 精选区要给过期源打标（fullscan-1211 ⑨：知乎抓取失败 655 小时的旧缓存
  // 在精选区无任何过期标识）：热榜源状态与精选同源，缓存读便宜，一并取。
  const hotlistForPicks = brief ? await loadHotlistCached() : null
  const staleSourceIds = new Set(
    (hotlistForPicks?.sources ?? []).filter((s) => s.status === 'stale').map((s) => s.id),
  )
  if (!brief) {
    // 简报取不到时再看热榜：双双取不到才是降级壳（与迁移前口径一致）。
    const hotlist = await loadHotlistCached()
    if (!hotlist) {
      return (
        <section className="rounded-xl border bg-card p-6 text-center">
          <Newspaper className="mx-auto mb-3 h-8 w-8 text-muted-foreground" aria-hidden />
          <h2 className="mb-2 text-lg font-semibold">每日简报暂时不可用</h2>
          <p className="mx-auto max-w-md text-sm text-muted-foreground">
            简报服务未启动或网络不可达，今天的热榜与新收录暂时取不到。稍后再来，或先去
            <Link href="/hot" className="text-link hover:underline">站内热度榜</Link>
            看看。
          </p>
        </section>
      )
    }
    return (
      <>
        <HotlistSection hotlist={hotlist} />
        {/* 个性化三岛在分源之后（139 六段定版⑤，199 B 单顺序裁决） */}
        <BriefIslands />
      </>
    )
  }

  const briefFresh = isBriefFresh(brief.date)
  return (
    <>
      {!briefFresh ? (
        <p role="status" className="rounded-xl border border-dashed bg-card p-4 text-sm text-muted-foreground">
          这份简报是 {brief.date} 的，已超过 48 小时新鲜窗口——今日简报尚未生成或采集已停滞，下方为最近一期存档，不冒充今日。
        </p>
      ) : null}
      <section aria-label={briefFresh ? '今日简报' : '最近一期简报（存档）'} className="rounded-2xl border bg-gradient-to-br from-primary/10 via-card to-card p-5 sm:p-6">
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
        <section aria-label="今日热榜精选">
          <h2 className="mb-1 flex items-center gap-2 text-base font-semibold">
            <Flame className="h-5 w-5 text-orange-500" aria-hidden /> 今日热榜精选
          </h2>
          <p className="mb-3 text-xs text-muted-foreground">
            简报生成时（{brief.date} {formatClock(brief.generatedAt) ?? ''}）的热榜快照；下方「全网热榜」每小时更新，两处热度数字口径不同、不必对齐。
          </p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[...new Set(brief.hotPicks.map((p) => p.source))].map((sourceId) => {
              const picks = brief.hotPicks.filter((p) => p.source === sourceId)
              const first = picks[0]
              if (!first) return null
              return (
                <div key={sourceId} className="min-w-0 rounded-xl border bg-card p-4">
                  <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold">
                    {first.sourceName}
                    {staleSourceIds.has(sourceId) ? (
                      <span className="rounded-full bg-pinned/15 px-1.5 py-0.5 text-[10px] font-medium text-pinned-foreground">
                        数据已过期
                      </span>
                    ) : null}
                  </h3>
                  <ol className="space-y-0.5">
                    {picks.map((pick) => (
                      <HotRow key={`${sourceId}-${pick.rank}`} item={pick} />
                    ))}
                  </ol>
                </div>
              )
            })}
          </div>
        </section>
      ) : null}

      {brief.newSites.length > 0 ? (
        <section aria-label={brief.newSitesScope === 'today' ? '今日新收录' : '最近收录'}>
          <div className="mb-3 flex items-baseline justify-between gap-2">
            <h2 className="text-base font-semibold">
              {brief.newSitesScope === 'today' ? '今日新收录' : '最近收录'}
            </h2>
            <Link href="/hot?tab=new" className="inline-flex min-h-6 items-center gap-1 py-1 text-xs text-muted-foreground hover:text-foreground">
              看新品榜 <ArrowRight className="h-3 w-3" aria-hidden />
            </Link>
          </div>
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

      <Suspense fallback={<Skeleton className="h-64 rounded-xl" aria-hidden />}>
        <HotlistSection />
      </Suspense>

      {/* 个性化三岛（在追/重温/待读）在分源之后、历史时间线之前
          （139 六段定版⑤；199 B 单裁决：原挂精选之前为顺序偏差，已移正） */}
      <BriefIslands />
    </>
  )
}

function BriefIslands() {
  return (
    <>
      <BriefWatch />
      <BriefResurface />
      <BriefTriage />
    </>
  )
}

async function HotlistSection({ hotlist: provided }: { hotlist?: HubHotlist } = {}) {
  const hotlist = provided ?? (await loadHotlistCached())
  if (!hotlist) return null
  // 过期横幅要按「现在」算：io() 标记请求时读取（Cache Components 下
  // 同步读当前时间须在 Suspense 内 await io() 后进行）；数据本身来自
  // use cache，fetchedAt 标注保持真实，不冒充实时。
  await io()
  const hotlistVariant = hotlistEmptyVariant(hotlist)
  const hotlistCopy = hotlistVariant ? hotlistAllEmptyCopy(hotlistVariant) : null
  // 全 stale 页级过期横幅（W4 第一步）：全部源 status === 'stale' 且最旧缓存
  // 超过 2h。最旧缓存 = 六源 fetchedAt 的最小值（最早成功的那一次）；阈值
  // 复用各列副行升级口径 STALE_ESCALATION_MS，不另立标准。任一 fetchedAt
  // 为 null 时年龄未知，不臆断过期、不出横幅。
  const oldestHotlistFetchedAt = hotlist.sources.reduce<number | null>((min, s) => {
    if (s.fetchedAt === null) return min
    return min === null ? s.fetchedAt : Math.min(min, s.fetchedAt)
  }, null)
  const showHotlistStaleBanner =
    hotlist.sources.length > 0 &&
    hotlist.sources.every((s) => s.status === 'stale') &&
    oldestHotlistFetchedAt !== null &&
    Date.now() - oldestHotlistFetchedAt >= STALE_ESCALATION_MS

  return (
    <section aria-label="全网热榜" id="hotlist">
      <h2 className="mb-1 flex items-center gap-2 text-base font-semibold">
        <Flame className="h-5 w-5 text-orange-500" aria-hidden /> 全网热榜
      </h2>
      <p className="mb-3 text-xs text-muted-foreground">
        每小时更新一次；只汇总各平台的标题与链接，点任意条目直达原平台。各源热度口径不同，只并列展示、不混算总榜。
      </p>
      {hotlistCopy ? (
        <>
          {/* 全空态经客户端小组件渲染（见 brief-empty-state.tsx）：
              图标元素不能由服务端创建后当 prop 传过 RSC 边界，
              否则预渲染报 Element type is invalid（2026-11-23 定位）。
              这里只传字符串，图标在客户端内部实例化。 */}
          <BriefEmptyState
            title={hotlistCopy.title}
            why={hotlistCopy.why}
            next={hotlistCopy.next}
            actionHref={hotlistCopy.actionHref}
            actionLabel={hotlistCopy.actionLabel}
          />
          {/* 全空态补充信息（W4 第一步）：六源状态列表 + 上次成功刷新行。
              数据全来自现有 hotlist.sources[] / hotlist.generatedAt，
              不新增取数；generatedAt 为 null 时明说「从未成功抓取过」，
              不留空、不写「—」、不拿当前时间冒充上次成功时间。 */}
          <div className="mx-auto mt-4 max-w-lg rounded-xl border bg-card p-4 text-left">
            <p className="mb-2 text-sm font-medium text-foreground">六源状态</p>
            <ul className="space-y-1.5">
              {hotlist.sources.map((source) => (
                <li key={source.id} className="flex items-center justify-between gap-2 text-sm">
                  <span className="text-foreground">{source.name}</span>
                  <span className="flex items-center gap-3">
                    <span className="text-muted-foreground">{hotlistSourceStatusLabel(source.status)}</span>
                    <a
                      href={safeHref(source.homeUrl)}
                      target="_blank"
                      rel="nofollow noopener noreferrer"
                      className="inline-flex min-h-11 items-center gap-1 text-link hover:underline"
                    >
                      官方榜单 <ExternalLink className="h-3 w-3" aria-hidden />
                    </a>
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-3 border-t pt-2 text-sm text-muted-foreground">
              {hotlist.generatedAt === null
                ? '从未成功抓取过'
                : `上次成功抓取：${formatFreshness(hotlist.generatedAt) ?? '时间未知'}（${formatFullTimestamp(hotlist.generatedAt) ?? '时间未知'}）`}
            </p>
          </div>
        </>
      ) : (
        <>
          {showHotlistStaleBanner ? (
            <HubDegradedNotice
              notice={{ message: hotlistAllStaleBannerCopy(hotlist.generatedAt), retryable: false }}
              incompleteHint={false}
              className="mb-3"
            />
          ) : null}
          {/* grid 子项 CSS order 即视觉重排（390 单列纵向同理，列宽/
              min-w-0 链不变）；小岛无偏好时不设 order，恒注册原序 */}
          <div id="brief-hotlist-sources" className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {hotlist.sources.map((source) => (
              <SourceColumn key={source.id} source={source} />
            ))}
          </div>
          <BriefRegionOrder containerId="brief-hotlist-sources" />
        </>
      )}
      {hotlist.uncovered.length > 0 ? (
        <div className="mt-4 rounded-xl border border-dashed p-4 text-xs leading-relaxed text-muted-foreground">
          <p className="mb-1 font-medium text-foreground">暂未覆盖的平台</p>
          <ul className="list-disc space-y-1 pl-4">
            {hotlist.uncovered.map((u) => (
              <li key={u.id}>
                {u.name}：{u.reason}（可先去
                <a href={safeHref(u.homeUrl)} target="_blank" rel="nofollow noopener noreferrer" className="text-link hover:underline">
                  官方热榜页
                </a>
                看）
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  )
}

async function BriefTimelineSection() {
  await connection()
  // 历史时间线与今日版同源（契约 §1.3）：都是中枢 daily_briefs。
  // 取数失败降级成 null（区块不渲染），不拖累今日版（AC-S3）。
  const history = await loadBriefHistoryCached().catch(() => {
    // 取数失败降级成 null（区块不渲染），不拖累今日版（AC-S3）
    return null
  })
  // 瘦身投影后再过 RSC 边界：14 天完整对象不进 flight（见 lib/brief-history-projection）
  return <BriefTimeline history={history ? projectBriefHistory(history) : null} />
}
