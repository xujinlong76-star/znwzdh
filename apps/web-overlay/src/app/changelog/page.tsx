import type { Metadata } from 'next'
import { Suspense } from 'react'
import Link from 'next/link'
import { History, Layers, Search } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { EmptyState } from '@/components/ui/empty-state'
import {
  changelogFilterHref,
  changelogHref,
  changelogMonths,
  filterChangelogScope,
  filterDayByLang,
  groupDayCommits,
  GROUP_LABELS,
  GROUP_ORDER,
  loadChangelog,
  normalizeChangelogGroup,
  normalizeChangelogLang,
  normalizeChangelogPage,
  normalizeChangelogQuery,
  paginateChangelogDays,
  normalizeChangelogVersion,
  selectChangelogView,
  selectDiaryDays,
  summarizeReleases,
  type ChangelogDay,
  type ChangelogGroup,
  type ChangelogGroupFilter,
  type ChangelogLang,
} from '@/lib/changelog'
import { CHANGELOG_DAYS } from './changelog-data'

/**
 * 更新日志单页（SPEC-更新日志-2026-12-14 §3.9 / §4）。
 *
 * 数据全部来自 src/navsphere/content/changelog.json（生成物，禁止手改），
 * 页面里不写任何快照数字；数据损坏时加载函数抛错让构建失败（fail loud），
 * 绝不静默渲染空列表。
 *
 * 体积控制（§3.9 冻结 + 2026-12-24 瘦身）：默认视图只 SSR 最近 7 个活跃日，
 * 某月全量走服务端 ?month=YYYY-MM 整页导航；全量 days 永不一次进 HTML。
 * 单日提交量暴涨后（7 日 1,833 条 → 2.30MB），所有视图再叠加按行分页
 * （每页 ≤60 条，?page=N；2026-12-26 方案 A 由 250 降至 60），归档与筛选结果经分页全量可达。
 * 零客户端组件、零图表库、零日期库——other 组折叠用原生 <details>。
 */

const CANONICAL = '/changelog'
const TITLE = '更新日志'
const DESCRIPTION =
  '58q8 网址导航的全部开发记录：按天汇总的提交明细、五类变更（新增 / 修复 / 优化 / 安全 / 其他）与版本号，数据由 git 历史自动生成。'

/** 更新日志页元数据（标题含「更新日志」，不用无条件 noindex）。 */
export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: CANONICAL },
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: CANONICAL,
  },
}
/** 统计卡单项：标签 + 值（值可以是数字或日期跨度这类文本）。 */
function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="glass-surface rounded-2xl border border-border/80 p-4 shadow-xs">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 font-mono text-xl font-bold tabular-nums text-foreground">{value}</dd>
    </div>
  )
}

/** 一天的时间线卡片：日期 + 版本标签 + 条数 + 摘要 + 五组明细。 */
function DaySection({ day }: { day: ChangelogDay }) {
  const headingId = `changelog-day-${day.date}`
  const groups = groupDayCommits(day)
  return (
    <section
      aria-labelledby={headingId}
      className="rounded-xl border border-border/80 bg-card p-4 shadow-xs sm:p-5"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 id={headingId} className="text-base font-semibold text-foreground">
          <time dateTime={day.date}>{day.date}</time>
        </h2>
        <span className="inline-flex shrink-0 items-center rounded-full border border-border/80 bg-muted px-2 py-0.5 font-mono text-xs font-semibold tabular-nums whitespace-nowrap text-foreground">
          v{day.version}
        </span>
        <span className="text-xs text-muted-foreground">
          {day.totalCount && day.totalCount !== day.count
            ? `本页 ${day.count} / 当日共 ${day.totalCount} 条更新`
            : `${day.count} 条更新`}
        </span>
      </div>
      {day.summary ? (
        <p className="mt-2 text-sm leading-relaxed text-foreground">{day.summary}</p>
      ) : null}
      <div className="mt-3 space-y-3">
        {groups.map((entry) => (
          <GroupBlock key={entry.group} label={entry.label} commits={entry.commits} group={entry.group} />
        ))}
      </div>
    </section>
  )
}

const GROUP_BADGE_CLASSES: Record<ChangelogGroup, string> = {
  feat: 'border-success/25 bg-success/10 text-success-foreground',
  fix: 'border-pinned/25 bg-pinned/10 text-pinned-foreground',
  perf: 'border-info/25 bg-info/10 text-info-foreground',
  security: 'border-destructive/25 bg-destructive/15 text-destructive-text',
  other: 'border-border/80 bg-muted text-muted-foreground',
}

/** 一组提交：h3 标题 + 行列表；「其他」组用原生 details 默认折叠（零 JS）。 */
function GroupBlock({
  label,
  group,
  commits,
}: {
  label: string
  group: ChangelogGroup
  commits: { s: string; t: string }[]
}) {
  const rows = (
    <ul className="mt-1.5 space-y-1">
      {commits.map((commit) => (
        <li key={commit.s} className="flex min-w-0 items-start gap-2 text-sm">
          <code className="shrink-0 font-mono text-xs text-muted-foreground">{commit.s}</code>
          <span className="min-w-0 break-words text-foreground">{commit.t}</span>
        </li>
      ))}
    </ul>
  )
  const badgeClass = GROUP_BADGE_CLASSES[group] ?? GROUP_BADGE_CLASSES.other
  if (group === 'other') {
    return (
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-semibold text-foreground marker:content-none">
          <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${badgeClass}`}>
            {label}
          </span>
          <span className="font-mono text-xs text-muted-foreground tabular-nums">({commits.length})</span>
          <span className="text-xs font-normal text-muted-foreground group-open:hidden">展开</span>
          <span className="hidden text-xs font-normal text-muted-foreground group-open:inline">收起</span>
        </summary>
        {rows}
      </details>
    )
  }
  return (
    <div>
      <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${badgeClass}`}>
          {label}
        </span>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">({commits.length})</span>
      </h3>
      {rows}
    </div>
  )
}
/**
 * 更新日志页：顶部统计总览 + 按天倒序时间线 + 按月视图。
 *
 * 外层只做 Suspense 边界、不 await searchParams：Next 16 预渲染期 `searchParams` 属运行时数据，
 * 直接在页面顶层 await 会让 `next build` 在 /changelog 上判「encountered uncached or runtime data」
 * 并中断整个构建（2026-12-15 实测）。与 /ask、/hot、/marketplace、/search 同款写法。
 * @param searchParams 可选 ?month=YYYY-MM（非法或无数据时回退默认视图并提示）
 * @returns 页面
 */
export default function ChangelogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  return (
    <Suspense fallback={null}>
      <ChangelogBody searchParams={searchParams} />
    </Suspense>
  )
}

async function ChangelogBody({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const file = loadChangelog()
  const params = await searchParams
  const rawMonth = params.month
  const requestedMonth = typeof rawMonth === 'string' ? rawMonth : ''
  const view = selectChangelogView(file, requestedMonth)
  const months = changelogMonths(file)
  const releases = summarizeReleases(file)
  const { stats } = file
  // 中英文切换按钮（2026-12-15）：默认 all 全部显示；zh 只留含汉字的提交；en 只留纯英文提交。
  const rawLang = params.lang
  const lang: ChangelogLang = normalizeChangelogLang(typeof rawLang === 'string' ? rawLang : undefined)
  const selectedVersion = normalizeChangelogVersion(file, typeof params.version === 'string' ? params.version : undefined)
  const selectedGroup: ChangelogGroupFilter = normalizeChangelogGroup(typeof params.group === 'string' ? params.group : undefined)
  const query = normalizeChangelogQuery(typeof params.q === 'string' ? params.q : undefined)
  const hasExtraFilter = Boolean(selectedVersion || selectedGroup !== 'all' || query)

  // 体积控制（SPEC §3.9）：月视图 SSR 该月**全部**活跃日；默认视图只取最近 7 个。
  // 保持 view.month ? view.days : view.days.slice(0, 7) 分支，再叠加版本/类型/搜索筛选。
  const baseDays = view.month ? view.days : view.days.slice(0, 7)
  const filteredScope = hasExtraFilter
    ? filterChangelogScope(file, { month: view.month, version: selectedVersion, group: selectedGroup, q: query })
    : null
  const renderedDays = filteredScope ? filteredScope.days : baseDays
  const daysToRender = lang === 'all' ? renderedDays : renderedDays.map((day) => filterDayByLang(day, lang)).filter((day) => day.count > 0)
  // 按行分页（2026-12-24 瘦身）：默认/月/筛选/语言视图统一每页 ≤60 条
  const requestedPage = normalizeChangelogPage(typeof params.page === 'string' ? params.page : undefined)
  const paged = paginateChangelogDays(daysToRender, requestedPage)
  // 更新日记瘦身（2026-12-26 方案 A）：默认只 SSR 最近 1 天，更早走 ?diary=YYYY-MM（不渲染才减字节）
  const diary = selectDiaryDays(CHANGELOG_DAYS, typeof params.diary === 'string' ? params.diary : undefined)
  const filteredTotal = lang === 'all' ? stats.totalCommits : file.days.reduce((n, day) => n + filterDayByLang(day, lang).count, 0)
  const monthRows = stats.months.slice().sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : 0))

  return (
    <Container as="main" id="main-content">
      <div className="mx-auto max-w-5xl space-y-5 py-4 sm:space-y-6 sm:py-8">
        <header className="glass-surface rounded-2xl border border-border/80 p-5 shadow-xs sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">更新日志</h1>
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-primary/25 bg-primary px-3 py-1 font-mono text-xs font-bold tabular-nums whitespace-nowrap text-primary-foreground">
                  <span className="font-sans text-xs font-medium">当前正式版</span>
                  <span>v{file.currentVersion}</span>
                </span>
              </div>
              <p className="text-sm text-muted-foreground">
                基于 git 历史自动汇总的全站研发脉络：按专业 SemVer 语义化里程碑（MAJOR 架构 · MINOR 功能 · PATCH 修复）归档。
              </p>
            </div>
            <div className="flex flex-col items-start gap-1 text-xs text-muted-foreground sm:items-end">
              <span>{releases.length} 个演进版本 · {stats.authorCount} 位贡献者</span>
              <span className="font-mono tabular-nums">
                最新同步：{file.generatedAt.slice(0, 10)}
              </span>
            </div>
          </div>
        </header>

        <section aria-labelledby="changelog-diary-heading" className="glass-surface rounded-2xl border border-border/80 p-5 shadow-xs sm:p-6">
          <h2 id="changelog-diary-heading" className="text-lg font-semibold text-foreground">更新日记（每次完成的工作）</h2>
          <p className="mt-1 text-sm text-muted-foreground">每次更新的信息都在此记录：日期、做了什么、状态与可复核证据；下方为从第一天起的全量提交历史。{diary.diaryMonth ? `当前显示 ${diary.diaryMonth} 的日记。` : '默认显示最近一天，更早日记按月查看。'}</p>
          {diary.days.map((day) => (
            <div key={day.date} className="mt-4">
              <h3 className="text-sm font-bold text-foreground"><time dateTime={day.date}>{day.date}</time><span className="ml-2 text-xs font-normal text-muted-foreground">{day.entries.length} 条</span></h3>
              <ul className="mt-2 space-y-1.5">
                {day.entries.map((entry) => (
                  <li key={`${entry.title}-${entry.evidence ?? ''}`} className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className={`inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-xs font-medium ${entry.status === '已上线' ? 'border-success/25 bg-success/10 text-success-foreground' : 'border-border/80 bg-muted text-muted-foreground'}`}>{entry.status}</span>
                    {entry.scope === '内部' ? <span className="inline-flex shrink-0 items-center rounded-md border border-border/80 bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">内部</span> : null}
                    <span className="min-w-0 break-words text-foreground">{entry.title}</span>
                    {entry.evidence ? <span className="font-mono text-xs text-muted-foreground">{entry.evidence}</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {diary.earlierMonths.length > 0 || diary.diaryMonth ? (
            <nav aria-label="更早日记" className="mt-4 flex flex-wrap items-center gap-2 border-t border-border/50 pt-3">
              <span className="text-xs text-muted-foreground">更早日记：</span>
              {diary.earlierMonths.map((m) => (
                <Link
                  key={m}
                  href={`${changelogFilterHref({ month: view.month, lang, version: selectedVersion, group: selectedGroup, q: query, page: paged.page, diary: m })}#changelog-diary-heading`}
                  prefetch={false}
                  className="inline-flex min-h-11 items-center rounded-md border border-border/80 px-3 text-xs text-link transition-colors hover:bg-muted hover:underline"
                >
                  {m} 日记
                </Link>
              ))}
              {diary.diaryMonth ? (
                <Link
                  href={`${changelogFilterHref({ month: view.month, lang, version: selectedVersion, group: selectedGroup, q: query, page: paged.page })}#changelog-diary-heading`}
                  prefetch={false}
                  className="inline-flex min-h-11 items-center rounded-md border border-border/80 px-3 text-xs text-link transition-colors hover:bg-muted hover:underline"
                >
                  返回最近日记
                </Link>
              ) : null}
            </nav>
          ) : null}
        </section>

        <section aria-labelledby="changelog-stats-heading">
          <h2 id="changelog-stats-heading" className="sr-only">
            开发统计总览
          </h2>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <StatCard label="总提交数" value={String(stats.totalCommits)} />
            <StatCard label="活跃天数" value={String(stats.activeDays)} />
            <div className="col-span-2 sm:col-span-1">
              <StatCard label="起止日期" value={`${stats.range.start} → ${stats.range.end}`} />
            </div>
            <StatCard label="当前版本" value={`v${file.currentVersion}`} />
          </dl>
          <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
            {GROUP_ORDER.map((group) => (
              <StatCard key={group} label={GROUP_LABELS[group]} value={String(stats.groups[group])} />
            ))}
          </dl>
        </section>

        {releases.length > 0 ? (
          <section aria-labelledby="changelog-releases-heading" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="changelog-releases-heading" className="flex items-center gap-2 text-lg font-semibold text-foreground">
                <Layers className="h-4 w-4 text-primary" aria-hidden />
                <span>版本里程碑（SemVer {releases.length} 阶段）</span>
              </h2>
              {selectedVersion ? (
                <Link
                  href={changelogFilterHref({ month: view.month, lang, group: selectedGroup, q: query })}
                  prefetch={false}
                  className="inline-flex min-h-11 items-center rounded-md px-3 text-xs font-medium text-link underline-offset-4 hover:underline"
                >
                  查看全部版本
                </Link>
              ) : null}
            </div>
            <ol className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {releases.map((rel) => {
                const isSelected = selectedVersion === rel.version
                const href = isSelected
                  ? changelogFilterHref({ month: view.month, lang, group: selectedGroup, q: query })
                  : changelogFilterHref({ lang, version: rel.version, group: selectedGroup, q: query })
                return (
                  <li key={rel.version}>
                    <Link
                      href={href}
                      prefetch={false}
                      aria-current={isSelected ? 'true' : undefined}
                      className={
                        isSelected
                          ? 'flex h-full flex-col justify-between rounded-xl border border-primary bg-primary/5 p-3.5 shadow-xs transition-colors'
                          : 'flex h-full flex-col justify-between rounded-xl border border-border/80 bg-card p-3.5 shadow-xs transition-colors hover:border-primary/40 hover:bg-muted/40'
                      }
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center rounded-full border border-primary/25 bg-primary/10 px-2.5 py-0.5 font-mono text-xs font-bold tabular-nums text-primary">
                            v{rel.version}
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                            {rel.startDate === rel.endDate ? rel.startDate : `${rel.startDate.slice(5)} ~ ${rel.endDate.slice(5)}`}
                          </span>
                        </div>
                        {rel.summary ? (
                          <p className="line-clamp-2 text-xs leading-relaxed text-foreground">{rel.summary}</p>
                        ) : (
                          <p className="text-xs text-muted-foreground">里程碑迭代与稳定性交付</p>
                        )}
                      </div>
                      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-border/50 pt-2 font-mono text-[11px] text-muted-foreground tabular-nums">
                        <span>{rel.totalCommits} 提交</span>
                        <span>·</span>
                        <span>{rel.activeDays} 天</span>
                        {rel.counts.feat > 0 ? <span className="text-success-foreground">+{rel.counts.feat} 功能</span> : null}
                        {rel.counts.perf > 0 ? <span className="text-info-foreground">{rel.counts.perf} 优化</span> : null}
                      </div>
                    </Link>
                  </li>
                )
              })}
            </ol>
          </section>
        ) : null}

        <section aria-labelledby="changelog-filter-heading" className="space-y-3 rounded-xl border border-border/80 bg-card p-4 shadow-xs">
          <h2 id="changelog-filter-heading" className="sr-only">
            筛选与检索更新记录
          </h2>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <nav aria-label="按变更类型筛选更新日志" className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-xs text-muted-foreground">类型：</span>
              <Link
                href={changelogFilterHref({ month: view.month, lang, version: selectedVersion, q: query })}
                prefetch={false}
                aria-current={selectedGroup === 'all' ? 'page' : undefined}
                className={
                  selectedGroup === 'all'
                    ? 'inline-flex min-h-11 items-center justify-center rounded-md border border-primary bg-primary/10 px-3 text-xs font-semibold text-primary'
                    : 'inline-flex min-h-11 items-center justify-center rounded-md border border-border/80 px-3 text-xs text-link transition-colors hover:bg-muted hover:underline'
                }
              >
                全部类型
              </Link>
              {GROUP_ORDER.map((g) => (
                <Link
                  key={g}
                  href={changelogFilterHref({ month: view.month, lang, version: selectedVersion, group: g, q: query })}
                  prefetch={false}
                  aria-current={selectedGroup === g ? 'page' : undefined}
                  className={
                    selectedGroup === g
                      ? 'inline-flex min-h-11 items-center justify-center rounded-md border border-primary bg-primary/10 px-3 text-xs font-semibold text-primary'
                      : 'inline-flex min-h-11 items-center justify-center rounded-md border border-border/80 px-3 text-xs text-link transition-colors hover:bg-muted hover:underline'
                  }
                >
                  {GROUP_LABELS[g]}
                </Link>
              ))}
            </nav>

            <form method="GET" action="/changelog" className="flex w-full items-center gap-2 sm:w-auto">
              {view.month ? <input type="hidden" name="month" value={view.month} /> : null}
              {lang !== 'all' ? <input type="hidden" name="lang" value={lang} /> : null}
              {selectedVersion ? <input type="hidden" name="version" value={selectedVersion} /> : null}
              {selectedGroup !== 'all' ? <input type="hidden" name="group" value={selectedGroup} /> : null}
              <label htmlFor="changelog-q" className="sr-only">
                搜索更新日志关键词或 commit sha
              </label>
              <div className="relative flex-1 sm:w-56">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
                <input
                  id="changelog-q"
                  name="q"
                  type="search"
                  defaultValue={query}
                  placeholder="搜功能/修复/sha..."
                  className="h-11 w-full rounded-md border border-border/80 bg-background pl-8 pr-3 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </div>
              <button
                type="submit"
                className="inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-md bg-primary px-3.5 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90"
              >
                搜索
              </button>
              {hasExtraFilter ? (
                <Link
                  href={changelogHref(view.month, lang)}
                  prefetch={false}
                  className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-md border border-border/80 px-3 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  清空
                </Link>
              ) : null}
            </form>
          </div>

          <nav aria-label="按语言筛选更新日志" className="flex flex-wrap items-center gap-2 border-t border-border/50 pt-3">
            <span className="text-xs text-muted-foreground">语言：</span>
            <Link
              href={changelogHref(view.month, 'all')}
              prefetch={false}
              aria-current={lang === 'all' ? 'page' : undefined}
              className={
                lang === 'all'
                  ? 'inline-flex min-h-11 items-center justify-center rounded-md border border-primary bg-primary/10 px-3 text-xs font-semibold text-primary'
                  : 'inline-flex min-h-11 items-center justify-center rounded-md border border-border/80 px-3 text-xs text-link transition-colors hover:bg-muted hover:underline'
              }
            >
              全部
            </Link>
            <Link
              href={changelogHref(view.month, 'zh')}
              prefetch={false}
              aria-current={lang === 'zh' ? 'page' : undefined}
              className={
                lang === 'zh'
                  ? 'inline-flex min-h-11 items-center justify-center rounded-md border border-primary bg-primary/10 px-3 text-xs font-semibold text-primary'
                  : 'inline-flex min-h-11 items-center justify-center rounded-md border border-border/80 px-3 text-xs text-link transition-colors hover:bg-muted hover:underline'
              }
            >
              中文
            </Link>
            <Link
              href={changelogHref(view.month, 'en')}
              prefetch={false}
              aria-current={lang === 'en' ? 'page' : undefined}
              className={
                lang === 'en'
                  ? 'inline-flex min-h-11 items-center justify-center rounded-md border border-primary bg-primary/10 px-3 text-xs font-semibold text-primary'
                  : 'inline-flex min-h-11 items-center justify-center rounded-md border border-border/80 px-3 text-xs text-link transition-colors hover:bg-muted hover:underline'
              }
            >
              英文
            </Link>
            {lang !== 'all' ? (
              <span role="status" aria-live="polite" className="text-xs text-muted-foreground">
                当前只显示{lang === 'zh' ? '中文' : '英文'}提交，共 {filteredTotal} 条
              </span>
            ) : null}
          </nav>
        </section>

        {view.fallback ? (
          <p role="status" aria-live="polite" className="text-xs text-muted-foreground">
            未找到该月记录，已显示最近更新
          </p>
        ) : null}

        {view.month ? (
          <p className="text-sm text-muted-foreground">
            {view.month} 全部 {view.days.length} 个更新日 ·{' '}
            <Link
              href={changelogHref(null, lang)}
              prefetch={false}
              className="inline-flex min-h-11 items-center text-link underline-offset-4 hover:underline"
            >
              返回最近更新
            </Link>
          </p>
        ) : null}

        {stats.activeDays === 0 || view.days.length === 0 ? (
          <EmptyState
            icon={<History className="h-6 w-6" aria-hidden />}
            iconTone="muted"
            title="暂无更新记录"
            description="仓库还没有可汇总的提交；有新的提交后本页会自动生成。"
            action={
              <Link
                href="/"
                className="inline-flex min-h-11 items-center rounded-md border border-border-strong px-4 py-2 text-sm text-foreground transition-colors hover:bg-muted"
              >
                回首页
              </Link>
            }
          />
        ) : (
          <section aria-labelledby="changelog-timeline-heading" className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="changelog-timeline-heading" className="text-lg font-semibold text-foreground">
                {selectedVersion
                  ? `v${selectedVersion} 版本更新明细`
                  : view.month
                    ? `${view.month} 更新记录`
                    : hasExtraFilter
                      ? '筛选结果'
                      : '最近更新'}
                {selectedGroup !== 'all' ? ` · ${GROUP_LABELS[selectedGroup]}` : ''}
                {query ? ` · 「${query}」` : ''}
                {lang !== 'all' ? `（仅${lang === 'zh' ? '中文' : '英文'}）` : ''}
              </h2>
              {filteredScope ? (
                <span className="text-xs text-muted-foreground">
                  命中 {filteredScope.totalMatchedDays} 个更新日{filteredScope.truncated ? `（仅显示最近 ${filteredScope.days.length} 天）` : ''}
                </span>
              ) : null}
            </div>
            {paged.days.length === 0 ? (
              <p role="status" className="rounded-xl border border-border/80 bg-card p-4 text-sm text-muted-foreground">
                当前筛选下没有更新记录
              </p>
            ) : (
              paged.days.map((day) => (
                <DaySection key={day.date} day={day} />
              ))
            )}
          </section>
        )}

        {paged.totalPages > 1 ? (
          <nav aria-label="更新日志分页" className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-4">
            {paged.page > 1 ? (
              <Link
                href={changelogFilterHref({ month: view.month, lang, version: selectedVersion, group: selectedGroup, q: query, page: paged.page - 1, diary: diary.diaryMonth })}
                prefetch={false}
                rel="prev"
                className="inline-flex min-h-11 items-center rounded-md border border-border/80 px-3 text-xs text-link transition-colors hover:bg-muted hover:underline"
              >
                ← 上一页（更新）
              </Link>
            ) : (
              <span />
            )}
            <span role="status" className="text-xs text-muted-foreground tabular-nums">
              第 {paged.page} / {paged.totalPages} 页 · 显示第 {paged.shownFrom}–{paged.shownTo} 条 / 共 {paged.totalCommits} 条
            </span>
            {paged.page < paged.totalPages ? (
              <Link
                href={changelogFilterHref({ month: view.month, lang, version: selectedVersion, group: selectedGroup, q: query, page: paged.page + 1, diary: diary.diaryMonth })}
                prefetch={false}
                rel="next"
                className="inline-flex min-h-11 items-center rounded-md border border-border/80 px-3 text-xs text-link transition-colors hover:bg-muted hover:underline"
              >
                下一页（更早）→
              </Link>
            ) : (
              <span />
            )}
          </nav>
        ) : null}

        {months.length > 0 ? (
          <nav aria-label="按月份查看更新日志" className="space-y-3 border-t border-border/60 pt-4">
            <h2 className="text-sm font-semibold text-foreground">月度研发节奏与更早归档</h2>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {monthRows.map((m) => {
                const month = m.month
                const featPct = m.total > 0 ? Math.round((m.feat / m.total) * 100) : 0
                const fixPct = m.total > 0 ? Math.round((m.fix / m.total) * 100) : 0
                const perfPct = m.total > 0 ? Math.round(((m.perf + m.security) / m.total) * 100) : 0
                return (
                  <li key={month}>
                    <Link
                      href={changelogHref(month, lang)}
                      prefetch={false}
                      className="flex min-h-11 flex-col gap-1.5 rounded-lg border border-border/80 bg-card p-3 text-xs transition-colors hover:border-primary/40 hover:bg-muted/40"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-semibold text-link">{month}</span>
                        <span className="font-mono text-muted-foreground tabular-nums">{m.total} 条提交</span>
                      </div>
                      <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
                        {featPct > 0 ? <span className="bg-success" style={{ width: `${featPct}%` }} /> : null}
                        {fixPct > 0 ? <span className="bg-pinned" style={{ width: `${fixPct}%` }} /> : null}
                        {perfPct > 0 ? <span className="bg-info" style={{ width: `${perfPct}%` }} /> : null}
                      </div>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </nav>
        ) : null}

        <Footer />
      </div>
    </Container>
  )
}