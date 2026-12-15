import type { Metadata } from 'next'
import { Suspense } from 'react'
import Link from 'next/link'
import { History } from 'lucide-react'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { EmptyState } from '@/components/ui/empty-state'
import {
  changelogHref,
  changelogMonths,
  filterDayByLang,
  groupDayCommits,
  GROUP_LABELS,
  GROUP_ORDER,
  loadChangelog,
  normalizeChangelogLang,
  selectChangelogView,
  type ChangelogDay,
  type ChangelogLang,
} from '@/lib/changelog'

/**
 * 更新日志单页（SPEC-更新日志-2026-12-14 §3.9 / §4）。
 *
 * 数据全部来自 src/navsphere/content/changelog.json（生成物，禁止手改），
 * 页面里不写任何快照数字；数据损坏时加载函数抛错让构建失败（fail loud），
 * 绝不静默渲染空列表。
 *
 * 体积控制（§3.9 冻结）：默认视图只 SSR 最近 7 个活跃日，
 * 某月全量走服务端 ?month=YYYY-MM 整页导航；全量 days 永不一次进 HTML。
 * 零客户端组件、零图表库、零日期库——other 组折叠用原生 <details>。
 */

const CANONICAL = '/changelog'
const TITLE = '更新日志'
const DESCRIPTION =
  '山羊胡网址导航的全部开发记录：按天汇总的提交明细、五类变更（新增 / 修复 / 优化 / 安全 / 其他）与版本号，数据由 git 历史自动生成。'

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
        <span className="text-xs text-muted-foreground">{day.count} 条更新</span>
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

/** 一组提交：h3 标题 + 行列表；「其他」组用原生 details 默认折叠（零 JS）。 */
function GroupBlock({
  label,
  group,
  commits,
}: {
  label: string
  group: string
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
  if (group === 'other') {
    return (
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-semibold text-foreground marker:content-none">
          <span>{label} ({commits.length})</span>
          <span className="text-xs font-normal text-muted-foreground group-open:hidden">展开</span>
          <span className="hidden text-xs font-normal text-muted-foreground group-open:inline">收起</span>
        </summary>
        {rows}
      </details>
    )
  }
  return (
    <div>
      <h3 className="text-sm font-semibold text-foreground">
        {label} ({commits.length})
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
  const { stats } = file
  // 中英文切换按钮（2026-12-15）：默认 all 全部显示；zh 只留含汉字的提交；en 只留纯英文提交。
  const rawLang = params.lang
  const lang: ChangelogLang = normalizeChangelogLang(typeof rawLang === 'string' ? rawLang : undefined)
  // 体积控制（SPEC §3.9）：月视图 SSR 该月**全部**活跃日；默认视图只取最近 7 个。
  // 这里必须按 view.month 分支，不能无条件 slice——否则月视图会被截成 7 天，
  // 而标题仍写着「全部 N 个更新日」（2026-12 14 天 / 2026-11 28 天 / 2026-10 20 天）。
  const renderedDays = view.month ? view.days : view.days.slice(0, 7)
  const daysToRender = lang === 'all' ? renderedDays : renderedDays.map((day) => filterDayByLang(day, lang)).filter((day) => day.count > 0)
  const filteredTotal = lang === 'all' ? stats.totalCommits : file.days.reduce((n, day) => n + filterDayByLang(day, lang).count, 0)

  return (
    <Container as="main" id="main-content">
      <div className="mx-auto max-w-5xl space-y-4 py-4 sm:space-y-6 sm:py-8">
        <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">更新日志</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              全部开发记录由 git 历史自动汇总，按更新日倒序展示。
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-primary/20 bg-primary px-3 py-1 font-mono text-xs font-bold tabular-nums whitespace-nowrap text-primary-foreground">
            <span className="font-sans text-xs font-medium">当前版本</span>
            <span>v{file.currentVersion}</span>
          </span>
        </header>

        <nav aria-label="按语言筛选更新日志" className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">语言：</span>
          <Link
            href={changelogHref(view.month, 'all')}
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
            <h2 id="changelog-timeline-heading" className="text-lg font-semibold text-foreground">
              {view.month ? `${view.month} 更新记录` : '最近更新'}
              {lang !== 'all' ? `（仅${lang === 'zh' ? '中文' : '英文'}）` : ''}
            </h2>
            {daysToRender.length === 0 ? (
              <p role="status" className="rounded-xl border border-border/80 bg-card p-4 text-sm text-muted-foreground">
                当前筛选下没有更新记录
              </p>
            ) : (
              daysToRender.map((day) => (
                <DaySection key={day.date} day={day} />
              ))
            )}
          </section>
        )}

        {months.length > 0 ? (
          <nav aria-label="按月份查看更新日志" className="space-y-2 border-t border-border/60 pt-4">
            <h2 className="text-sm font-semibold text-foreground">更早的更新</h2>
            <ul className="flex flex-wrap gap-2">
              {months.map((month) => (
                <li key={month}>
                  <Link
                    href={changelogHref(month, lang)}
                    className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border/80 px-3 text-xs text-link transition-colors hover:bg-muted hover:underline"
                  >
                    {month}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}

        <Footer />
      </div>
    </Container>
  )
}