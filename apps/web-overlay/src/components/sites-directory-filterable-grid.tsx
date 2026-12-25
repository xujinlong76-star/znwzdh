'use client'

import { useEffect, useState, useMemo } from 'react'
import Link from 'next/link'
import { SiteFavicon } from '@/components/site-favicon'
import { Search, ExternalLink, ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FilterBar } from '@/components/filter-bar'
import { SiteCard } from '@/components/site-card'
import dynamic from 'next/dynamic'
import { CompareToggleButton, CompareTray } from '@/components/compare-tray'
// 空态仅在筛选无结果时出现，懒加载以守住 /sites 与 /sites/p/[n] 首屏预算。
const EmptyState = dynamic(
  () => import('@/components/ui/empty-state').then((m) => m.EmptyState),
  { ssr: false, loading: () => null },
)
import type { HubSite } from '@/lib/navhub-api/types';
/** 搜索载荷只需六字段（filterSitesByQuery 的四个匹配字段 + 卡片渲染的 id/iconKey）。 */
export type SearchableSite = Pick<HubSite, 'id' | 'slug' | 'title' | 'url' | 'description' | 'tags' | 'iconKey'>
import { useLocalSearchRecorder } from '@/lib/local-search-record'
import { safeHref } from '@/lib/safe-url'
import { SiteSignalMeta } from '@/components/site-signal-meta'
import { SiteOutboundLink } from '@/components/site-outbound-link'
import { useSiteSignals, type SiteCardSignal } from '@/lib/site-signals'
import {
  buildPinyinKeys,
  ensurePinyinLoaded,
  isLatinQuery,
  matchPinyin,
  type PinyinKeys,
} from '@/lib/palette-pinyin'
import { siteDetailPath } from '@/lib/seo/site-url'

/** 筛选结果最多平铺展示多少条（其余只报总数，不分页） */
export const SEARCH_RESULT_LIMIT = 60

/**
 * 纯函数：按标题 / 链接 / 描述 / tags 匹配（与旧版内联逻辑同一语义，
 * 抽出来是为了 node 测试环境能直接单测——仓库无 jsdom，组件无法挂载交互）。
 * A-13：可选拼音键（标题全拼/首字母）参与匹配——kaoyan/kyb 能筛出考研帮；
 * 无键时行为与旧版逐字一致。
 */
export function filterSitesByQuery(
  sites: SearchableSite[],
  query: string,
  pinyinKeys?: Map<string, PinyinKeys>,
): SearchableSite[] {
  const q = query.trim().toLowerCase()
  if (!q) return sites

  return sites.filter((site) => {
    const titleHit = site.title?.toLowerCase().includes(q)
    const urlHit = site.url?.toLowerCase().includes(q)
    const descHit = site.description?.toLowerCase().includes(q)
    const tagsHit = site.tags?.some((t) => t.toLowerCase().includes(q))
    if (titleHit || urlHit || descHit || tagsHit) return true
    const keys = pinyinKeys?.get(site.id)
    if (!keys) return false
    return matchPinyin(q, keys) > 0
  })
}

interface SitesDirectoryFilterableGridProps {
  /** 当前页 60 条（六字段投影，与 searchableSites 同形）：无查询时照常渲染分页 */
  initialSites: SearchableSite[]
  /** 已取回的全部站点（父级 loadSitesPage 的 all）：有查询时只筛它，不只筛当前页 */
  searchableSites: SearchableSite[]
  /**
   * 当前页站点的决策信号种子（服务端算好下发，首帧即有信号行）。
   * 筛选模式下当前显示的站点由客户端批量取信号补齐（见 useSiteSignals）。
   */
  signalsById?: Record<string, SiteCardSignal>
  totalPages: number
  totalSites: number
  /** 取到分块上限、后面还有没取到的数据：此时的 searchableSites 不是全量 */
  truncated: boolean
  /** 某一块请求失败：searchableSites 可能是空或半截，绝不能说成「共收录 N 个」 */
  failed: boolean
}

/**
 * 站点目录可筛选网格：支持搜索过滤的站点目录。
 * @param initialSites 初始站点
 * @param searchableSites 可搜索站点
 * @param totalSites 站点总数
 * @param truncated 是否截断
 * @param failed 是否加载失败
 * @returns 站点目录网格
 */
export function SitesDirectoryFilterableGrid({
  initialSites,
  searchableSites,
  signalsById,
  totalSites,
  truncated,
  failed,
}: SitesDirectoryFilterableGridProps) {
  const [filterQuery, setFilterQuery] = useState('')
  // 支持 /sites?q=关键词 直达预填（客户端读取，兼容 Cache Components 不破坏静态路由签名）
  useEffect(() => {
    if (typeof window === 'undefined') return
    const initialQ = new URLSearchParams(window.location.search).get('q')?.trim() ?? ''
    if (initialQ) setFilterQuery(initialQ)
  }, [])
  const [pinyinState, setPinyinState] = useState<{
    source: SearchableSite[]
    keys: Map<string, PinyinKeys>
  } | null>(null)

  const isFiltering = filterQuery.trim() !== ''
  /** 取数不完整时筛的只是「已取回的部分」，文案里必须如实说，不许谎称全量 */
  const fetchedOnly = truncated || failed

  // 筛选时结果平铺、不分页：隐藏服务端渲染的分页导航（与分类页 #category-pagination 一致），
  // 避免筛选态仍显示未筛选的「1 2 3 4 5 下一页 末页」误导用户；重置/卸载时恢复。
  useEffect(() => {
    const paginationEl = document.getElementById('sites-pagination')
    if (paginationEl) {
      paginationEl.style.display = isFiltering ? 'none' : ''
    }
    return () => {
      const el = document.getElementById('sites-pagination')
      if (el) el.style.display = ''
    }
  }, [isFiltering])

  // A-13：拉丁查询首次出现时才懒加载 pinyin-pro 并为当前目录建标题键；
  // 中文查询不触发加载。键与 searchableSites 引用绑定，目录换批后旧键不复用。
  useEffect(() => {
    if (!isLatinQuery(filterQuery) || searchableSites.length === 0) return
    if (pinyinState?.source === searchableSites) return
    let cancelled = false
    void ensurePinyinLoaded().then((loaded) => {
      if (!loaded || cancelled) return
      const keys = new Map<string, PinyinKeys>()
      for (const site of searchableSites) {
        if (site.title) keys.set(site.id, buildPinyinKeys(site.title))
      }
      if (!cancelled) setPinyinState({ source: searchableSites, keys })
    })
    return () => {
      cancelled = true
    }
  }, [filterQuery, pinyinState?.source, searchableSites])

  const activePinyinKeys =
    pinyinState?.source === searchableSites ? pinyinState.keys : undefined

  const matches = useMemo(
    () =>
      isFiltering
        ? filterSitesByQuery(searchableSites, filterQuery, activePinyinKeys)
        : null,
    [activePinyinKeys, searchableSites, filterQuery, isFiltering],
  )
  const capped = (matches?.length ?? 0) > SEARCH_RESULT_LIMIT
  // isFiltering 时 matches 一定非空（useMemo 里已算出），但 TS 从 isFiltering
  // 这个布尔值推不出 matches 非空：用 ?? [] 兜底，让 visibleSites 恒为数组。
  const visibleSites = isFiltering
    ? (matches ?? []).slice(0, SEARCH_RESULT_LIMIT)
    : initialSites

  // 卡片信号回填：按当前真正显示的站点批量取信号（种子先渲染，
  // 批量结果回来后补齐巡检趋势与筛选结果的信号）
  const visibleIds = useMemo(() => visibleSites.map((s) => s.id), [visibleSites])
  const signals = useSiteSignals(visibleIds, { seed: signalsById })

  // 目录页即时筛选的查询也要进搜索历史（计数取当前匹配数，不计 60 条平铺截断）
  useLocalSearchRecorder(filterQuery, (matches ?? []).length)

  const scopeWord = fetchedOnly ? '已取回' : '全站'

  return (
    <div className="space-y-4">
      {/* 0-RTT 客户端快速检索过滤条（FilterBar 原语） */}
      <FilterBar
        value={filterQuery}
        onChange={setFilterQuery}
        placeholder="在全部站点中筛选…"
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
              className="min-h-11 sm:min-h-7 h-auto sm:h-7 rounded-none px-3 sm:px-2 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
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
              <div className="flex flex-wrap items-center justify-center gap-2">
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
                {/* 空态枢纽出口（#844）：目录内筛选无匹配时除全站搜索外，
                    再给场景/平替/合集三个 P0 承接枢纽，避免空态成死路。 */}
                <Button asChild variant="outline" size="sm" className="text-xs">
                  <Link href="/scenes">按场景找工具</Link>
                </Button>
                <Button asChild variant="outline" size="sm" className="text-xs">
                  <Link href="/similar">找相似站与平替</Link>
                </Button>
                <Button asChild variant="outline" size="sm" className="text-xs">
                  <Link href="/collections">浏览专题合集</Link>
                </Button>
              </div>
            }
          />
        </div>
      ) : (
        <ul data-sites-decision-grid className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {visibleSites.map((site) => (
            <li key={site.id}>
              <SiteCard
                variant="row"
                href={siteDetailPath(site)}
                title={site.title}
                description={site.description}
                meta={
                  signals.get(site.id) ? <SiteSignalMeta signal={signals.get(site.id)!} /> : undefined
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
                  <>
                    <CompareToggleButton site={{ id: site.id, title: site.title, url: site.url }} />
                    <SiteOutboundLink
                      siteId={site.id}
                      href={safeHref(site.url)}
                      title={site.title}
                      icon={site.iconKey ?? undefined}
                      linkTitle={`新窗口直达 ${site.title} 官网`}
                      ariaLabel={`新窗口直达 ${site.title} 官网`}
                      className="grid min-h-11 min-w-11 place-items-center rounded-lg text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors shrink-0 cursor-pointer"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </SiteOutboundLink>
                  </>
                }
              />
            </li>
          ))}
        </ul>
      )}
      {/* U-7 对比托盘：目录勾选后底部出现，去对比不要求登录 */}
      <CompareTray />
    </div>
  )
}
