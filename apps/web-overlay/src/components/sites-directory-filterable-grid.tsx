'use client'

import { useCallback, useEffect, useRef, useState, useMemo } from 'react'
import Link from 'next/link'
import { SiteFavicon } from '@/components/site-favicon'
import { Search, ExternalLink, ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FilterBar } from '@/components/filter-bar'
import { SiteCard } from '@/components/site-card'
import { CompareToggleButton, CompareTray } from '@/components/compare-tray'
import { EmptyState } from '@/components/ui/empty-state'
import type { HubSite } from '@/lib/navhub-api/types';
/** 搜索载荷只需七字段（filterSitesByQuery 的四个匹配字段 + 卡片渲染的 id/slug/iconKey）。 */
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
  /** 当前页 60 条（七字段投影）：无查询时照常渲染分页；全量目录筛选时懒拉，不随首屏下发 */
  initialSites: SearchableSite[]
  /**
   * 当前页站点的决策信号种子（服务端算好下发，首帧即有信号行）。
   * 筛选模式下当前显示的站点由客户端批量取信号补齐（见 useSiteSignals）。
   */
  signalsById?: Record<string, SiteCardSignal>
  totalPages: number
  totalSites: number
  /** 服务端取到分块上限、后面还有没取到的数据：目录不是全量 */
  truncated: boolean
  /** 服务端某一块请求失败：目录可能是空或半截，绝不能说成「共收录 N 个」 */
  failed: boolean
}

/**
 * 站点目录可筛选网格：支持搜索过滤的站点目录。
 * @param initialSites 初始站点
 * @param totalSites 站点总数
 * @param truncated 是否截断
 * @param failed 是否加载失败
 * @returns 站点目录网格
 */
export function SitesDirectoryFilterableGrid({
  initialSites,
  signalsById,
  totalSites,
  truncated,
  failed,
}: SitesDirectoryFilterableGridProps) {
  const [filterQuery, setFilterQuery] = useState('')
  const [pinyinState, setPinyinState] = useState<{
    source: SearchableSite[]
    keys: Map<string, PinyinKeys>
  } | null>(null)

  const isFiltering = filterQuery.trim() !== ''

  // 全量目录懒加载：首屏只下发当前页 60 条（载荷与总站数解耦，5369/5386）；
  // 筛选框 focus 预取或首字输入时才拉中枢 view=directory 七字段投影
  // （1000/块、上限 1 万，与服务端 fetchPagedCatalog 同口径）。单飞去重；
  // 失败清掉单飞句柄允许重试；截断如实标记，绝不谎称全量。
  const [directoryState, setDirectoryState] = useState<{
    status: 'idle' | 'loading' | 'ready' | 'error'
    sites: SearchableSite[]
    truncated: boolean
  }>({ status: 'idle', sites: [], truncated: false })
  const loadRef = useRef<Promise<void> | null>(null)
  const ensureDirectory = useCallback(() => {
    if (loadRef.current) return
    setDirectoryState((s) => ({ ...s, status: 'loading' }))
    loadRef.current = (async () => {
      const all: SearchableSite[] = []
      let directoryTruncated = false
      for (let offset = 0; offset < 10000; offset += 1000) {
        const res = await fetch(
          `/api/sites?status=active&view=directory&limit=1000&offset=${offset}`,
          { headers: { accept: 'application/json' } },
        )
        if (!res.ok) throw new Error(`directory ${res.status}`)
        const chunk = (await res.json()) as SearchableSite[]
        if (!Array.isArray(chunk)) throw new Error('directory shape')
        all.push(...chunk)
        if (chunk.length < 1000) break
        // 恰好取满 1 万时保守标截断（后面可能还有，与服务端同口径）
        if (offset === 9000) directoryTruncated = true
      }
      setDirectoryState({ status: 'ready', sites: all, truncated: directoryTruncated })
    })().catch(() => {
      loadRef.current = null
      setDirectoryState((s) => ({ ...s, status: 'error' }))
    })
  }, [])
  useEffect(() => {
    if (isFiltering) ensureDirectory()
  }, [isFiltering, ensureDirectory])

  const searchableSites = directoryState.sites
  const directoryReady = directoryState.status === 'ready'
  const directoryFailed = directoryState.status === 'error'
  /** 取数不完整时筛的只是「已取回的部分」，文案里必须如实说，不许谎称全量 */
  const fetchedOnly = truncated || failed || directoryState.truncated

  // A-13：拉丁查询首次出现时才懒加载 pinyin-pro 并为当前目录建标题键；
  // 中文查询不触发加载。键与懒拉目录引用绑定，目录换批后旧键不复用。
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

  // 目录未就绪时 matches 为 null：绝不拿本页临时结果冒充全站计数/未匹配结论。
  const matches = useMemo(
    () =>
      isFiltering && directoryReady
        ? filterSitesByQuery(searchableSites, filterQuery, activePinyinKeys)
        : null,
    [activePinyinKeys, directoryReady, searchableSites, filterQuery, isFiltering],
  )
  const capped = (matches?.length ?? 0) > SEARCH_RESULT_LIMIT
  // 未就绪/失败时先在本页 60 条里临时筛选（状态行如实说明），目录就绪后
  // 自动切到全量结果；visibleSites 恒为数组。
  const visibleSites = isFiltering
    ? (matches ?? filterSitesByQuery(initialSites, filterQuery)).slice(
        0,
        SEARCH_RESULT_LIMIT,
      )
    : initialSites

  // 卡片信号回填：按当前真正显示的站点批量取信号（种子先渲染，
  // 批量结果回来后补齐巡检趋势与筛选结果的信号）
  const visibleIds = useMemo(() => visibleSites.map((s) => s.id), [visibleSites])
  const signals = useSiteSignals(visibleIds, { seed: signalsById })

  // 目录页即时筛选的查询也要进搜索历史（计数取当前匹配数，不计 60 条平铺截断）；
  // 目录未就绪时不记（传空查询），免得把临时 0 记成这次搜索的结果数。
  useLocalSearchRecorder(
    isFiltering && !directoryReady ? '' : filterQuery,
    (matches ?? []).length,
  )

  const scopeWord =
    isFiltering && !directoryReady ? '本页' : fetchedOnly ? '已取回' : '全站'
  const scopeTotal =
    isFiltering && !directoryReady ? initialSites.length : totalSites

  return (
    <div className="space-y-4" onFocusCapture={ensureDirectory}>
      {/* 0-RTT 客户端快速检索过滤条（FilterBar 原语） */}
      <FilterBar
        value={filterQuery}
        onChange={setFilterQuery}
        placeholder="在全部站点中筛选…"
        aria-label="在全部站点中筛选"
        meta={
          <span className="font-mono">
            显示 {visibleSites.length} / {scopeWord} {scopeTotal} 个站点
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
      {isFiltering && !directoryReady && !directoryFailed ? (
        <p role="status" className="text-xs text-muted-foreground">
          正在加载全部站点目录，先在本页筛选…
        </p>
      ) : null}
      {isFiltering && directoryFailed ? (
        <p role="status" className="text-xs text-muted-foreground">
          目录加载失败，当前只在本页筛选。
          <Button
            variant="ghost"
            size="sm"
            onClick={ensureDirectory}
            className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            重试
          </Button>
        </p>
      ) : null}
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
          单独兜底，不在这里叠加第二个空态。注意被筛的集合是懒拉回来的全部
          目录，且目录未就绪/加载失败时绝不渲染「未匹配到」（那会把没取到
          说成没匹配上），只由上方状态行如实说明。 */}
      {visibleSites.length === 0 &&
      isFiltering &&
      directoryReady &&
      searchableSites.length > 0 ? (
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
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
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
