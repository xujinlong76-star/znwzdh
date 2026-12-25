'use client'

import { useEffect, useState, useMemo } from 'react'
import Link from 'next/link'
import { SiteFavicon } from '@/components/site-favicon'
import { Search, ExternalLink, ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FilterBar } from '@/components/filter-bar'
import { SiteCard } from '@/components/site-card'
import { CompareToggleButton, CompareTray } from '@/components/compare-tray'
import { EmptyState } from '@/components/ui/empty-state'
import {
  parseSitesIndexPayload,
  type SearchableSite,
  type SitesIndexPayload,
} from '@/lib/sites-searchable'
/** 搜索载荷七字段投影的定义在 lib/sites-searchable（页面/索引接口/网格同源）。 */
export type { SearchableSite }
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
  /** 当前页 60 条（七字段投影）：无查询时照常渲染分页，HTML 只下发这一份 */
  initialSites: SearchableSite[]
  /**
   * 当前页站点的决策信号种子（服务端算好下发，首帧即有信号行）。
   * 筛选模式下当前显示的站点由客户端批量取信号补齐（见 useSiteSignals）。
   */
  signalsById?: Record<string, SiteCardSignal>
  totalPages: number
  totalSites: number
  /** 目录页取数触分块上限：页眉总数不是全量，筛选文案须说「已取回」 */
  truncated: boolean
  /** 目录页取数失败：总数可能是半截口径，绝不能说成「共收录 N 个」 */
  failed: boolean
}

/**
 * 全量索引的懒加载状态（2026-12-26 /sites 瘦身方案 2）。
 *
 * 此前全量约 6,821 条作为 prop 序列化进每一页 HTML（2.35MB，RSC 占
 * 88.9%）；现在首次输入筛选词时才 fetch /api/sites-index 一次，
 * 模块级缓存跨组件实例/翻页复用（同一会话只拉一次，响应本身还带
 * public 缓存 + ETag）。加载中/失败绝不闪「未匹配到」假空态：
 * 空态只在 status==='ready' 且真的筛完 0 命中时才可断言。
 */
type SitesIndexState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; payload: SitesIndexPayload }
  | { status: 'error' }

const EMPTY_SITES: SearchableSite[] = []
let cachedIndexPayload: SitesIndexPayload | null = null
let cachedIndexPromise: Promise<SitesIndexPayload> | null = null

function loadSitesIndex(): Promise<SitesIndexPayload> {
  if (cachedIndexPayload) return Promise.resolve(cachedIndexPayload)
  if (!cachedIndexPromise) {
    cachedIndexPromise = fetch('/api/sites-index', {
      headers: { accept: 'application/json' },
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`sites-index ${res.status}`)
        const payload = parseSitesIndexPayload(await res.json())
        // 畸形/失败 payload 不当全量：走失败态重试，不筛出假阴性。
        if (!payload || payload.failed) throw new Error('sites-index payload invalid')
        cachedIndexPayload = payload
        return payload
      })
      .catch((err: unknown) => {
        // 失败不缓存：重试按钮下一次真的重新请求。
        cachedIndexPromise = null
        throw err
      })
  }
  return cachedIndexPromise
}

/**
 * 站点目录可筛选网格：支持搜索过滤的站点目录。
 * 无查询渲染当前页 60 条；有查询时懒加载全量索引后本地筛选
 * （filterSitesByQuery + 拼音键语义与全量下发时代逐字一致）。
 * @param initialSites 当前页站点
 * @param totalSites 站点总数
 * @param truncated 是否截断
 * @param failed 是否加载失败
 * @returns 站点目录网格
 */
export function SitesDirectoryFilterableGrid({
  initialSites,
  signalsById,
  totalSites: pageTotalSites,
  truncated,
  failed,
}: SitesDirectoryFilterableGridProps) {
  const [filterQuery, setFilterQuery] = useState('')
  const [indexState, setIndexState] = useState<SitesIndexState>(() =>
    cachedIndexPayload ? { status: 'ready', payload: cachedIndexPayload } : { status: 'idle' },
  )
  const [pinyinState, setPinyinState] = useState<{
    source: SearchableSite[]
    keys: Map<string, PinyinKeys>
  } | null>(null)

  const isFiltering = filterQuery.trim() !== ''

  // 首次输入才拉全量索引；不触筛选框零请求（HTML 也不再背全量）。
  // 不做 cancelled 清理：清空查询再输入时原请求回来仍应落 ready，
  // 否则 status 卡在 loading 永不恢复；模块级缓存保证只拉一次。
  useEffect(() => {
    if (!isFiltering || indexState.status !== 'idle') return
    setIndexState({ status: 'loading' })
    loadSitesIndex().then(
      (payload) => setIndexState({ status: 'ready', payload }),
      () => setIndexState({ status: 'error' }),
    )
  }, [isFiltering, indexState.status])

  const searchableSites =
    indexState.status === 'ready' ? indexState.payload.sites : EMPTY_SITES
  /** 索引到达后总数以索引口径为准（与被筛集合同源）；未到达用页眉口径 */
  const totalSites =
    indexState.status === 'ready' ? indexState.payload.totalSites : pageTotalSites
  /** 取数不完整时筛的只是「已取回的部分」，文案里必须如实说，不许谎称全量 */
  const fetchedOnly =
    truncated ||
    failed ||
    (indexState.status === 'ready' &&
      (indexState.payload.truncated || indexState.payload.failed))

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

  // 索引未到达时 matches=null：计数行与空态都不出现（不闪「找到 0 个」
  // 假阴性），只显示加载/失败状态；到达后按当前 query 立即过滤，
  // 加载期间输入不丢。
  const matches = useMemo(
    () =>
      isFiltering && indexState.status === 'ready'
        ? filterSitesByQuery(searchableSites, filterQuery, activePinyinKeys)
        : null,
    [activePinyinKeys, searchableSites, filterQuery, isFiltering, indexState.status],
  )
  const capped = (matches?.length ?? 0) > SEARCH_RESULT_LIMIT
  const visibleSites = isFiltering
    ? (matches ?? []).slice(0, SEARCH_RESULT_LIMIT)
    : initialSites

  // 卡片信号回填：按当前真正显示的站点批量取信号（种子先渲染，
  // 批量结果回来后补齐巡检趋势与筛选结果的信号）
  const visibleIds = useMemo(() => visibleSites.map((s) => s.id), [visibleSites])
  const signals = useSiteSignals(visibleIds, { seed: signalsById })

  // 目录页即时筛选的查询也要进搜索历史（计数取当前匹配数，不计 60 条
  // 平铺截断）。索引未到达时不记：那时计数是假 0，记进历史是假数据；
  // 到达后 query 不变、计数变真，防抖计时重置后记真实命中数。
  useLocalSearchRecorder(
    indexState.status === 'ready' ? filterQuery : '',
    (matches ?? []).length,
  )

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
            {isFiltering && indexState.status !== 'ready'
              ? `在${scopeWord} ${totalSites} 个站点中筛选…`
              : `显示 ${visibleSites.length} / ${scopeWord} ${totalSites} 个站点`}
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

      {/* 索引懒加载两态：加载中如实说正在加载（输入不丢、到达后按当前
          query 立即过滤）；失败给重试 + 深度搜索出口。两态都绝不渲染
          「没找到」类断言——那时还没筛过，说没找到是假阴性。 */}
      {isFiltering && indexState.status !== 'ready' && indexState.status !== 'error' ? (
        <p role="status" className="py-12 text-center text-sm text-muted-foreground">
          正在加载全站索引…
        </p>
      ) : isFiltering && indexState.status === 'error' ? (
        <div
          role="alert"
          className="py-12 px-4 rounded-xl border border-dashed border-border/80 bg-muted/20 text-center space-y-3"
        >
          <p className="text-sm text-muted-foreground">
            全站索引加载失败，暂时没法在全部站点里筛选——这不代表没有匹配的站点。
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              size="sm"
              className="text-xs"
              onClick={() => setIndexState({ status: 'idle' })}
            >
              重试
            </Button>
            <Button asChild variant="outline" size="sm" className="text-xs gap-1.5">
              <Link href={`/search?q=${encodeURIComponent(filterQuery.trim())}`}>
                <span>在全站搜索引擎中深度搜索</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </Button>
          </div>
        </div>
      ) : /* 站点网格或无匹配状态：断言「没匹配上」必须同时满足——用户真的输了
          关键词、索引已到达且被筛集合真的有站点。否则无词空页会渲染出
          空引号空态，索引未到时更会把「还没筛」说成「没匹配上」；
          0 站有词时由父级「暂无可展示的站点。」（或失败横幅）单独兜底，
          不在这里叠加第二个空态。被筛集合是懒加载到的全部
          （searchableSites），不再是当前页（initialSites）。 */
      visibleSites.length === 0 &&
        isFiltering &&
        indexState.status === 'ready' &&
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
