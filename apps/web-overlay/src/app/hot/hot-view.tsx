'use client'

/**
 * 榜单页客户端岛：热度榜 / 新品榜。
 * 热度分来自中枢 recompute_rank 任务（Phase 3 落地；
 * 未重算时按 visit_count 兜底，不会空白）。
 *
 * 首屏数据由服务端 page 下发（站点卡片的 `/site/{id}` 内链必须进 SSR
 * HTML）；本岛只负责降级提示与重试。首帧已有数据时跳过挂载期请求，
 * 避免把 SSR 内容闪成骨架屏。
 */

import { useEffect, useState, useMemo } from 'react'
import { safeHref } from '@/lib/safe-url'
import Link from 'next/link'
import { FavoriteButton } from '@/components/favorite-button'
import { fetchNewSites, fetchTrending, type HubSite } from '@/lib/navhub-api'
import { useLocalSearchRecorder } from '@/lib/local-search-record'
import { describeDegrade, type DegradeNotice } from '@/lib/degrade'
import { HubDegradedNotice } from '@/components/hub-degraded-notice'
import { SearchPaletteLazy as SearchPalette } from '@/components/search-palette-lazy'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { Flame, Sparkles, ArrowLeft, Trophy, ExternalLink, Search, X, Video, ArrowRight } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/registry/new-york/ui/button'
import { DensityToggle } from '@/components/density-toggle'
import { SiteFavicon } from '@/components/site-favicon'
import { EmptyState } from '@/components/ui/empty-state'
import { useSiteViewModel } from '@/components/site-view-context'
import { externalLinkRelAttr } from '@/lib/site-settings'
import { hasAccumulatedHeat } from '@/lib/hot-ranking'

export default function HotView({
  initialTrending = [],
  initialFresh = [],
  degraded = false,
}: {
  initialTrending?: HubSite[]
  initialFresh?: HubSite[]
  degraded?: boolean
}) {
  const externalRel = externalLinkRelAttr(useSiteViewModel()?.externalLinkRel)
  const [trending, setTrending] = useState<HubSite[]>(initialTrending)
  const [fresh, setFresh] = useState<HubSite[]>(initialFresh)
  /**
   * 访问量没积累出来时不画排名：榜首才 4 次、25 条为 0 的“热度榜”是假排名。
   * 此时 trending 只按默认顺序展示为「精选站点」，不画名次徽标、不画热度数；
   * 真实流量一到（见 lib/hot-ranking 门槛）自动恢复排名形态。
   * 新品榜本就是按收录时间排，任何时候都不画名次与热度。
   */
  const hasRealHeat = hasAccumulatedHeat(trending)
  const [loading, setLoading] = useState(false)
  /**
   * 中枢不可用时，「暂无热度数据」和「中枢挂了」看起来一模一样。
   * 榜单页的全部内容就是数据，静默降级等于告诉用户「本站没数据」，
   * 所以这里记下降级原因并给重试入口。
   */
  const [notice, setNotice] = useState<DegradeNotice | null>(
    degraded ? { message: '榜单数据暂时不可用：服务未启动或网络不可达。', retryable: true } : null,
  )
  const [reloadToken, setReloadToken] = useState(0)
  /**
   * 榜单页签写进 URL（?tab=new）：点开站点再返回、刷新、分享链接都能停在同一榜。
   * 原来 defaultValue 只存在 Radix 内部，返回即回到「访问量榜」。
   */
  const [tab, setTab] = useState<'trending' | 'new'>('trending')
  const [filterQuery, setFilterQuery] = useState('')

  const filteredTrending = useMemo(() => {
    if (!filterQuery.trim()) return trending
    const q = filterQuery.trim().toLowerCase()
    return trending.filter((s) => {
      const titleMatch = s.title.toLowerCase().includes(q)
      const descMatch = (s.description ?? '').toLowerCase().includes(q)
      const urlMatch = (s.url ?? '').toLowerCase().includes(q)
      const tagMatch = (s.tags ?? []).some((t) => t.toLowerCase().includes(q))
      return titleMatch || descMatch || urlMatch || tagMatch
    })
  }, [trending, filterQuery])

  const filteredFresh = useMemo(() => {
    if (!filterQuery.trim()) return fresh
    const q = filterQuery.trim().toLowerCase()
    return fresh.filter((s) => {
      const titleMatch = s.title.toLowerCase().includes(q)
      const descMatch = (s.description ?? '').toLowerCase().includes(q)
      const urlMatch = (s.url ?? '').toLowerCase().includes(q)
      const tagMatch = (s.tags ?? []).some((t) => t.toLowerCase().includes(q))
      return titleMatch || descMatch || urlMatch || tagMatch
    })
  }, [fresh, filterQuery])
  // A8 走查：本机榜单筛选的查询也要进搜索历史（计数取当前 tab 的匹配数）
  useLocalSearchRecorder(filterQuery, tab === 'trending' ? filteredTrending.length : filteredFresh.length)
  useEffect(() => {
    const syncFromUrl = () => {
      const t = new URLSearchParams(window.location.search).get('tab')
      setTab(t === 'new' ? 'new' : 'trending')
    }
    syncFromUrl()
    window.addEventListener('popstate', syncFromUrl)
    return () => window.removeEventListener('popstate', syncFromUrl)
  }, [])
  const changeTab = (value: string) => {
    const nextTab = value === 'new' ? 'new' : 'trending'
    setTab(nextTab)
    const params = new URLSearchParams(window.location.search)
    if (nextTab === 'new') params.set('tab', 'new')
    else params.delete('tab')
    const qs = params.toString()
    const next = window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash
    window.history.replaceState(window.history.state, '', next)
  }

  const reload = () => setReloadToken((n) => n + 1)

  useEffect(() => {
    // 首帧用 SSR 数据；只有用户点重试（reloadToken>0）才客户端重取
    if (reloadToken === 0) return
    let cancelled = false
    setLoading(true)
    setNotice(null)
    const onDegraded = (error: unknown) => {
      if (!cancelled) setNotice(describeDegrade(error, '榜单数据'))
    }
    void Promise.all([fetchTrending(30, onDegraded), fetchNewSites(30, onDegraded)]).then(([t, f]) => {
      if (cancelled) return
      setTrending(t)
      setFresh(f)
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [reloadToken])

  const getRankBadge = (index: number) => {
    const rank = index + 1
    if (rank === 1) {
      return (
        <span className="w-6 h-6 rounded-full bg-amber-500/20 text-amber-600 dark:text-amber-400 border border-amber-500/40 flex items-center justify-center text-xs font-bold font-mono shadow-xs">
          🥇
        </span>
      )
    }
    if (rank === 2) {
      return (
        <span className="w-6 h-6 rounded-full bg-slate-400/20 text-slate-600 dark:text-slate-300 border border-slate-400/40 flex items-center justify-center text-xs font-bold font-mono shadow-xs">
          🥈
        </span>
      )
    }
    if (rank === 3) {
      return (
        <span className="w-6 h-6 rounded-full bg-orange-500/20 text-orange-600 dark:text-orange-400 border border-orange-500/40 flex items-center justify-center text-xs font-bold font-mono shadow-xs">
          🥉
        </span>
      )
    }
    return (
      <span className="w-6 h-6 rounded-full bg-muted/60 text-muted-foreground border border-border/40 flex items-center justify-center text-xs font-mono font-medium">
        {rank}
      </span>
    )
  }

  const renderList = (sites: HubSite[], showRank: boolean) => (
    <div
      className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 min-[1536px]:grid-cols-5! transition-all duration-200"
      style={{ gap: 'var(--density-grid-gap, 1rem)' }}
    >
      {sites.map((site, i) => (
        <div
          key={site.id}
          className="relative group @container rounded-xl border border-border/70 hover:border-primary/40 bg-card/85 dark:bg-card/45 backdrop-blur-xs depth-card nav-card-glow transition-all duration-200 transform hover:-translate-y-0.5 p-[var(--density-card-padding,0.875rem)] flex flex-col justify-between shadow-2xs"
        >
          <div className="flex items-start gap-3">
            {showRank && (
              <div className="shrink-0 pt-0.5">
                {getRankBadge(i)}
              </div>
            )}
            <a href={safeHref(site.url)} target="_blank" rel={externalRel} className="block min-w-0 flex-1">
              <div className="flex items-start gap-2.5">
                <div className="shrink-0 w-10 h-10 rounded-lg p-1.5 bg-muted/50 dark:bg-muted/20 border border-border/50 flex items-center justify-center transition-transform duration-200 group-hover:scale-105 shadow-xs">
                  <SiteFavicon
                    title={site.title}
                    url={site.url}
                    icon={site.iconKey ?? undefined}
                    className="w-full h-full object-contain rounded-xs"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold tracking-tight text-foreground group-hover:text-primary transition-colors truncate pr-8">
                    {site.title}
                  </div>
                  {site.description && (
                    <div className="text-xs text-muted-foreground/90 line-clamp-2 leading-relaxed mt-1">
                      {site.description}
                    </div>
                  )}
                  <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground font-mono flex-wrap">
                    {showRank && typeof site.visitCount === 'number' && site.visitCount > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary border border-primary/20 font-medium">
                        {site.visitCount} 次热度
                      </span>
                    )}
                    {site.tags?.slice(0, 2).map((t) => (
                      <span key={t} className="px-2 py-0.5 rounded-full bg-muted border border-border/40">
                        #{t}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </a>
          </div>
          {/* 站内详情内链：与 SSG 的 /site/{id} 一起进首屏 HTML */}
          <div className="mt-2 flex justify-end">
            <Link
              href={`/site/${encodeURIComponent(site.id)}`}
              className="inline-flex min-h-11 items-center text-xs text-primary hover:underline underline-offset-4"
            >
              站内详情
            </Link>
          </div>
          <div className="absolute top-2 right-2 opacity-80 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity flex items-center gap-1">
            <a
              href={safeHref(site.url)}
              target="_blank"
              rel={externalRel}
              className="inline-flex min-h-11 min-w-11 items-center justify-center p-1.5 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
              title="新窗口直达"
              aria-label={`访问 ${site.title}`}
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
            <FavoriteButton
              site={{
                siteId: site.id,
                title: site.title,
                href: site.url,
                icon: site.iconKey ?? undefined,
                description: site.description ?? undefined,
              }}
            />
          </div>
        </div>
      ))}
    </div>
  )

  return (
    <>
      <div className="space-y-5 sm:space-y-6">
        {/* 沉浸式 Hero 展板（对齐插件市场轮的展板语言：market-hero + 光斑 + 水印图标） */}
        <div className="relative overflow-hidden rounded-2xl border border-border/70 glass-surface market-hero subtle-mesh p-4 sm:p-8 shadow-xs">
          <div aria-hidden className="pointer-events-none absolute -right-12 -top-12 w-64 h-64 bg-amber-500/10 rounded-full blur-3xl" />
          <div aria-hidden className="pointer-events-none absolute -left-20 bottom-0 w-48 h-48 bg-sky-400/10 rounded-full blur-3xl" />
          <Trophy
            aria-hidden
            strokeWidth={1}
            className="pointer-events-none absolute right-5 top-5 hidden sm:block w-16 h-16 text-border/70"
          />

          <div className="relative z-10 space-y-3">
            <div className="flex items-center gap-2">
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors px-2.5 py-1 rounded-md bg-background/60 hover:bg-background border border-border/60"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>返回主页</span>
              </Link>
              <span className="text-border">/</span>
              <Badge variant="outline" className="text-amber-500 border-amber-500/30 bg-amber-500/5 text-xs">
                站点榜单
              </Badge>
            </div>

            <div className="max-w-2xl">
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight flex items-center gap-2.5">
                <div className="p-2 rounded-xl bg-amber-500/10 text-amber-500 border border-amber-500/20 shadow-xs">
                  <Trophy className="w-5 h-5 sm:w-6 sm:h-6" />
                </div>
                <span>{hasRealHeat ? '全站技术风向标与热度榜' : '全站技术风向标与精选站点'}</span>
              </h1>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1.5 leading-relaxed">
                {hasRealHeat
                  ? '按站点访问量排序展示已收录资源。'
                  : '访问量统计尚未积累，这里按默认顺序展示已收录站点；数据积累后将按真实访问量排行。'}
              </p>
            </div>

            <div className="mt-5 pt-4 border-t border-border/50 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-amber-500/25 bg-amber-500/5 text-xs text-amber-600 dark:text-amber-400">
                <Flame className="w-3 h-3" />
                {hasRealHeat ? '热度榜' : '精选站点'} {loading ? '—' : trending.length} 条
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-emerald-500/25 bg-emerald-500/5 text-xs text-emerald-600 dark:text-emerald-400">
                <Sparkles className="w-3 h-3" />
                新品 {loading ? '—' : fresh.length} 条
              </span>
              {!hasRealHeat && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-border/60 bg-background/60 text-xs text-muted-foreground">
                  <Trophy className="w-3 h-3 text-border" />
                  访问量统计中，排序暂为默认顺序
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 站内搜索：此前只有首页有搜索入口（⌘K 也只绑在首页），到了榜单页就只能一路点下去 */}
        <SearchPalette placeholder="没找到想要的？直接搜索全部站点（中文 / 拼音 / 语义）" enterGoesToSearchPage />

        {notice && <HubDegradedNotice notice={notice} onRetry={reload} />}

        {/* 热门技术视频推荐横幅 */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl border border-blue-500/25 bg-blue-500/5 text-xs text-foreground">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
              <Video className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-foreground truncate">
                热门技术精选视频教程
              </div>
              <div className="text-[11px] text-muted-foreground truncate">
                探索 6,000+ 部热门前端、后端、AI、云原生等前沿技术实战课程
              </div>
            </div>
          </div>
          <Button asChild size="sm" variant="outline" className="text-xs min-h-11 shrink-0 self-start sm:self-auto border-blue-500/30 text-blue-600 dark:text-blue-400 hover:bg-blue-500/10">
            <Link href="/videos">
              <span>前往技术视频库</span>
              <ArrowRight className="w-3.5 h-3.5 ml-1" />
            </Link>
          </Button>
        </div>

        {/* 榜单内即时筛选器 */}
        {!loading && (trending.length > 0 || fresh.length > 0) && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-muted/30 border border-border/60 rounded-xl p-2.5">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={filterQuery}
                onChange={(e) => setFilterQuery(e.target.value)}
                placeholder="在当前榜单中极速筛选站点（名称、简介、域名、标签）..."
                aria-label="在当前榜单中筛选站点"
                className="w-full min-h-11 text-xs bg-background/80 border border-border/60 focus:border-primary/50 focus:ring-1 focus:ring-primary/20 rounded-lg pl-8 pr-8 py-1.5 outline-none transition-colors"
              />
              {/* 清空筛选 ×：18px 的 × 视觉不变，::after 把点击区无形扩到 46px
                  （筛选框 44px 高，上下各出 1px 可忽略） */}
              {filterQuery && (
                <button
                  type="button"
                  onClick={() => setFilterQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-0.5 rounded cursor-pointer after:absolute after:-inset-3.5 after:content-['']"
                  title="清空筛选"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div className="text-[11px] text-muted-foreground shrink-0 px-1">
              {tab === 'trending' ? (
                <>显示 <span className="font-mono font-semibold text-foreground">{filteredTrending.length}</span> / {trending.length} 个站点</>
              ) : (
                <>显示 <span className="font-mono font-semibold text-foreground">{filteredFresh.length}</span> / {fresh.length} 个站点</>
              )}
            </div>
          </div>
        )}

        {loading ? (
          <div aria-busy="true" aria-live="polite" aria-label="正在加载榜单" className="space-y-4">
            <span className="sr-only">正在计算最新榜单排行…</span>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="h-9 w-56 rounded-xl bg-muted/60 animate-pulse" />
              <div className="h-8 w-8 rounded-lg bg-muted/60 animate-pulse" />
            </div>
            <div
              className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 min-[1536px]:grid-cols-5!"
              style={{ gap: 'var(--density-grid-gap, 1rem)' }}
            >
              {Array.from({ length: 10 }).map((_, i) => (
                <div
                  key={i}
                  className="rounded-xl border border-border/70 bg-card/50 p-[var(--density-card-padding,0.875rem)] space-y-3 animate-pulse"
                >
                  <div className="flex items-start gap-3">
                    <div className="h-6 w-6 rounded-full bg-muted shrink-0" />
                    <div className="h-10 w-10 rounded-lg bg-muted shrink-0" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3.5 w-2/3 rounded bg-muted" />
                      <div className="h-3 w-full rounded bg-muted" />
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <div className="h-5 w-16 rounded-full bg-muted" />
                    <div className="h-5 w-12 rounded-full bg-muted" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <Tabs value={tab} onValueChange={changeTab} className="space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <TabsList className="h-[3.25rem] p-1 rounded-xl bg-muted/40 border border-border/50">
                <TabsTrigger value="trending" className="min-h-11 text-xs sm:text-sm gap-1.5 rounded-lg">
                  <Flame className="w-3.5 h-3.5 text-amber-500" />
                  <span>{hasRealHeat ? '访问量榜' : '精选站点'}</span>
                </TabsTrigger>
                <TabsTrigger value="new" className="min-h-11 text-xs sm:text-sm gap-1.5 rounded-lg">
                  <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
                  <span>最新入库榜</span>
                </TabsTrigger>
              </TabsList>
              <div className="flex items-center gap-1.5">
                <DensityToggle className="border border-border/40" />
              </div>
            </div>
            <TabsContent value="trending" className="pt-2">
              {trending.length === 0 ? (
                <EmptyState
                  icon={Flame}
                  iconTone="warning"
                  title={notice ? '本次未能取回榜单数据' : '暂无访问量数据'}
                  description="访问量统计尚未积累，当前不生成排名；可先浏览全部站点，或稍后再来看看。"
                  action={
                    <Button asChild size="sm" variant="outline" className="text-xs min-h-11">
                      <Link href="/">去主页浏览全部站点</Link>
                    </Button>
                  }
                />
              ) : filteredTrending.length === 0 ? (
                <EmptyState
                  icon={Search}
                  iconTone="muted"
                  title="未找到匹配的榜单站点"
                  description={`未搜索到包含 “${filterQuery}” 的热门站点`}
                  action={
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="text-xs min-h-11"
                      onClick={() => setFilterQuery('')}
                    >
                      清空筛选条件
                    </Button>
                  }
                />
              ) : (
                renderList(filteredTrending, hasRealHeat)
              )}
            </TabsContent>
            <TabsContent value="new" className="pt-2">
              {fresh.length === 0 ? (
                <EmptyState
                  icon={Sparkles}
                  iconTone="muted"
                  title={notice ? '本次未能取回新入库数据' : '暂无新入库数据'}
                  description="新入库站点会在收录完成后出现在这里；也可以先回主页或标签云逛逛。"
                  action={
                    <Button asChild size="sm" variant="outline" className="text-xs min-h-11">
                      <Link href="/tags">浏览标签云</Link>
                    </Button>
                  }
                />
              ) : filteredFresh.length === 0 ? (
                <EmptyState
                  icon={Search}
                  iconTone="muted"
                  title="未找到匹配的新入库站点"
                  description={`未搜索到包含 “${filterQuery}” 的新入库站点`}
                  action={
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="text-xs min-h-11"
                      onClick={() => setFilterQuery('')}
                    >
                      清空筛选条件
                    </Button>
                  }
                />
              ) : (
                renderList(filteredFresh, false)
              )}
            </TabsContent>
          </Tabs>
        )}
      </div>
    </>
  )
}
