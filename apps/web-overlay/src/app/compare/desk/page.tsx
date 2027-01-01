import type { Metadata } from 'next'
import { connection } from 'next/server'
import { Container } from '@/components/ui/container'
import { Footer } from '@/components/footer'
import { Breadcrumbs } from '@/components/breadcrumbs'
import { CompareDeskView } from '@/components/compare-desk-view'
import { CompareDeskControlsLazy } from '@/components/compare-desk-controls-lazy'
import { pageShareMetadata } from '@/lib/seo/metadata'
import {
  COMPARE_DESK_MAX_SITES,
  COMPARE_DESK_MIN_SITES,
  resolveCompareDeskQuery,
  validateCompareDeskRefs,
} from '@/lib/compare-desk-refs'
import { loadCompareDeskData, loadCompareDeskSuggestions } from '@/lib/server/compare-desk-loader'

/**
 * A4 决策对比台（/compare/desk，SSR 可读，支持 ?sites=slug1,slug2 分享 URL）。
 *
 * 读取查询参数决定需要对比的 2–4 个站点，故使用 instant = false + connection()
 * 让首字节 HTML 直出完整对比表与失效平替说明（不进入构建期预渲染）。
 * 参数组合无穷，meta 维持 noindex, follow + canonical 收敛到 /compare/desk。
 */
export const instant = false

export async function generateMetadata(): Promise<Metadata> {
  const title = '决策对比台'
  const description =
    '任选 2–4 个站点并排对照免费口径、注册门槛、中文支持、存活状态、子站数量与平替关系；无证据显示暂无证据，不猜不打分。'
  return {
    title: title,
    description: description,
    robots: { index: false, follow: true },
    alternates: { canonical: '/compare/desk' },
    ...(await pageShareMetadata({
      url: '/compare/desk',
      title,
      description,
    })),
  }
}

export default async function CompareDeskPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  await connection()
  const params = await searchParams
  const rawRefs = resolveCompareDeskQuery(params)
  const validation = validateCompareDeskRefs(rawRefs)
  const isTooMany = !validation.ok && validation.reason === 'too_many'
  const truncatedRefs = isTooMany ? validation.refs.slice(COMPARE_DESK_MAX_SITES) : []

  const emptyMatrix = {
    sites: [],
    diffByDimension: {
      freeQuota: false,
      registration: false,
      chineseSupport: false,
      availability: false,
      subLinksCount: false,
      alternatives: false,
    },
  }

  const loaded = isTooMany
    ? {
        matrix: emptyMatrix,
        missingRefs: [] as string[],
        dedupedRefs: [],
        hubDegraded: false,
        suggestions: await loadCompareDeskSuggestions(validation.refs, 8),
      }
    : await loadCompareDeskData(validation.ok ? validation.refs : validation.refs)

  const activeTitles: Record<string, string> = {}
  const activeIds: string[] = []
  const activeSlugs: string[] = []
  for (const site of loaded.matrix.sites) {
    activeTitles[site.canonicalRef] = site.title
    activeTitles[site.id] = site.title
    activeIds.push(site.id)
    if (site.slug) {
      activeTitles[site.slug] = site.title
      activeSlugs.push(site.slug)
    }
  }
  const controlRefs = isTooMany
    ? validation.refs
    : [...loaded.matrix.sites.map((s) => s.canonicalRef), ...loaded.missingRefs]

  const validationMessage = isTooMany
    ? `一次最多对比 ${COMPARE_DESK_MAX_SITES} 个站点（当前请求 ${validation.refs.length} 个），已拒绝渲染对比表；超出上限的站点：${truncatedRefs.join('、')}。`
    : validation.ok
      ? loaded.matrix.sites.length < COMPARE_DESK_MIN_SITES
        ? loaded.dedupedRefs.length > 0 && loaded.missingRefs.length === 0
          ? '合并指向同一站点的重复引用后不足 2 个不同站点，请再添加至少 1 个站点。'
          : '部分站点引用未在站内找到，当前可对比站点不足 2 个，请补充添加。'
        : null
      : validation.message

  return (
    <Container as="main" id="main-content">
      <div className="py-6 sm:py-10 max-w-6xl mx-auto space-y-6">
        <Breadcrumbs
          jsonLd={false}
          items={[
            { label: '首页', path: '/' },
            { label: '横向对比', path: '/compare' },
            { label: '决策对比台', path: '/compare/desk' },
          ]}
        />
        <header className="space-y-1.5">
          <h1 className="text-xl sm:text-2xl font-bold text-foreground">决策对比台</h1>
          <p className="text-xs sm:text-sm leading-relaxed text-muted-foreground">
            任选 2–4 个站点并排对照免费口径、注册、中文、存活、子站数与平替，每格附真实来源与时间归属；
            失效站自动给出站内平替并说明触发原因。无证据格显示「暂无证据」，不猜测、不打分。
          </p>
        </header>

        <CompareDeskControlsLazy
          activeRefs={controlRefs}
          activeIds={activeIds}
          activeSlugs={activeSlugs}
          activeTitles={activeTitles}
          suggestions={loaded.suggestions}
          validationMessage={validationMessage}
        />

        <CompareDeskView
          matrix={loaded.matrix}
          missingRefs={loaded.missingRefs}
          truncatedRefs={truncatedRefs}
          dedupedRefs={loaded.dedupedRefs}
          hubDegraded={loaded.hubDegraded}
        />
      </div>
      <Footer />
    </Container>
  )
}
