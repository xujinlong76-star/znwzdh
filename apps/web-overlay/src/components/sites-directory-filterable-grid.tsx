'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { SiteFavicon } from '@/components/site-favicon'
import { Search, X, ExternalLink, ArrowRight } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import type { HubSite } from '@/lib/navhub-api'
import { useLocalSearchRecorder } from '@/lib/local-search-record'
import { safeHref } from '@/lib/safe-url'
import {
  SITES_DIRECTORY_SORT_LABELS,
  filterDirectoryCatalog,
  matchesDirectoryQuery,
  paginateDirectoryCatalog,
  sortDirectoryCatalog,
  type DirectoryCatalogSite,
  type DirectoryCategoryOption,
  type SitesDirectorySort,
} from '@/lib/sites-directory-filter'

interface SitesDirectoryFilterableGridProps {
  initialSites: HubSite[]
  current: number
  totalPages: number
  totalSites: number
  /** 服务端已算好的分类下拉选项（只列有站的分类）；取不到时为空，分类筛选隐藏 */
  categoryOptions?: DirectoryCategoryOption[]
}

type CatalogStatus = 'idle' | 'loading' | 'ready' | 'error'

export function SitesDirectoryFilterableGrid({
  initialSites,
  current,
  totalPages,
  totalSites,
  categoryOptions = [],
}: SitesDirectoryFilterableGridProps) {
  const [filterQuery, setFilterQuery] = useState('')
  const [sort, setSort] = useState<SitesDirectorySort>('default')
  const [categoryId, setCategoryId] = useState<string | null>(null)
  const [catalog, setCatalog] = useState<DirectoryCatalogSite[] | null>(null)
  const [catalogStatus, setCatalogStatus] = useState<CatalogStatus>('idle')
  const [catalogTruncated, setCatalogTruncated] = useState(false)
  const [catalogPage, setCatalogPage] = useState(1)
  const catalogLoadingRef = useRef(false)

  // 全量目录按需拉取（A6 + 升级清单第 2 条）：首屏只带当页 60 条，全库
  // 4,850 条精简后约 1.6MB，不值得每个访客都下载；用户第一次筛选 / 排序 /
  // 选分类时才拉一次，之后全在本机内存里即时筛选。加载失败不拦路，回落到
  // 旧的本页筛选并如实说明（绝不把本页结果说成全库结果）。
  const ensureCatalog = () => {
    if (catalog !== null || catalogLoadingRef.current) return
    catalogLoadingRef.current = true
    setCatalogStatus('loading')
    fetch('/api/sites/catalog')
      .then(async (res) => {
        if (!res.ok) throw new Error(`catalog ${res.status}`)
        const data: unknown = await res.json()
        const sites = (data as { sites?: unknown }).sites
        if (!Array.isArray(sites)) throw new Error('catalog shape')
        setCatalog(sites as DirectoryCatalogSite[])
        setCatalogTruncated(Boolean((data as { truncated?: unknown }).truncated))
        setCatalogStatus('ready')
      })
      .catch(() => {
        catalogLoadingRef.current = false
        setCatalogStatus('error')
      })
  }

  const hasActiveFilter =
    filterQuery.trim() !== '' || categoryId !== null || sort !== 'default'
  // 全量模式：目录已就绪且任一筛选/排序生效；一旦全部清掉就回落到服务端分页。
  const catalogActive =
    catalogStatus === 'ready' && catalog !== null && hasActiveFilter

  // 筛选条件一变就回第 1 页：否则第 3 页的筛选结果可能只有半页、甚至空页。
  useEffect(() => {
    setCatalogPage(1)
  }, [filterQuery, categoryId, sort])

  // 服务端分页只在“未筛选”时有意义：全量模式下把它藏起来（id 钩子在
  // sites-directory.tsx 的分页 nav 上），清掉筛选后恢复。守卫见单测。
  useEffect(() => {
    const nav = document.getElementById('sites-server-pagination')
    if (!nav) return undefined
    nav.style.display = catalogActive ? 'none' : ''
    return () => {
      nav.style.display = ''
    }
  }, [catalogActive])

  // 本页筛选（旧行为）：全量没拉到之前、或加载失败时，仍只筛当页 60 条；
  // 谓词与全量筛选是同一个 matchesDirectoryQuery，不许两套口径。
  const pageFilteredSites = useMemo(() => {
    const q = filterQuery.trim()
    if (!q) return initialSites
    return initialSites.filter((site) => matchesDirectoryQuery(site, q))
  }, [initialSites, filterQuery])

  const catalogFiltered = useMemo(() => {
    if (!catalogActive || catalog === null) return []
    return sortDirectoryCatalog(filterDirectoryCatalog(catalog, filterQuery, categoryId), sort)
  }, [catalogActive, catalog, filterQuery, categoryId, sort])

  const catalogPager = useMemo(
    () => paginateDirectoryCatalog(catalogFiltered, catalogPage),
    [catalogFiltered, catalogPage],
  )

  const displayedSites = catalogActive ? catalogPager.items : pageFilteredSites
  // A8 走查：目录页即时筛选的查询也要进搜索历史（计数取当前展示的匹配数）
  useLocalSearchRecorder(filterQuery, displayedSites.length)
  const selectedCategoryTitle =
    categoryOptions.find((c) => c.id === categoryId)?.title ?? null

  const handleQueryChange = (val: string) => {
    setFilterQuery(val)
    if (val.trim() !== '') ensureCatalog()
  }

  const handleSortChange = (val: SitesDirectorySort) => {
    setSort(val)
    if (val !== 'default') ensureCatalog()
  }

  const handleCategoryChange = (val: string) => {
    const next = val === '' ? null : val
    setCategoryId(next)
    if (next !== null) ensureCatalog()
  }

  const handleResetAll = () => {
    setFilterQuery('')
    setSort('default')
    setCategoryId(null)
  }

  const emptyDescription = catalogActive
    ? `在全库 ${totalSites} 个站点中暂未包含匹配的站点${
        selectedCategoryTitle ? `（分类「${selectedCategoryTitle}」）` : ''
      }。您可以直接前往全站搜索引擎进行多路召回（拼音 / 语义 / 全文）。`
    : `本页收录的 ${initialSites.length} 个站点中暂未包含该关键词。您可以直接前往全站搜索引擎进行多路召回（拼音 / 语义 / 全文）。`

  return (
    <div className="space-y-4">
      {/* 0-RTT 客户端快速检索过滤条 */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-2.5 sm:p-3 rounded-xl border border-border/70 bg-card/60 backdrop-blur-xs shadow-2xs">
        <div className="relative flex-1 min-w-[200px] sm:min-w-[15rem] max-w-md">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
          <Input
            value={filterQuery}
            onChange={(e) => handleQueryChange(e.target.value)}
            placeholder={
              catalogActive
                ? `在全库 ${totalSites} 个站点中筛选 (标题 / 链接 / 描述)...`
                : `在当前第 ${current} 页筛选站点 (标题 / 链接 / 描述)...`
            }
            aria-label={catalogActive ? '在全库站点中筛选' : '筛选当前页站点'}
            className="pl-8 pr-8 h-8 text-xs bg-background/80"
          />
          {filterQuery && (
            <button
              type="button"
              onClick={() => handleQueryChange('')}
              aria-label="清空筛选输入"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-0.5 rounded-sm"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-xs text-muted-foreground font-mono">
          <span>
            {catalogStatus === 'loading'
              ? '正在加载全量目录…'
              : catalogActive
                ? `在全库找到 ${catalogFiltered.length} 个站点`
                : `显示 ${pageFilteredSites.length} / ${initialSites.length} 个站点`}
          </span>
          {filterQuery && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleQueryChange('')}
              className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
            >
              重置
            </Button>
          )}
        </div>
      </div>

      {/* 排序与分类筛选（A6）：控件本身立即可点，第一次使用时才拉全量目录；
          在此之前筛选只覆盖当页——加载状态如实写在计数行，不假装已是全量。 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <label className="inline-flex items-center gap-1.5 text-muted-foreground">
          <span>排序</span>
          <select
            value={sort}
            onChange={(e) => handleSortChange(e.target.value as SitesDirectorySort)}
            aria-label="站点排序方式"
            className="h-8 rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground shadow-2xs focus:outline-none focus:ring-1 focus:ring-primary/40 cursor-pointer"
          >
            <option value="default">{SITES_DIRECTORY_SORT_LABELS.default}（收录顺序）</option>
            <option value="newest">{SITES_DIRECTORY_SORT_LABELS.newest}</option>
            <option value="name">{SITES_DIRECTORY_SORT_LABELS.name}</option>
          </select>
        </label>
        {categoryOptions.length > 0 ? (
          <label className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span>分类</span>
            <select
              value={categoryId ?? ''}
              onChange={(e) => handleCategoryChange(e.target.value)}
              aria-label="按分类筛选站点"
              className="h-8 max-w-[16rem] rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground shadow-2xs focus:outline-none focus:ring-1 focus:ring-primary/40 cursor-pointer"
            >
              <option value="">全部分类</option>
              {categoryOptions.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}（{c.count}）
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="text-muted-foreground">分类筛选暂不可用（分类列表未加载）</span>
        )}
        {catalogStatus === 'error' ? (
          <span className="text-amber-700 dark:text-amber-400">
            全量目录这次没能加载，当前只在第 {current} 页筛选。
          </span>
        ) : catalogActive && catalogTruncated ? (
          <span className="text-muted-foreground">
            仅加载了前 {catalog?.length ?? 0} 个站点，其余请用全站搜索。
          </span>
        ) : null}
      </div>

      {/* 已生效筛选项（A6）：筛选叠加时逐项可见、可逐个清除；排序与分类是
          与关键词的交集（同时满足），不是并集。 */}
      {hasActiveFilter && (
        <div
          className="flex flex-wrap items-center gap-1.5 rounded-xl border border-primary/25 bg-primary/5 px-3 py-2 text-[11px]"
          aria-label="已生效的筛选条件"
        >
          <span className="text-muted-foreground shrink-0">已生效筛选（同时满足）：</span>
          {filterQuery.trim() !== '' && (
            <button
              type="button"
              onClick={() => handleQueryChange('')}
              className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-background px-2 py-0.5 font-medium text-foreground transition-colors hover:bg-muted cursor-pointer"
              title="清除关键词"
              aria-label="清除关键词"
            >
              <span>关键词「{filterQuery.trim()}」</span>
              <X className="w-3 h-3 text-muted-foreground" aria-hidden />
            </button>
          )}
          {selectedCategoryTitle && (
            <button
              type="button"
              onClick={() => handleCategoryChange('')}
              className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-background px-2 py-0.5 font-medium text-foreground transition-colors hover:bg-muted cursor-pointer"
              title="清除分类筛选"
              aria-label="清除分类筛选"
            >
              <span>分类 {selectedCategoryTitle}</span>
              <X className="w-3 h-3 text-muted-foreground" aria-hidden />
            </button>
          )}
          {sort !== 'default' && (
            <button
              type="button"
              onClick={() => handleSortChange('default')}
              className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-background px-2 py-0.5 font-medium text-foreground transition-colors hover:bg-muted cursor-pointer"
              title="清除排序"
              aria-label="清除排序"
            >
              <span>排序：{SITES_DIRECTORY_SORT_LABELS[sort]}</span>
              <X className="w-3 h-3 text-muted-foreground" aria-hidden />
            </button>
          )}
          <button
            type="button"
            onClick={handleResetAll}
            className="text-primary hover:underline cursor-pointer font-medium ml-1"
          >
            全部清除
          </button>
        </div>
      )}

      {/* 站点网格或无匹配状态：断言「没匹配上」必须同时满足两点——用户真的输了
          关键词、本页真的有站点。否则无词空页会渲染出「未匹配到「」」空引号，
          且 0 站有词时「本页收录的 0 个站点中暂未包含该关键词」会把「本页本来
          就没站点」说成「关键词没匹配上」；两种情况都由父级「暂无可展示的站
          点。」（或失败横幅）单独兜底，不在这里叠加第二个空态。
          全量模式例外：筛选已生效且全库 0 命中时直接画空态（分类下拉只列有站
          的分类，单选分类不可能 0 命中；0 命中一定带了关键词）。 */}
      {(catalogActive ? catalogFiltered.length === 0 : displayedSites.length === 0 && filterQuery.trim() !== '' && initialSites.length > 0) ? (
        <div className="py-12 px-4 rounded-xl border border-dashed border-border/80 bg-muted/20">
          <EmptyState
            icon={Search}
            iconTone="muted"
            title={
              catalogActive
                ? filterQuery.trim() !== ''
                  ? `在全库 ${totalSites} 个站点中未匹配到「${filterQuery.trim()}」`
                  : `在全库 ${totalSites} 个站点中未找到匹配的站点`
                : `当前第 ${current} 页未匹配到「${filterQuery.trim()}」`
            }
            description={emptyDescription}
            action={
              <Button asChild size="sm" className="text-xs gap-1.5 bg-primary text-primary-foreground">
                <Link href={`/search?q=${encodeURIComponent(filterQuery.trim())}`}>
                  <span>在全站 {totalSites} 个站点中深度搜索</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </Button>
            }
          />
        </div>
      ) : (
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {displayedSites.map((site) => (
            <li key={site.id}>
              <div className="group relative flex items-center justify-between rounded-xl border border-border/70 p-2.5 hover:bg-muted/40 transition-colors">
                <Link
                  href={`/site/${encodeURIComponent(site.id)}`}
                  className="flex items-center gap-3 min-w-0 flex-1 py-0.5"
                >
                  <SiteFavicon
                    title={site.title}
                    url={site.url}
                    icon={site.iconKey ?? undefined}
                    className="w-6 h-6 rounded-md object-contain shrink-0"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground truncate group-hover:text-primary transition-colors">
                      {site.title}
                    </span>
                    {site.description ? (
                      <span className="block text-xs text-muted-foreground truncate">{site.description}</span>
                    ) : null}
                  </span>
                </Link>
                <a
                  href={safeHref(site.url)}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`新窗口直达 ${site.title} 官网`}
                  aria-label={`新窗口直达 ${site.title} 官网`}
                  className="p-1.5 rounded-lg text-muted-foreground/60 hover:text-primary hover:bg-primary/10 transition-colors shrink-0 ml-2 cursor-pointer"
                >
                  <ExternalLink className="w-4 h-4" />
                </a>
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* 全量模式的客户端分页：服务端分页在此时已隐藏（见上方的 effect），
          两套分页绝不同时出现；清掉筛选后回到服务端分页。 */}
      {catalogActive && catalogPager.totalPages > 1 ? (
        <nav aria-label="筛选结果分页" className="flex flex-wrap items-center gap-2 pt-2">
          {catalogPager.current > 1 ? (
            <button
              type="button"
              onClick={() => setCatalogPage(1)}
              className="px-3 py-1.5 text-xs rounded-md border border-border/70 hover:bg-muted/50 cursor-pointer"
            >
              首页
            </button>
          ) : null}
          {catalogPager.current > 1 ? (
            <button
              type="button"
              onClick={() => setCatalogPage(catalogPager.current - 1)}
              className="px-3 py-1.5 text-xs rounded-md border border-border/70 hover:bg-muted/50 cursor-pointer"
            >
              上一页
            </button>
          ) : null}
          <span className="px-3 py-1.5 text-xs text-muted-foreground font-mono">
            第 {catalogPager.current} / {catalogPager.totalPages} 页，共 {catalogFiltered.length} 个
          </span>
          {catalogPager.current < catalogPager.totalPages ? (
            <button
              type="button"
              onClick={() => setCatalogPage(catalogPager.current + 1)}
              className="px-3 py-1.5 text-xs rounded-md border border-border/70 hover:bg-muted/50 cursor-pointer"
            >
              下一页
            </button>
          ) : null}
          {catalogPager.current < catalogPager.totalPages ? (
            <button
              type="button"
              onClick={() => setCatalogPage(catalogPager.totalPages)}
              className="px-3 py-1.5 text-xs rounded-md border border-border/70 hover:bg-muted/50 cursor-pointer"
            >
              末页
            </button>
          ) : null}
        </nav>
      ) : null}
    </div>
  )
}
