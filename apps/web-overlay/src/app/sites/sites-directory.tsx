import Link from 'next/link'
import { hubGet } from '@/lib/server/hub'
import { fetchPagedCatalog } from '@/lib/server/sites-catalog'
import { categoryDisplayName, loadCategories, type HubCategory } from '@/lib/server/categories'
import {
  buildDirectoryCategoryOptions,
  compareDirectoryDefaultOrder,
  DIRECTORY_CATALOG_PAGE_SIZE,
  type DirectoryCategoryOption,
} from '@/lib/sites-directory-filter'
import { lastPageCount, siteTotalsFromStats, type SiteTotals } from '@/lib/site-totals'
import { configuredSiteOrigin } from '@/lib/seo/origin'
import { itemListLd } from '@/lib/seo/json-ld'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { JsonLd } from '@/components/json-ld'
import type { HubSite } from '@/lib/navhub-api'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { SiteFavicon } from '@/components/site-favicon'
import { AlertTriangle, Globe, ExternalLink, MonitorPlay, ArrowRight } from 'lucide-react'
import { SitesDirectoryFilterableGrid } from '@/components/sites-directory-filterable-grid'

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

export const SITES_PAGE_SIZE = DIRECTORY_CATALOG_PAGE_SIZE
/** 分页按钮最多显示几个页码（控制出链预算） */
const MAX_PAGE_LINKS = 5

export type SitesPageData = {
  all: HubSite[]
  totalPages: number
  /** 取到分块上限、后面还有没取到的数据：此时的 all 不是全量 */
  truncated: boolean
  /** 某一块请求失败（中枢不可用）：all 可能是空或半截，绝不能说成「共收录 N 个」 */
  failed: boolean
  /** 中枢 /api/stats 的统一口径（全库/在架/待修复）；取不到时为 null，页头降级为只写已取条数 */
  totals: SiteTotals | null
  /**
   * 分类筛选下拉选项（A6）：只列本目录真实有站的分类，标题已消歧、带站数。
   * 分类列表取不到时为空数组，网格端隐藏分类筛选（不拿裸 id 充数）。
   */
  categoryOptions: DirectoryCategoryOption[]
}

export async function loadSitesPage(): Promise<SitesPageData> {
  // 按块循环取到「不满一块」为止（见 lib/server/sites-catalog 的契约与残留风险）。
  // 旧写法是写死两块 1000，站点数超过 2000 会静默截断。
  // revalidate=60：目录页是爬虫面，全量列表每次渲染都要取一遍；带 60s Data Cache
  // 后重复抓取不再打穿中枢（站点上下架是低频操作，最多 60s 延迟体现）。
  const [catalog, stats, categories] = await Promise.all([
    fetchPagedCatalog<HubSite>((offset, limit) =>
      hubGet<HubSite[]>(`/api/sites?status=active&limit=${limit}&offset=${offset}`, 60),
    ),
    // 总数口径（P0-③）：与 /import、/custom 同源的中枢 /api/stats；hubGet 失败返回 null，不抛错
    hubGet<{ sites?: number; broken?: number; pending?: number }>('/api/stats', 60),
    // 分类下拉（A6）：只取标题用，站数按本目录实算；失败返回 null，选项置空
    loadCategories(300),
  ])
  // 默认档 = 真收录顺序（createdAt 升序 + id 决胜）：中枢返回顺序是 sort 分桶 +
  // UUID 序，在人眼里就是随机（Wave C 第 15 项）；且 trend_score 每小时重写，
  // 默认顺序不能依赖它。这里排好序，后面的总页数 / 切片 / 分类选项全都基于它，
  // 与 BFF `/api/sites/catalog` 同一顺序（网格筛选后也不会跳变）。
  const ordered = [...catalog.items].sort(compareDirectoryDefaultOrder)
  // 分类选项只列本目录真实有站的分类（count>0）；标题用 categoryDisplayName
  // 消歧（库里有 4 组同名分类，直接用 title 会撞名）。
  const namedCategories: Array<{ id: string; title: string }> = (categories ?? []).map(
    (c: HubCategory) => ({ id: c.id, title: categoryDisplayName(c, categories ?? []) }),
  )
  return {
    all: ordered,
    totalPages: Math.max(1, Math.ceil(ordered.length / SITES_PAGE_SIZE)),
    truncated: catalog.truncated,
    failed: catalog.failed,
    totals: siteTotalsFromStats(stats),
    categoryOptions: buildDirectoryCategoryOptions(ordered, namedCategories),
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

export function sitesPageTitle(page: number): string {
  return page <= 1 ? '全部站点目录' : `全部站点目录（第 ${page} 页）`
}

export function sitesPageDescription(page: number): string {
  return page <= 1
    ? '按收录顺序列出本站收录的全部站点，每页 60 个，可进入详情查看简介、分类与标签。'
    : `全部站点目录第 ${page} 页，每页 60 个站点，可进入详情查看简介、分类与标签。`
}

export async function SitesDirectory({ requested, data }: { requested: number; data: SitesPageData }) {
  const { all, totalPages, truncated, failed, totals } = data
  // 口径统一（P0-③）：总数以 /api/stats 为准；取不到时 totals 为 null，页头降级为只写已取条数
  const totalsClause = totals
    ? `全库 ${totals.total} 个站点（在架 ${totals.active} · 待修复 ${totals.broken}）`
    : null
  const lastCount = totals ? lastPageCount(totals.active, SITES_PAGE_SIZE) : null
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
      <Container as="main" id="main-content">
        <div className="py-6 sm:py-10 max-w-5xl mx-auto space-y-6">
          {/* 面包屑（可见 DOM 与 BreadcrumbList JSON-LD 同源，页 ≥2 只出可见部分） */}
          <Breadcrumbs
            jsonLd={indexable}
            items={[
              { label: '首页', path: '/' },
              { label: '全部站点目录', path: '/sites' },
            ]}
          />
          <header className="space-y-2">
            <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
              全部站点目录
            </h1>
            <p className="text-sm text-muted-foreground">
              {failed
                ? // 「没取回」和「库里没东西」是两件事：写成一个，用户就以为站点被删了。
                  // 这里不报「共收录 N 个」，也不假装是取数上限截断。
                  `目录数据这次没能从山羊胡中枢取回${
                    all.length > 0 ? `，只列出已经取回的 ${all.length} 个站点` : ''
                  }。这不代表站点被删除或下架——稍后重新加载本页即可，也可以先按分类或标签浏览。`
                : truncated
                  ? // 取数没取完时不能写「共收录 N 个」：那个 N 是已取到的条数，不是总数。
                    // 如实说「已列出前 N 个」，并给出分类页这条不依赖整表的路径。
                    `${totalsClause ? `本站${totalsClause}，本次只列出前 ${all.length} 个` : `本站已列出前 ${all.length} 个站点（收录总数超出本次取数上限）`}，当前第 ${current} / ${totalPages} 页，每页 ${SITES_PAGE_SIZE} 个；也可以按分类浏览完整目录。`
                  : `${totalsClause ? `本站${totalsClause}` : `本站共收录 ${all.length} 个站点`}，当前第 ${current} / ${totalPages} 页，每页 ${SITES_PAGE_SIZE} 个${lastCount === null ? '' : `，最后一页 ${lastCount} 条`}。`}
            </p>
            {/* 枢纽互链：目录页同时是「按主题逛」的入口，与页脚入口互补不重复 */}
            <nav aria-label="站内目录" className="flex flex-wrap items-center gap-3 text-xs pt-1">
              <Link href="/category" className="text-primary hover:underline">
                按分类浏览
              </Link>
              <span className="text-border" aria-hidden>
                ·
              </span>
              <Link href="/tags" className="text-primary hover:underline">
                按标签浏览全部站点
              </Link>
              <span className="text-border" aria-hidden>
                ·
              </span>
              <Link href="/collections" className="text-primary hover:underline">
                精选专题合集
              </Link>
            </nav>
          </header>

          {origin && indexable ? (
            <JsonLd
              data={itemListLd(
                origin,
                items.map((site) => ({ id: site.id, title: site.title })),
              )}
            />
          ) : null}

          {/* 跨生态：精选技术视频推荐 */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl border border-primary/20 bg-primary/5 text-xs text-foreground">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="p-2 rounded-lg bg-primary/10 text-primary shrink-0">
                <MonitorPlay className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <span className="font-semibold text-foreground block text-sm">除了工具网站，还想看技术视频教程？</span>
                <span className="text-muted-foreground text-xs block truncate">
                  本站视频库收录 6,000+ 高质量技术视频与实操课程，覆盖前端、后端、AI 等全栈技能
                </span>
              </div>
            </div>
            <Link
              href="/videos"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition-colors shrink-0 text-xs shadow-2xs"
            >
              <span>探索精选视频库</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <SitesDirectoryFilterableGrid initialSites={items} current={current} totalPages={totalPages} totalSites={all.length} categoryOptions={data.categoryOptions} />

          {/* 取数失败时 totalPages 是按半截集合算出来的，页码链接会把用户送到
              并不存在的页（或静默夹到别的页）；只有一页时也无需分页条。
              id="sites-server-pagination"：网格进入全量筛选模式时会把它藏起来
              （全量模式有自己的客户端分页，两套分页绝不同时出现；清掉筛选后
              恢复）。守卫见 test/sites-directory-filter.test.ts。 */}
          {!failed && totalPages > 1 ? (
          <nav id="sites-server-pagination" aria-label="站点目录分页" className="flex flex-wrap items-center gap-2 pt-2">
            {/* 翻页按钮的显隐只认当前页，不认页码窗口边缘：窗口只决定「显示哪几个
                数字」，当前页才决定「能不能翻」。旧写法按窗口边缘判断，第 2、3 页
                的窗口左缘恒为 1、倒数第 2、3 页的窗口右缘恒为末页，上一页 / 下一页 /
                末页会被全藏掉；总页数 ≤5 时窗口盖满，三个按钮全程不出现。
                首页与末页成对出现（面包屑的「首页」指向站首页，不是第 1 页）。 */}
            {current > 1 ? (
              <Link
                href={sitesPageHref(1)}
                className="px-3 py-1.5 text-xs rounded-md border border-border/70 hover:bg-muted/50"
              >
                首页
              </Link>
            ) : null}
            {current > 1 ? (
              <Link
                href={sitesPageHref(current - 1)}
                className="px-3 py-1.5 text-xs rounded-md border border-border/70 hover:bg-muted/50"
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
                    ? 'px-3 py-1.5 text-xs rounded-md border border-primary bg-primary/10 text-primary font-semibold'
                    : 'px-3 py-1.5 text-xs rounded-md border border-border/70 hover:bg-muted/50'
                }
              >
                {n}
              </Link>
            ))}
            {current < totalPages ? (
              <Link
                href={sitesPageHref(current + 1)}
                className="px-3 py-1.5 text-xs rounded-md border border-border/70 hover:bg-muted/50"
              >
                下一页
              </Link>
            ) : null}
            {current < totalPages ? (
              <Link
                href={sitesPageHref(totalPages)}
                className="px-3 py-1.5 text-xs rounded-md border border-border/70 hover:bg-muted/50"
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
        </div>
      </Container>
      <Footer />
    </>
  )
}
