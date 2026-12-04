'use client'

import { useState, useMemo } from 'react'
import Link from 'next/link'
import { SiteFavicon } from '@/components/site-favicon'
import { Search, ExternalLink, ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FilterBar } from '@/components/filter-bar'
import { SiteCard } from '@/components/site-card'
import { EmptyState } from '@/components/ui/empty-state'
import type { HubSite } from '@/lib/navhub-api'
/** 搜索载荷只需六字段（filterSitesByQuery 的四个匹配字段 + 卡片渲染的 id/iconKey）。 */
export type SearchableSite = Pick<HubSite, 'id' | 'title' | 'url' | 'description' | 'tags' | 'iconKey'>
import { useLocalSearchRecorder } from '@/lib/local-search-record'
import { safeHref } from '@/lib/safe-url'

/** 筛选结果最多平铺展示多少条（其余只报总数，不分页） */
export const SEARCH_RESULT_LIMIT = 60

/**
 * 纯函数：按标题 / 链接 / 描述 / tags 匹配（与旧版内联逻辑同一语义，
 * 抽出来是为了 node 测试环境能直接单测——仓库无 jsdom，组件无法挂载交互）。
 */
export function filterSitesByQuery(sites: SearchableSite[], query: string): SearchableSite[] {
  const q = query.trim().toLowerCase()
  if (!q) return sites

  return sites.filter((site) => {
    const titleHit = site.title?.toLowerCase().includes(q)
    const urlHit = site.url?.toLowerCase().includes(q)
    const descHit = site.description?.toLowerCase().includes(q)
    const tagsHit = site.tags?.some((t) => t.toLowerCase().includes(q))
    return titleHit || urlHit || descHit || tagsHit
  })
}

interface SitesDirectoryFilterableGridProps {
  /** 当前页 60 条：无查询时照常渲染分页 */
  initialSites: HubSite[]
  /** 已取回的全部站点（父级 loadSitesPage 的 all）：有查询时只筛它，不只筛当前页 */
  searchableSites: SearchableSite[]
  /**
   * 当前页站点的决策信号（U-8：健康/价格/分类名次，服务端算好下发）。
   * 筛选模式下不在本页的站点没有信号，卡片不渲染信号行——宁缺勿假。
   */
  signalsById?: Record<string, DirectorySiteSignal>
  totalPages: number
  totalSites: number
  /** 取到分块上限、后面还有没取到的数据：此时的 searchableSites 不是全量 */
  truncated: boolean
  /** 某一块请求失败：searchableSites 可能是空或半截，绝不能说成「共收录 N 个」 */
  failed: boolean
}

/** 目录卡决策信号（与详情页五件套同口径；null=该项无真实数据，不渲染） */
export interface DirectorySiteSignal {
  rank: { rank: number; total: number } | null
  pricingLabel: string | null
  healthLabel: string | null
  healthTone: 'ok' | 'warn' | 'error' | null
}

function signalDotClass(tone: DirectorySiteSignal['healthTone']): string {
  if (tone === 'error') return 'bg-destructive'
  if (tone === 'warn') return 'bg-pinned'
  return 'bg-success'
}

function SiteSignalMeta({ signal }: { signal: DirectorySiteSignal }) {
  const parts: React.ReactNode[] = []
  if (signal.healthLabel) {
    parts.push(
      <span key="h" className="inline-flex items-center gap-1">
        <span className={`w-1.5 h-1.5 rounded-full ${signalDotClass(signal.healthTone)}`} aria-hidden />
        {signal.healthLabel}
      </span>,
    )
  }
  if (signal.pricingLabel) {
    parts.push(
      <span
        key="p"
        className="inline-flex items-center rounded-md bg-secondary/80 border border-border/60 px-1.5 py-px text-[10px] font-medium text-secondary-foreground"
      >
        {signal.pricingLabel}
      </span>,
    )
  }
  if (signal.rank) {
    parts.push(<span key="r">本分类第 {signal.rank.rank} 名</span>)
  }
  if (parts.length === 0) return null
  return <>{parts}</>
}

export function SitesDirectoryFilterableGrid({
  initialSites,
  searchableSites,
  signalsById,
  totalSites,
  truncated,
  failed,
}: SitesDirectoryFilterableGridProps) {
  const [filterQuery, setFilterQuery] = useState('')

  const isFiltering = filterQuery.trim() !== ''
  /** 取数不完整时筛的只是「已取回的部分」，文案里必须如实说，不许谎称全量 */
  const fetchedOnly = truncated || failed

  const matches = useMemo(
    () => (isFiltering ? filterSitesByQuery(searchableSites, filterQuery) : null),
    [searchableSites, filterQuery, isFiltering],
  )
  const capped = (matches?.length ?? 0) > SEARCH_RESULT_LIMIT
  // isFiltering 时 matches 一定非空（useMemo 里已算出），但 TS 从 isFiltering
  // 这个布尔值推不出 matches 非空：用 ?? [] 兜底，让 visibleSites 恒为数组。
  const visibleSites = isFiltering
    ? (matches ?? []).slice(0, SEARCH_RESULT_LIMIT)
    : initialSites

  // 目录页即时筛选的查询也要进搜索历史（计数取当前匹配数，不计 60 条平铺截断）
  useLocalSearchRecorder(filterQuery, (matches ?? []).length)

  const scopeWord = fetchedOnly ? '已取回' : '全站'

  return (
    <div className="space-y-4">
      {/* 0-RTT 客户端快速检索过滤条（FilterBar 原语） */}
      <FilterBar
        value={filterQuery}
        onChange={setFilterQuery}
        placeholder="在全部站点中筛选（标题 / 链接 / 描述）..."
        aria-label="在全部站点中筛选"
        meta={
          <span className="font-mono">
            显示 {visibleSites.length} / {scopeWord} {totalSites} 个站点
          </span>
        }
        actions={
          filterQuery ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setFilterQuery('')}
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              重置
            </Button>
          ) : null
        }
      />

      {/* 筛选时结果平铺、不分页：顶部如实报找到几条（超 60 只展前 60 条）。
          顶部这行与工具条计数是同一事实的两种说法——工具条说「正在看几条」，
          这里说「在多大范围里找到几条」，不许把「只筛了已取回的部分」说成全量。 */}
      {isFiltering && matches ? (
        <p role="status" className="text-xs text-muted-foreground">
          {fetchedOnly
            ? `只在已取回站点里筛选，找到 ${matches.length} 个`
            : `在全部 ${totalSites} 个站点中找到 ${matches.length} 个`}
          {capped ? '，显示前 60 个。输入更多关键字缩小范围' : ''}
        </p>
      ) : null}

      {/* 站点网格或无匹配状态：断言「没匹配上」必须同时满足两点——用户真的输了
          关键词、被筛的集合真的有站点。否则无词空页会渲染出「未匹配到「」」空引号，
          且 0 站有词时「收录的 0 个站点中暂未包含该关键词」会把「本来就没站点」
          说成「关键词没匹配上」；两种情况都由父级「暂无可展示的站点。」（或失败横幅）
          单独兜底，不在这里叠加第二个空态。注意被筛的集合现在是已取回的全部
          （searchableSites），不再是当前页（initialSites）。 */}
      {visibleSites.length === 0 && isFiltering && searchableSites.length > 0 ? (
        <div className="py-12 px-4 rounded-xl border border-dashed border-border/80 bg-muted/20">
          <EmptyState
            icon={Search}
            iconTone="muted"
            title={
              fetchedOnly
                ? `在已取回的 ${searchableSites.length} 个站点中未匹配到「${filterQuery}」`
                : `在全部 ${totalSites} 个站点中未匹配到「${filterQuery}」`
            }
            description={
              fetchedOnly
                ? `已取回的 ${searchableSites.length} 个站点中暂未包含该关键词；本次目录数据没有取全，该站可能在未取到的部分里。您可以直接前往全站搜索引擎进行多路召回（拼音 / 语义 / 全文）。`
                : `本站收录的 ${totalSites} 个站点中暂未包含该关键词。您可以直接前往全站搜索引擎进行多路召回（拼音 / 语义 / 全文）。`
            }
            action={
              <Button asChild size="sm" className="text-xs gap-1.5 bg-primary text-primary-foreground">
                <Link href={`/search?q=${encodeURIComponent(filterQuery.trim())}`}>
                  <span>
                    {fetchedOnly
                      ? '在全站搜索引擎中深度搜索'
                      : `在全站 ${totalSites} 个站点中深度搜索`}
                  </span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </Button>
            }
          />
        </div>
      ) : (
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {visibleSites.map((site) => (
            <li key={site.id}>
              <SiteCard
                variant="row"
                href={`/site/${encodeURIComponent(site.id)}`}
                title={site.title}
                description={site.description}
                meta={
                  signalsById?.[site.id] ? <SiteSignalMeta signal={signalsById[site.id]} /> : undefined
                }
                icon={
                  <SiteFavicon
                    title={site.title}
                    url={site.url}
                    icon={site.iconKey ?? undefined}
                    className="w-full h-full object-contain"
                  />
                }
                actions={
                  <a
                    href={safeHref(site.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`新窗口直达 ${site.title} 官网`}
                    aria-label={`新窗口直达 ${site.title} 官网`}
                    className="p-1.5 rounded-lg text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors shrink-0 cursor-pointer"
                  >
                    <ExternalLink className="w-4 h-4" />
                  </a>
                }
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
