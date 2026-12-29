'use client'

/**
 * 标签结果页客户端岛（hero + 搜索 + 站点卡片网格）。
 *
 * 为什么拆：站点卡片标题的 `/site/{id}` 内链必须进 **SSR HTML**。改版前整页
 * 客户端 useEffect 取数，爬虫首轮看到的是骨架屏——「点了内链也不被抓」。
 * 现在服务端 page 取数经 props 下发，首帧渲染即 SSR，每个标签页 50-100 条
 * 站点内链进入 HTML。
 *
 * 降级语义：degraded=true（服务端没取到）时展示 HubDegradedNotice + 重试；
 * 重试走客户端 searchSites（带 identity 个性化），成功后整块替换。
 * identity 只用于客户端重取；首帧服务端数据不带 identity（公开检索，
 * 个性化是增强不是前提）。
 */

import { useEffect, useState, useMemo } from 'react'
import { safeHref } from '@/lib/safe-url'
import { useExternalLinkTarget } from '@/lib/user-preferences'
import Link from 'next/link'
import { FavoriteButton } from '@/components/favorite-button'
import { Button } from '@/components/ui/button'
import { Tag, Hash, LayoutGrid, MonitorPlay, ArrowRight, Search, X } from 'lucide-react'
import { reportClick, searchSites } from '@/lib/navhub-api/search';
import { recordOfflineVisit } from '@/lib/offline-recent';
import { type HubSite } from '@/lib/navhub-api/types';
import { projectTagSiteCards, type TagSiteCard } from '@/lib/tag-site-card';
import { useLocalSearchRecorder } from '@/lib/local-search-record'
import { getIdentity } from '@/lib/identity'
import { HubDegradedNotice } from '@/components/hub-degraded-notice'
import { SearchPaletteLazy as SearchPalette } from '@/components/search-palette-lazy'
import { SiteFavicon } from '@/components/site-favicon'
import { SiteCard } from '@/components/site-card'
import { EmptyState } from '@/components/ui/empty-state'
import { siteDetailPath } from '@/lib/seo/site-url'

/**
 * 标签结果板：某标签下的站点列表，支持搜索过滤与重试。
 * @param slug 标签 slug
 * @param initialSites 初始站点
 * @param degraded 是否降级
 * @param initialTruncated 是否截断
 * @param tagDescription 标签描述
 * @returns 标签结果板
 */
export function TagResultsBoard({
  slug,
  initialSites,
  degraded: initialDegraded,
  initialTruncated = false,
  tagDescription,
}: {
  slug: string
  initialSites: TagSiteCard[]
  degraded: boolean
  /**
   * 本标签收录超出单次取数上限（100）：页面列出的是前 100 个，不是全部。
   * 不传这个标记，hero 上的「共 N 个站点」就是在报假总数。
   */
  initialTruncated?: boolean
  /** 标签自身描述（≥5 站标签已由 scripts/tag-descriptions.mjs 回填）；null 时 hero 用通用文案 */
  tagDescription?: string | null
}) {
  const [sites, setSites] = useState<TagSiteCard[]>(initialSites)
  const [loading, setLoading] = useState(false)
  const [degraded, setDegraded] = useState(initialDegraded)
  const [truncated, setTruncated] = useState(initialTruncated)
  const identity = useMemo(() => getIdentity(), [])
  const [reloadToken, setReloadToken] = useState(0)
  const [filterQuery, setFilterQuery] = useState('')
  const linkTarget = useExternalLinkTarget('_blank')

  const filteredSites = useMemo(() => {
    const q = filterQuery.trim().toLowerCase()
    if (!q) return sites
    return sites.filter((site) => {
      const title = (site.title || '').toLowerCase()
      const desc = (site.description || '').toLowerCase()
      const url = (site.url || '').toLowerCase()
      const tags = (site.tags || []).join(' ').toLowerCase()
      return title.includes(q) || desc.includes(q) || url.includes(q) || tags.includes(q)
    })
  }, [sites, filterQuery])

  // 标签内即时筛选的查询也要进搜索历史（计数取当前匹配数）
  useLocalSearchRecorder(filterQuery, filteredSites.length)

  // 触发标签结果重载：reloadToken +1
  const reload = () => setReloadToken((n) => n + 1)

  useEffect(() => {
    // 首帧用服务端数据；只有用户点重试（reloadToken>0）才客户端重取
    if (reloadToken === 0) return
    let cancelled = false
    setLoading(true)
    void searchSites({ q: '', tag: slug, limit: 100, status: 'active', identity }).then((res) => {
      if (cancelled) return
      // 与 SSR 的 loadTagPage 同口径：只保留 active，别让重试把 broken/pending 放上页面
      // 重试回填同样过投影：岛内只有 TagSiteCard 一种形状（见 lib/tag-site-card）
      setSites(
        projectTagSiteCards(
          res.hits
            .map((h) => h.site)
            .filter((s): s is HubSite => s !== null && s.status === 'active'),
        ),
      )
      setDegraded(Boolean(res.degraded))
      setTruncated(Boolean(res.hasMore))
      setLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [slug, identity, reloadToken])

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* 顶部标题展板（对齐市场轮展板语言） */}
      <div className="relative overflow-hidden rounded-2xl border border-border/70 glass-surface market-hero subtle-mesh p-4 sm:p-7 shadow-xs">
        <div aria-hidden className="pointer-events-none absolute -right-12 -top-12 w-64 h-64 bg-indigo-500/10 rounded-full blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -left-20 bottom-0 w-48 h-48 bg-sky-400/10 rounded-full blur-3xl" />
        <Tag
          aria-hidden
          strokeWidth={1}
          className="pointer-events-none absolute right-5 top-5 hidden sm:block w-16 h-16 text-border/70"
        />
        <div className="relative z-10 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="max-w-2xl">
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground flex flex-wrap items-center gap-2.5">
                <div className="p-2 rounded-xl bg-indigo-500/10 text-indigo-500 border border-indigo-500/20 shadow-xs">
                  <Tag className="w-5 h-5 sm:w-6 sm:h-6" />
                </div>
                <span>「{slug}」相关站点</span>
                <span className="text-xs font-mono font-normal text-muted-foreground px-2.5 py-0.5 rounded-full bg-muted border border-border/60">
                  {truncated ? `本页列出 ${sites.length} 个站点（可能还有更多）` : `共 ${sites.length} 个站点`}
                </span>
              </h1>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1.5 leading-relaxed">
                {tagDescription ??
                  `基于中枢多通道检索与向量图谱，为您汇总所有归属于「${slug}」分类的优质技术资产与工具。`}
              </p>
            </div>
          </div>
          <div className="mt-5 pt-4 border-t border-border/50 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-indigo-500/25 bg-indigo-500/5 text-xs text-indigo-600 dark:text-indigo-400">
              <Hash className="w-3 h-3" />
              #{slug}
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-border/60 bg-background/60 text-xs text-muted-foreground">
              <Tag className="w-3 h-3 text-border" />
              {sites.length} 个站点收录
            </span>
            {/* 枢纽互链：标签页也是「随便逛逛」的入口，与 SearchPalette 的
                「不限于本标签」互补（一个回目录、一个去搜索） */}
            <Link
              href="/sites"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-primary/25 bg-primary/5 text-xs text-primary hover:bg-primary/10 transition-colors"
            >
              <LayoutGrid className="w-3 h-3" />
              全部站点目录
            </Link>
          </div>
        </div>
      </div>

      {/* 站内搜索：标签页只能看这一类站点，想找别的就得回首页 —— 这里直接给出口 */}
      <div className="space-y-1.5">
        <p className="text-[11px] font-medium text-muted-foreground">全站检索（不限于当前标签）</p>
        <SearchPalette placeholder="不限于本标签：搜索全部站点（中文 / 拼音 / 语义）（按 / 快速搜索）" />
      </div>

      {/* 跨生态技术视频联动横幅 */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl border border-primary/20 bg-primary/5 text-xs text-foreground">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="p-2 rounded-lg bg-primary/10 text-primary shrink-0">
            <MonitorPlay className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <span className="font-semibold text-foreground block text-sm">想看「#{slug}」相关的实战视频教程？</span>
            <span className="text-muted-foreground text-xs block truncate">
              本站视频中心收录开发者视频、课程讲解与项目实操
            </span>
          </div>
        </div>
        <Link
          href={`/videos?q=${encodeURIComponent(slug)}`}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground font-medium hover:bg-primary/90 transition-colors shrink-0 text-xs shadow-2xs"
        >
          <span>查看相关视频教程</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      {degraded && (
        <HubDegradedNotice
          notice={{ message: '检索服务暂时不可用，已切到本地离线降级索引。', retryable: true }}
          onRetry={reload}
          subject="标签检索"
        />
      )}

      {loading ? (
        <div aria-busy="true" aria-live="polite" aria-label="正在加载标签站点" className="space-y-4">
          <span className="sr-only">正在检索并对齐标签关联站点...</span>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 min-[1536px]:grid-cols-5! gap-3.5 sm:gap-4">
            {Array.from({ length: 10 }).map((_, i) => (
              <div
                key={i}
                className="rounded-xl border border-border/70 bg-card/50 p-4 space-y-3 animate-pulse"
              >
                <div className="flex items-start gap-3">
                  <div className="h-9 w-9 rounded-lg bg-muted shrink-0" />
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
      ) : sites.length === 0 ? (
        <EmptyState
          icon={Tag}
          iconTone="muted"
          title="该标签下暂无收录站点"
          description="标签是人工与检索共同对齐的结果；这个标签暂时没有匹配到站点，可以换个标签或直接搜索。"
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button asChild variant="outline" size="sm" className="text-xs">
                <Link href="/tags">浏览其他标签</Link>
              </Button>
              <Button asChild size="sm" className="text-xs">
                <Link href={`/videos?q=${encodeURIComponent(slug)}`}>
                  <MonitorPlay className="w-3.5 h-3.5 mr-1" />
                  <span>在视频中心检索「#{slug}」</span>
                </Link>
              </Button>
              {/* 空态枢纽出口（#844）：该标签暂无收录时除其他标签/视频检索外，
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
      ) : (
        <div className="space-y-4">
          {sites.length >= 4 && (
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 p-2 sm:p-2.5 rounded-xl border border-border/60 bg-muted/20">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
                <input
                  type="search"
                  inputMode="search"
                  enterKeyHint="search"
                  autoCapitalize="off"
                  autoCorrect="off"
                  value={filterQuery}
                  onChange={(e) => setFilterQuery(e.target.value)}
                  placeholder={`在「#${slug}」标签内即时筛选站点（名称、简介、网址）...`}
                  aria-label={`在标签${slug}内筛选站点`}
                  className="w-full pl-8.5 pr-8 py-1.5 text-base sm:text-xs bg-background/80 rounded-lg border border-border/50 focus:outline-none focus:ring-1 focus:ring-primary/40 placeholder:text-muted-foreground transition-all"
                />
                {filterQuery && (
                  <button
                    type="button"
                    onClick={() => setFilterQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-muted-foreground hover:text-foreground rounded-full cursor-pointer after:absolute after:-inset-3.5 after:content-['']"
                    aria-label="清空筛选"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between sm:justify-end gap-2 text-xs text-muted-foreground px-1">
                <span>
                  匹配 <span className="font-semibold text-foreground font-mono">{filteredSites.length}</span> / {sites.length} 站
                </span>
                {filterQuery && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6.5 text-[11px] px-2 text-primary cursor-pointer"
                    onClick={() => setFilterQuery('')}
                  >
                    重置
                  </Button>
                )}
              </div>
            </div>
          )}

          {filteredSites.length === 0 ? (
            <EmptyState
              icon={Tag}
              iconTone="muted"
              title={`在「#${slug}」中未找到匹配站点`}
              description={`已尝试筛选关键词 “${filterQuery}”。您可以尝试清空筛选，或前往全站进行多模态搜索。`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button variant="outline" size="sm" className="text-xs cursor-pointer" onClick={() => setFilterQuery('')}>
                    清空标签内筛选
                  </Button>
                  <Button asChild size="sm" className="text-xs">
                    <Link href={`/search?q=${encodeURIComponent(filterQuery)}`}>
                      <Search className="w-3.5 h-3.5 mr-1" />
                      <span>全站搜索 “{filterQuery}”</span>
                    </Link>
                  </Button>
                  {/* 空态枢纽出口（#844）：标签内筛选无匹配时除清空/全站搜索外，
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
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 min-[1536px]:grid-cols-5! gap-3.5 sm:gap-4">
              {filteredSites.map((site) => (
            /* 卡片走 SiteCard overlay 模式：整卡拉伸外链（z-0）+ 标题站内内链（z-10）+
               收藏按钮（z-20）三者是**兄弟节点**的结构收进原语（site-card.tsx）——
               `<a>` 里嵌 `<a>` 是非法 HTML，浏览器会自动闭合外层，整卡点击当场坏掉
               （navigation-card 的教训）。这里只声明两个目的地：点空白/描述 = 直达官网，
               点标题 = 进 /site/{id} 详情，收藏位置与可见性不变。 */
            <SiteCard
              key={site.id}
              variant="grid"
              surface="glass"
              overlayHref={safeHref(site.url)}
              overlayTarget={linkTarget}
              overlayRel="noopener noreferrer nofollow"
              overlayLabel={`访问 ${site.title} 官网`}
              overlayProps={{
                onClick: () => {
                  recordOfflineVisit({ id: site.id, title: site.title, href: site.url, icon: site.iconKey ?? undefined })
                  reportClick(site.id, identity)
                },
              }}
              href={siteDetailPath(site)}
              title={site.title}
              description={site.description}
              icon={
                <SiteFavicon
                  title={site.title}
                  url={site.url}
                  icon={site.iconKey ?? undefined}
                  className="w-full h-full object-contain rounded"
                />
              }
              actions={
                <FavoriteButton
                  site={{
                    siteId: site.id,
                    title: site.title,
                    href: site.url,
                    icon: site.iconKey ?? undefined,
                    description: site.description ?? undefined,
                  }}
                />
              }
            />
          ))}
        </div>
          )}
        </div>
      )}

      {truncated && !degraded && (
        // 取数上限截断时必须说出来：否则用户翻到底以为「这个标签就这些站点」，
        // 而后面还有 —— 页面上没有任何一条通道能到达它们。
        // /search?tag= 真能走到底（20 条一页，offset 上限 5000），是 SSR 100 条
        // 之外唯一的分页出口；回 /sites 目录再按标签找回来是死路。
        <p className="text-xs text-muted-foreground leading-relaxed">
          本页最多列出 100 个站点，「{slug}」还有更多收录没有显示在这里。可以
          <Link
            href={`/search?tag=${encodeURIComponent(slug)}`}
            className="underline underline-offset-2 hover:no-underline mx-1"
          >
            查看该标签下的全部站点（分页）
          </Link>
          ，或用上面的搜索框换关键词继续找。
        </p>
      )}
    </div>
  )
}
