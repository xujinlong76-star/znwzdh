import Link from 'next/link'
import { cacheLife, cacheTag } from 'next/cache'
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { hubGet } from '@/lib/server/hub'
import { fetchPagedCatalog } from '@/lib/server/sites-catalog'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { itemListLd } from '@/lib/seo/json-ld'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import type { HubSite } from '@/lib/navhub-api/types';
import { PageShell, PageHeader } from '@/components/page-shell'
import { PromoBanner } from '@/components/promo-banner'
import { Footer } from '@/components/footer'
import { AlertTriangle, Globe, MonitorPlay, ArrowRight } from 'lucide-react'
import { SitesDirectoryFilterableGrid } from '@/components/sites-directory-filterable-grid'
import type { SearchableSite } from '@/components/sites-directory-filterable-grid'
import { computeCategoryRanks, PRICING_LABELS } from '@/lib/site-decision'
import { rankPercentile } from '@/lib/site-counts'
import type { SiteCardSignal } from '@/lib/site-signals'
/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

/**
 * 全站站点目录（`/sites`）的服务端取数与主体视图，由第 1 页与 `/sites/p/{n}` 共用。
 *
 * 为什么分页不再是 `?page=N`（2026-10-22，与分类页同一约束）：`/sites` 现在带
 * `revalidate` 进 ISR，而页面签名一旦读 `searchParams`，未预渲染的组合在按需生成时
 * 会抛 `DYNAMIC_SERVER_USAGE`（分类页第 2 页在生产构建里实测 500）。旧形态
 * `?page=N`（N≥2）由 `next.config.js` 的 `redirects()` 308 到新路径。
 *
 * 索引口径不变（别改错）：
 * - 页 1 可索引 + 自指 canonical；
 * - 页 ≥2 `{index:false, follow:true}` + 自指 canonical（回指页 1 会让 2..N 页被判
 *   重复丢弃；`follow` 绝不能为 false，否则全部 `/site/{id}` 详情页的权重传递就断了）；
 * - `?page=1` 不拦：多余的 query 不影响裸 URL 的 canonical 归一，与分类页同一口径。
 */

/**
 * searchableSites 与 initialSites 都只需要六字段：filterSitesByQuery 读
 * title/url/description/tags，卡片渲染读 id/title/description/url/iconKey。
 * 整份 HubSite（relations/actions/liveMetrics/health/facets…）序列化进 RSC
 * flight 是 sites.html 4.6MB 的主因；当前页 60 条 initialSites 此前仍全量
 * 下发（2026-12-24 实测线上 /sites 2.40MB、facets 字面量 60 处），一并投影。
 * 本地投影，不改契约、不改 HubSite 定义，条数不变（totalSites 仍用 all.length）。
 */


function projectSearchableSites(all: HubSite[]): SearchableSite[] {
  return all.map((site) => ({
    id: site.id,
    title: site.title,
    url: site.url,
    description: site.description,
    tags: site.tags,
    iconKey: site.iconKey,
  }))
}

/**
 * 目录卡决策信号种子（U-8 + 卡片信号回填）：与批量端点同形的
 * SiteCardSignal，只给当前页 60 条下发作首帧种子——全量下发会把
 * sites.html 的 flight 预算打穿（见 projectSearchableSites 的 4.6MB
 * 教训）。名次用全量清单本地算（computeCategoryRanks 与中枢
 * categoryRankOf 同序，分位口径 total>=10 与中枢一致）；健康只带
 * 即时状态（趋势要 health_checks 历史，客户端批量取数回来后补齐）。
 * 筛选模式下不在本页的站点由客户端按当前显示 id 批量取信号。
 */
function directorySignals(items: HubSite[], all: HubSite[]): Record<string, SiteCardSignal> {
  const ranks = computeCategoryRanks(all)
  const out: Record<string, SiteCardSignal> = {}
  for (const site of items) {
    const pricingValue = (site.facets?.pricing?.[0] ?? '').trim().toLowerCase()
    const pricingLabel = Object.hasOwn(PRICING_LABELS, pricingValue) ? PRICING_LABELS[pricingValue] : undefined
    const rank = ranks.get(site.id) ?? null
    const lastCheckedAt = site.health?.lastCheckedAt ?? null
    setOwnRecordValue(out, site.id, {
      pricing: pricingLabel ? { value: pricingValue, label: pricingLabel } : null,
      categoryRank: rank
        ? {
            rank: rank.rank,
            total: rank.total,
            // 分位唯一公式（lib/site-counts），与详情页/批量信号同源。
            percentile: rankPercentile(rank.rank, rank.total),
          }
        : null,
      health: {
        ok: lastCheckedAt === null ? null : Boolean(site.health?.ok),
        lastCheckedAt,
        checks: 0,
        okRate: null,
        trend: null,
      },
    })
  }
  return out
}

export const SITES_PAGE_SIZE = 60
/** 分页按钮最多显示几个页码（控制出链预算） */
const MAX_PAGE_LINKS = 5

export type SitesPageData = {
  all: HubSite[]
  totalPages: number
  /** 取到分块上限、后面还有没取到的数据：此时的 all 不是全量 */
  truncated: boolean
  /** 某一块请求失败（中枢不可用）：all 可能是空或半截，绝不能说成「共收录 N 个」 */
  failed: boolean
}

/**
 * 按块循环取全量活跃站点目录（60s 缓存）。
 *
 * @returns 全量站点、总页数、是否截断与是否取数失败
 */
export async function loadSitesPage(): Promise<SitesPageData> {
  try {
    return await loadSitesPageCached()
  } catch {
    // 取数失败不进缓存（见 loadSitesPageCached）：这里只做当次降级渲染，
    // 下一次请求会重新取数，中枢一恢复目录立刻回来。
    return { all: [], totalPages: 1, truncated: false, failed: true }
  }
}

async function loadSitesPageCached(): Promise<SitesPageData> {
  'use cache'
  cacheLife({ stale: 30, revalidate: 60, expire: 600 })
  cacheTag(HUB_CACHE_TAG)
  // 按块循环取到「不满一块」为止（见 lib/server/sites-catalog 的契约与残留风险）。
  // 旧写法是写死两块 1000，站点数超过 2000 会静默截断。
  // revalidate=60：目录页是爬虫面，全量列表每次渲染都要取一遍；带 60s Data Cache
  // 后重复抓取不再打穿中枢（站点上下架是低频操作，最多 60s 延迟体现）。
  const catalog = await fetchPagedCatalog<HubSite>((offset, limit) =>
    hubGet<HubSite[]>(`/api/sites?status=active&limit=${limit}&offset=${offset}`, 60),
  )
  // 失败结果绝不进缓存：此前 failed 数据照常返回并被 'use cache' 存满
  // expire=600，中枢恢复后目录仍持续供出 0 条（fullscan-1211 A-01 实测
  // STALE 失败页）。抛错让缓存层不落盘，由外层 catch 当次降级。
  if (catalog.failed) throw new Error('sites catalog fetch failed')
  return {
    all: catalog.items,
    totalPages: Math.max(1, Math.ceil(catalog.items.length / SITES_PAGE_SIZE)),
    truncated: catalog.truncated,
    failed: catalog.failed,
  }
}

/** 第 1 页是裸路径：`/sites?page=1` 与 `/sites` 是同一个页面，不能两个形态都发出去 */
export function sitesPageHref(page = 1): string {
  return page > 1 ? `/sites/p/${page}` : '/sites'
}

/**
 * 页码归一：把请求页夹进 `[1, totalPages]`。
 *
 * `/sites/p/{n}` 的元信息与实际跳转必须用同一条规则算出目标页，否则
 * 「canonical 指向的 URL」和「308 落地的 URL」会各说各话。
 */
export function sitesNormalizedPage(requested: number, totalPages: number): number {
  return Math.min(Math.max(1, requested), totalPages)
}

// 站点目录页标题：第 1 页无后缀，其余页带页码。
export function sitesPageTitle(page: number): string {
  return page <= 1 ? '全部站点目录' : `全部站点目录（第 ${page} 页）`
}

// 站点目录页描述：第 1 页与分页文案区分。
export function sitesPageDescription(page: number): string {
  return page <= 1
    ? '按收录顺序列出本站收录的全部站点，每页 60 个，可进入详情查看简介、分类与标签。'
    : `全部站点目录第 ${page} 页，每页 60 个站点，可进入详情查看简介、分类与标签。`
}

/**
 * 站点目录渲染组件：分页切片 + 结构化数据（仅第 1 页）。
 *
 * @param requested 请求页码
 * @param data loadSitesPage 取回的全量目录数据
 */
export async function SitesDirectory({ requested, data }: { requested: number; data: SitesPageData }) {
  const { all, totalPages, truncated, failed } = data
  // 归一只认 sitesNormalizedPage 这一处：路由的 canonical/308 与这里的渲染必须同值，
  // 否则「元信息说第 2 页、正文渲染第 3 页」这类断档没人兜得住。
  const current = sitesNormalizedPage(requested, totalPages)
  const start = (current - 1) * SITES_PAGE_SIZE
  const items = all.slice(start, start + SITES_PAGE_SIZE)

  // 结构化数据与可索引面包屑只挂页 1：noindex 页输出 JSON-LD 没有意义，
  // 反而让「声明可索引」与 meta robots 自相矛盾。
  //
  // origin 走 configuredSiteOrigin()（只读环境变量，绝不碰 headers()）：`/sites`
  // 是没有动态段的静态路径，渲染链上任何一处 `headers()` 都会让它在构建期
  // 判为 ƒ、`revalidate` 全废——而 Docker 的 `pnpm build` 阶段恰好拿不到
  // NAVHUB_SITE_URL（那是运行时注入的）。构建期因此少了 origin，只是让首份快照
  // 的 canonical/og 用相对地址（爬虫按页面 URL 解析，成立）；运行时后台
  // revalidate 重新生成时读得到配置，绝对地址自愈，最迟一个 revalidate 周期。
  const origin = configuredSiteOrigin()
  const indexable = origin !== null && current === 1

  // 页码窗口：围绕当前页取最多 MAX_PAGE_LINKS 个
  const half = Math.floor(MAX_PAGE_LINKS / 2)
  let from = Math.max(1, current - half)
  const to = Math.min(totalPages, from + MAX_PAGE_LINKS - 1)
  from = Math.max(1, to - MAX_PAGE_LINKS + 1)

  return (
    <>
      <PageShell as="main" id="main-content" width="doc">
        {/* 面包屑（可见 DOM 与 BreadcrumbList JSON-LD 同源，页 ≥2 只出可见部分） */}
        <Breadcrumbs
          jsonLd={indexable}
          items={[
            { label: '首页', path: '/' },
            { label: '全部站点目录', path: '/sites' },
          ]}
        />
        <PageHeader
          title="全部站点目录"
          description={
            failed
              ? // 「没取回」和「库里没东西」是两件事：写成一个，用户就以为站点被删了。
                // 这里不报「共收录 N 个」，也不假装是取数上限截断。
                `目录数据这次没能从58q8中枢取回${
                  all.length > 0 ? `，只列出已经取回的 ${all.length} 个站点` : ''
                }。这不代表站点被删除或下架——稍后重新加载本页即可，也可以先按分类或标签浏览。`
              : truncated
                ? // 取数没取完时不能写「共收录 N 个」：那个 N 是已取到的条数，不是总数。
                  // 如实说「已列出前 N 个」，并给出分类页这条不依赖整表的路径。
                  `本站已列出前 ${all.length} 个站点（收录总数超出本次取数上限），当前第 ${current} / ${totalPages} 页，每页 ${SITES_PAGE_SIZE} 个；也可以按分类浏览完整目录。`
                : `本站共收录 ${all.length} 个站点，当前第 ${current} / ${totalPages} 页，每页 ${SITES_PAGE_SIZE} 个。`
          }
          links={[
            { href: '/category', label: '按分类浏览' },
            { href: '/tags', label: '按标签浏览全部站点' },
            { href: '/collections', label: '精选专题合集' },
            { href: '/scenes', label: '场景工作流找工具' },
            { href: '/similar', label: '找平替工具' },
          ]}
        />

          {origin && indexable ? (
            <JsonLd
              data={itemListLd(
                origin,
                items.map((site) => ({ id: site.id, title: site.title })),
              )}
            />
          ) : null}

          {/* 跨生态：精选技术视频推荐（PromoBanner 原语：可关闭，7 天内不再显示） */}
          <PromoBanner
            storageKey="navhub.promo.video-hub.v1"
            icon={<MonitorPlay className="w-4 h-4" />}
            title="除了工具网站，还想看技术视频教程？"
            description="本站视频库收录高质量技术视频与实操课程，覆盖前端、后端、AI 等全栈技能"
            actionHref="/videos"
            actionLabel={
              <>
                <span>探索精选视频库</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </>
            }
          />

          <SitesDirectoryFilterableGrid
            initialSites={projectSearchableSites(items)}
            searchableSites={projectSearchableSites(all)}
            signalsById={directorySignals(items, all)}
            totalPages={totalPages}
            totalSites={all.length}
            truncated={truncated}
            failed={failed}
          />

          {/* 取数失败时 totalPages 是按半截集合算出来的，页码链接会把用户送到
              并不存在的页（或静默夹到别的页）；只有一页时也无需分页条。 */}
          {!failed && totalPages > 1 ? (
          <nav id="sites-pagination" aria-label="站点目录分页" className="flex flex-wrap items-center gap-2 pt-2">
            {/* 翻页按钮的显隐只认当前页，不认页码窗口边缘：窗口只决定「显示哪几个
                数字」，当前页才决定「能不能翻」。旧写法按窗口边缘判断，第 2、3 页
                的窗口左缘恒为 1、倒数第 2、3 页的窗口右缘恒为末页，上一页 / 下一页 /
                末页会被全藏掉；总页数 ≤5 时窗口盖满，三个按钮全程不出现。
                首页与末页成对出现（面包屑的「首页」指向站首页，不是第 1 页）。 */}
            {current > 1 ? (
              <Link
                href={sitesPageHref(1)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border/70 px-3 py-1.5 text-xs hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                首页
              </Link>
            ) : null}
            {current > 1 ? (
              <Link
                href={sitesPageHref(current - 1)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border/70 px-3 py-1.5 text-xs hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                上一页
              </Link>
            ) : null}
            {Array.from({ length: to - from + 1 }, (_, i) => from + i).map((n) => (
              <Link
                key={n}
                href={sitesPageHref(n)}
                aria-current={n === current ? 'page' : undefined}
                className={
                  n === current
                    ? 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-primary bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary'
                    : 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border/70 px-3 py-1.5 text-xs hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary'
                }
              >
                {n}
              </Link>
            ))}
            {current < totalPages ? (
              <Link
                href={sitesPageHref(current + 1)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border/70 px-3 py-1.5 text-xs hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                下一页
              </Link>
            ) : null}
            {current < totalPages ? (
              <Link
                href={sitesPageHref(totalPages)}
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md border border-border/70 px-3 py-1.5 text-xs hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                末页
              </Link>
            ) : null}
          </nav>
          ) : null}

          {failed ? (
            // 空列表 + 失败：必须留一个「这不是没数据」的落点，否则用户只会看到一片空白
            <div
              role="status"
              className="rounded-xl border border-amber-500/40 bg-amber-500/5 px-4 py-3 text-xs text-amber-700 dark:text-amber-400 flex flex-wrap items-center gap-x-2 gap-y-1"
            >
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />
              <span>站点列表本次没能加载出来（中枢没响应或返回异常），不是本站没有收录。</span>
              <a
                href={sitesPageHref(1)}
                className="underline underline-offset-2 hover:no-underline font-medium"
              >
                重新加载目录
              </a>
            </div>
          ) : items.length === 0 ? (
            <p className="text-sm text-muted-foreground flex items-center gap-2">
              <Globe className="w-4 h-4" aria-hidden />
              暂无可展示的站点。
            </p>
          ) : null}
      </PageShell>
      <Footer />
    </>
  )
}
