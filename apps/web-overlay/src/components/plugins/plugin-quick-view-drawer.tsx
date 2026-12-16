'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  AlertCircle,
  BadgeCheck,
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  Download,
  ExternalLink,
  Folder,
  FolderOpen,
  LayoutList,
  Loader2,
  Minus,
  RotateCcw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react'
import type { HubPluginItem } from '@/lib/navhub-api'
import { SiteFavicon } from '@/components/site-favicon'
import { safeHref } from '@/lib/safe-url'
import { pluginKindLabel } from '@/lib/plugins/plugin-manifest'
import { getPluginDomainTheme } from '@/lib/plugins/plugin-domain-theme'
import {
  collectCategoryIds,
  collectDescendantSiteIds,
  collectSitesWithCategory,
  getNodeSelectionStats,
  pruneCategoriesBySelection,
  type CheckState,
  type PluginCategoryNode,
  type PluginInstallSelection,
  type PluginManifestDetail,
} from '@/lib/plugins/plugin-selection-utils'
import { cn } from '@/lib/utils'

interface PluginQuickViewDrawerProps {
  plugin: HubPluginItem | null
  manifest: PluginManifestDetail | null
  loading?: boolean
  error?: Error | null
  installing?: boolean
  onRetry?: () => void
  onClose: () => void
  onInstall: (selection: PluginInstallSelection) => void
}

/** 三态复选框（全选 / 半选横杠 / 未选，完整支持 aria-checked="mixed"） */
function TriStateCheckbox({
  state,
  disabled = false,
  ariaLabel,
  onChange,
}: {
  state: CheckState
  disabled?: boolean
  ariaLabel: string
  onChange: () => void
}) {
  const isChecked = state === 'checked'
  const isIndeterminate = state === 'indeterminate'

  return (
    <button
      type="button"
      role="checkbox"
      disabled={disabled}
      aria-checked={isIndeterminate ? 'mixed' : isChecked}
      aria-label={ariaLabel}
      onClick={(e) => {
        e.stopPropagation()
        if (!disabled) onChange()
      }}
      className={cn(
        'flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-all focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-1',
        disabled
          ? 'cursor-not-allowed border-border bg-muted text-muted-foreground'
          : isChecked
            ? 'border-primary bg-primary text-primary-foreground hover:opacity-90'
            : isIndeterminate
              ? 'border-primary bg-primary/15 text-primary hover:bg-primary/25'
              : 'border-border-strong bg-background hover:border-foreground/50',
      )}
    >
      {isChecked && <Check className="h-3 w-3 stroke-[3]" />}
      {isIndeterminate && <Minus className="h-3 w-3 stroke-[3]" />}
    </button>
  )
}

/**
 * 右侧滑出插件清单速览抽屉：
 * - 左分类树（支持父子三态级联勾选）+ 右站点明细（支持单站微调）
 * - 支持「站点清单 / 声明式 JSON（实时裁剪）」一键切换
 * - 吸底实时统计已选站点数/类目数，支持按需裁剪安装或全量安装
 */
export function PluginQuickViewDrawer({
  plugin,
  manifest,
  loading = false,
  error = null,
  installing = false,
  onRetry,
  onClose,
  onInstall,
}: PluginQuickViewDrawerProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [activeCategoryId, setActiveCategoryId] = useState<string>('all')
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})
  const [viewMode, setViewMode] = useState<'list' | 'json'>('list')
  const [selectedSiteIds, setSelectedSiteIds] = useState<Set<string>>(() => new Set())

  const listScrollRef = useRef<HTMLDivElement>(null)
  const isOpen = Boolean(plugin)

  const allSites = useMemo(() => {
    if (!manifest) return []
    return manifest.categories.flatMap((cat) => collectSitesWithCategory(cat))
  }, [manifest])

  const allUniqueSiteIds = useMemo(
    () => Array.from(new Set(allSites.map((s) => s.id))),
    [allSites],
  )

  const hasSiteTree = Boolean(manifest && allUniqueSiteIds.length > 0)

  // 切包自动重置状态与滚动位置
  useEffect(() => {
    if (!plugin) return
    setSearchQuery('')
    setActiveCategoryId('all')
    setViewMode('list')
    listScrollRef.current?.scrollTo({ top: 0 })
  }, [plugin?.id])

  // 清单就绪时默认展开含子类的分类并全选站点（确保一键全装零阻力）
  useEffect(() => {
    if (!manifest) {
      setSelectedSiteIds(new Set())
      return
    }
    const nextExpanded: Record<string, boolean> = {}
    const walk = (nodes: PluginCategoryNode[]) => {
      for (const node of nodes) {
        if (node.children?.length) {
          nextExpanded[node.id] = true
          walk(node.children)
        }
      }
    }
    walk(manifest.categories)
    setExpandedIds(nextExpanded)
    setSelectedSiteIds(new Set(allUniqueSiteIds))
  }, [manifest, allUniqueSiteIds])

  // Esc 快捷键关闭 + 打开时锁定底层页面滚动
  useEffect(() => {
    if (!isOpen) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [isOpen, onClose])

  const rootCheckState: CheckState = useMemo(() => {
    if (allUniqueSiteIds.length === 0 || selectedSiteIds.size === 0) return 'unchecked'
    return selectedSiteIds.size === allUniqueSiteIds.length ? 'checked' : 'indeterminate'
  }, [allUniqueSiteIds.length, selectedSiteIds.size])

  const filteredSites = useMemo(() => {
    if (!manifest) return []
    let base = allSites
    if (activeCategoryId !== 'all') {
      const findNode = (nodes: PluginCategoryNode[]): PluginCategoryNode | null => {
        for (const node of nodes) {
          if (node.id === activeCategoryId) return node
          if (node.children?.length) {
            const matched = findNode(node.children)
            if (matched) return matched
          }
        }
        return null
      }
      const target = findNode(manifest.categories)
      base = target ? collectSitesWithCategory(target) : []
    }

    const q = searchQuery.trim().toLowerCase()
    if (!q) return base
    return base.filter(
      (site) =>
        site.name.toLowerCase().includes(q) ||
        site.domain.toLowerCase().includes(q) ||
        site.description.toLowerCase().includes(q) ||
        site.categoryName.toLowerCase().includes(q) ||
        site.tags?.some((t) => t.toLowerCase().includes(q)),
    )
  }, [manifest, allSites, activeCategoryId, searchQuery])

  const filteredSelectionState = useMemo(() => {
    const ids = Array.from(new Set(filteredSites.map((s) => s.id)))
    if (ids.length === 0) return { ids, allChecked: false }
    return { ids, allChecked: ids.every((id) => selectedSiteIds.has(id)) }
  }, [filteredSites, selectedSiteIds])

  const prunedCategories = useMemo(() => {
    if (!manifest) return []
    return pruneCategoriesBySelection(manifest.categories, selectedSiteIds)
  }, [manifest, selectedSiteIds])

  const selectedCategoryIds = useMemo(
    () => collectCategoryIds(prunedCategories),
    [prunedCategories],
  )

  const handleToggleAll = () => {
    if (rootCheckState === 'checked') {
      setSelectedSiteIds(new Set())
    } else {
      setSelectedSiteIds(new Set(allUniqueSiteIds))
    }
  }

  const handleToggleCategory = (node: PluginCategoryNode) => {
    const descendantIds = collectDescendantSiteIds(node)
    if (descendantIds.length === 0) return
    const { state } = getNodeSelectionStats(node, selectedSiteIds)
    setSelectedSiteIds((prev) => {
      const next = new Set(prev)
      if (state === 'checked') {
        for (const id of descendantIds) next.delete(id)
      } else {
        for (const id of descendantIds) next.add(id)
      }
      return next
    })
  }

  const handleToggleSite = (siteId: string) => {
    setSelectedSiteIds((prev) => {
      const next = new Set(prev)
      if (next.has(siteId)) next.delete(siteId)
      else next.add(siteId)
      return next
    })
  }

  const handleToggleFilteredSites = () => {
    const { ids, allChecked } = filteredSelectionState
    if (ids.length === 0) return
    setSelectedSiteIds((prev) => {
      const next = new Set(prev)
      if (allChecked) {
        for (const id of ids) next.delete(id)
      } else {
        for (const id of ids) next.add(id)
      }
      return next
    })
  }

  const handleSelectBrowseCategory = (id: string) => {
    setActiveCategoryId(id)
    listScrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const handleConfirmInstall = () => {
    if (!plugin) return
    const totalCount = allUniqueSiteIds.length
    const isFullInstall = !hasSiteTree || (totalCount > 0 && selectedSiteIds.size === totalCount)
    onInstall({
      plugin,
      isFullInstall,
      selectedSiteIds: Array.from(selectedSiteIds),
      selectedCategoryIds,
      prunedCategories,
    })
  }

  const renderCategoryTree = (nodes: PluginCategoryNode[], depth = 0) =>
    nodes.map((node) => {
      const hasChildren = Boolean(node.children && node.children.length > 0)
      const isExpanded = Boolean(expandedIds[node.id])
      const isBrowsing = activeCategoryId === node.id
      const stats = getNodeSelectionStats(node, selectedSiteIds)

      return (
        <div key={node.id}>
          <div
            className={cn(
              'group flex items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors',
              isBrowsing
                ? 'bg-primary text-primary-foreground font-medium'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
            style={{ paddingLeft: `${depth * 14 + 6}px` }}
          >
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              {hasChildren ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    toggleExpand(node.id)
                  }}
                  aria-label={isExpanded ? '收起子分类' : '展开子分类'}
                  className={cn(
                    'flex h-4 w-4 shrink-0 items-center justify-center rounded',
                    isBrowsing ? 'text-primary-foreground hover:bg-background/15' : 'text-muted-foreground hover:bg-muted',
                  )}
                >
                  {isExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                </button>
              ) : (
                <span className="w-4 shrink-0" />
              )}

              <TriStateCheckbox
                state={stats.state}
                disabled={stats.total === 0}
                ariaLabel={`选择分类 ${node.name}`}
                onChange={() => handleToggleCategory(node)}
              />

              <button
                type="button"
                onClick={() => handleSelectBrowseCategory(node.id)}
                className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
              >
                {isBrowsing ? (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 opacity-85" />
                ) : (
                  <Folder className="h-3.5 w-3.5 shrink-0 opacity-70" />
                )}
                <span className="truncate">{node.name}</span>
              </button>
            </div>

            <span
              className={cn(
                'ml-1.5 shrink-0 text-[11px] tabular-nums',
                stats.state === 'indeterminate'
                  ? isBrowsing
                    ? 'font-semibold text-primary-foreground'
                    : 'font-semibold text-primary'
                  : isBrowsing
                    ? 'text-primary-foreground opacity-85'
                    : 'text-muted-foreground',
              )}
            >
              {stats.state === 'indeterminate' ? `${stats.selected}/${stats.total}` : stats.total}
            </span>
          </div>

          {hasChildren && isExpanded && (
            <div className="mt-0.5 space-y-0.5">
              {renderCategoryTree(node.children!, depth + 1)}
            </div>
          )}
        </div>
      )
    })

  if (!plugin) return null

  const domainTheme = getPluginDomainTheme(plugin)
  const DomainIcon = domainTheme.icon
  const totalSitesCount = hasSiteTree
    ? allUniqueSiteIds.length
    : Number(plugin.summary?.siteCount ?? 0)
  const selectedSitesCount = hasSiteTree ? selectedSiteIds.size : totalSitesCount
  const isPartialSelection =
    hasSiteTree && selectedSitesCount > 0 && selectedSitesCount < totalSitesCount
  const canInstall = !loading && !error && (!hasSiteTree || selectedSitesCount > 0)

  const jsonPreviewData = manifest
    ? hasSiteTree
      ? {
          slug: manifest.slug,
          version: manifest.version,
          kind: manifest.kind,
          selectedSitesCount,
          categories: prunedCategories,
        }
      : manifest.rawManifest
    : plugin

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drawer-plugin-title"
      data-testid="plugin-quick-view-drawer"
    >
      {/* 柔光遮罩 */}
      <div
        onClick={onClose}
        className="fixed inset-0 bg-background/60 backdrop-blur-xs transition-opacity"
      />

      {/* 右侧抽屉主体 */}
      <aside className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-border bg-card text-foreground shadow-2xl">
        {/* 1. 顶部插件摘要区 */}
        <header className="shrink-0 border-b border-border/70 px-5 py-4 sm:px-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3.5">
              <div
                className={cn(
                  'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border',
                  domainTheme.iconBoxClass,
                )}
              >
                <DomainIcon className="h-5 w-5" />
              </div>

              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2
                    id="drawer-plugin-title"
                    className="truncate text-base font-bold tracking-tight text-foreground sm:text-lg"
                  >
                    {plugin.name}
                  </h2>
                  <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {pluginKindLabel(plugin.kind)}
                  </span>
                  <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                    v{manifest?.version ?? plugin.version}
                  </span>
                </div>

                <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                  {plugin.author && (
                    <span className="inline-flex items-center gap-1 font-medium text-foreground">
                      <span>{plugin.author}</span>
                      {plugin.authorVerified === true && (
                        <span title="官方认证作者">
                          <BadgeCheck className="h-3.5 w-3.5 text-sky-info-foreground" />
                        </span>
                      )}
                    </span>
                  )}
                  <span className="text-border">·</span>
                  <span className="inline-flex items-center gap-1 text-success-foreground">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>{hasSiteTree ? '支持按需勾选安装 · 纯声明式 JSON' : '纯声明式 JSON · 安全可审计'}</span>
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭速览抽屉"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {plugin.description && (
            <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground sm:text-[13px]">
              {plugin.description}
            </p>
          )}

          {/* 搜索框 + 清单/JSON 视图切换 */}
          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            {hasSiteTree && (
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  disabled={viewMode === 'json'}
                  aria-label="在包内搜索站点"
                  placeholder="在包内搜索站点名称、域名或关键词..."
                  className="h-9 w-full rounded-xl border border-border-strong bg-background pl-9 pr-8 text-xs text-foreground placeholder:text-muted-foreground transition-colors focus:border-primary focus:outline-none disabled:opacity-50"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="清空包内搜索"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}

            <div className="inline-flex h-9 items-center rounded-xl border border-border bg-muted/60 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={cn(
                  'inline-flex h-full items-center gap-1 rounded-lg px-2.5 font-medium transition-colors',
                  viewMode === 'list'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <LayoutList className="h-3.5 w-3.5" />
                <span>{hasSiteTree ? '站点清单' : '内容概览'}</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('json')}
                className={cn(
                  'inline-flex h-full items-center gap-1 rounded-lg px-2.5 font-medium transition-colors',
                  viewMode === 'json'
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Code2 className="h-3.5 w-3.5" />
                <span>JSON{isPartialSelection ? ' (已选)' : ''}</span>
              </button>
            </div>

            <Link
              href={`/marketplace/${encodeURIComponent(plugin.slug)}`}
              className="ml-auto inline-flex h-9 items-center gap-1 rounded-xl border border-border bg-background px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <span>完整详情页</span>
              <ExternalLink className="h-3 w-3" />
            </Link>
          </div>

          {/* 移动端横向分类胶囊 */}
          {viewMode === 'list' && hasSiteTree && manifest && (
            <div className="mt-3 flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              <div
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium',
                  activeCategoryId === 'all'
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted text-muted-foreground',
                )}
              >
                <TriStateCheckbox
                  state={rootCheckState}
                  ariaLabel="全选或取消全选全部站点"
                  onChange={handleToggleAll}
                />
                <button type="button" onClick={() => handleSelectBrowseCategory('all')}>
                  全部 ({selectedSitesCount}/{totalSitesCount})
                </button>
              </div>
              {manifest.categories.map((cat) => {
                const stats = getNodeSelectionStats(cat, selectedSiteIds)
                return (
                  <div
                    key={cat.id}
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium',
                      activeCategoryId === cat.id
                        ? 'bg-primary text-primary-foreground'
                        : 'bg-muted text-muted-foreground',
                    )}
                  >
                    <TriStateCheckbox
                      state={stats.state}
                      ariaLabel={`勾选分类 ${cat.name}`}
                      onChange={() => handleToggleCategory(cat)}
                    />
                    <button type="button" onClick={() => handleSelectBrowseCategory(cat.id)}>
                      {cat.name} ({stats.selected}/{stats.total})
                    </button>
                  </div>
                )
              })}
            </div>
          )}
        </header>

        {/* 2. 中间主内容区 */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {loading ? (
            <div className="flex flex-1 flex-col gap-3 p-6" aria-live="polite" aria-label="正在加载插件清单">
              {[1, 2, 3, 4, 5].map((i) => (
                <div
                  key={i}
                  className="flex animate-pulse items-center gap-3 rounded-xl border border-border/60 p-3"
                >
                  <div className="h-4 w-4 rounded bg-muted" />
                  <div className="h-8 w-8 rounded-lg bg-muted" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-1/3 rounded bg-muted" />
                    <div className="h-3 w-3/4 rounded bg-muted" />
                  </div>
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-destructive/15 text-destructive-text">
                <AlertCircle className="h-6 w-6" />
              </div>
              <p className="mt-3 text-sm font-semibold text-foreground">清单加载失败</p>
              <p className="mt-1 max-w-xs text-xs text-muted-foreground">{error.message}</p>
              {onRetry && (
                <button
                  type="button"
                  onClick={onRetry}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-xl border border-border bg-background px-3.5 py-2 text-xs font-medium text-foreground hover:bg-muted"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>重新加载</span>
                </button>
              )}
            </div>
          ) : viewMode === 'json' ? (
            <div className="flex flex-1 flex-col overflow-hidden bg-muted/40">
              <div className="flex items-center justify-between border-b border-border/70 px-5 py-2.5 text-[11px] text-muted-foreground">
                <span>
                  {isPartialSelection
                    ? `按需裁剪预览：仅包含当前勾选的 ${selectedSitesCount} 个站点`
                    : hasSiteTree
                      ? `完整声明式清单：共 ${totalSitesCount} 个站点`
                      : '完整声明式 JSON 清单'}
                </span>
                <span className="font-mono">manifest.json</span>
              </div>
              <pre className="flex-1 overflow-auto p-5 font-mono text-xs leading-relaxed text-foreground">
                {JSON.stringify(jsonPreviewData, null, 2)}
              </pre>
            </div>
          ) : !hasSiteTree ? (
            /* 非网址包形态（主题 / 工作台预设 / 搜索包 / 组合包）的简洁摘要视图 */
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              <div className="rounded-xl border border-border/70 bg-muted/30 p-4 space-y-2 text-xs text-muted-foreground">
                <p className="font-semibold text-foreground">声明式扩展概览</p>
                <p>
                  当前插件形态为 <strong className="text-foreground">{pluginKindLabel(plugin.kind)}</strong>
                  ，不含可执行脚本，点击上方「JSON」即可完整审计声明式内容。
                </p>
                {Array.isArray(plugin.tags) && plugin.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-2">
                    {plugin.tags.map((tag) => (
                      <span
                        key={tag}
                        className="rounded-md border border-border/60 bg-background px-2 py-0.5 text-[11px] text-muted-foreground"
                      >
                        #{tag}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <div className="rounded-xl border border-border/70 bg-muted/20 p-4">
                <p className="mb-2 text-xs font-semibold text-foreground">清单结构预览</p>
                <pre className="max-h-80 overflow-auto rounded-lg bg-background p-3 font-mono text-[11px] leading-relaxed text-muted-foreground">
                  {JSON.stringify(manifest?.rawManifest ?? plugin.summary ?? {}, null, 2)}
                </pre>
              </div>
            </div>
          ) : (
            <>
              {/* 左侧：支持父子三态级联勾选的分类树 */}
              <nav
                aria-label="插件分类勾选树"
                className="hidden w-60 shrink-0 flex-col border-r border-border/70 bg-muted/25 sm:flex"
              >
                <div className="flex items-center justify-between border-b border-border/60 px-3.5 py-2.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    勾选安装类目
                  </span>
                  <button
                    type="button"
                    onClick={handleToggleAll}
                    className="text-[11px] font-medium text-primary hover:underline"
                  >
                    {rootCheckState === 'checked' ? '清空' : '全选'}
                  </button>
                </div>

                <div className="flex-1 space-y-0.5 overflow-y-auto p-2.5">
                  <div
                    className={cn(
                      'flex items-center justify-between rounded-lg px-2 py-1.5 text-xs transition-colors',
                      activeCategoryId === 'all'
                        ? 'bg-primary text-primary-foreground font-medium'
                        : 'text-foreground hover:bg-muted',
                    )}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <TriStateCheckbox
                        state={rootCheckState}
                        disabled={totalSitesCount === 0}
                        ariaLabel="全选或取消全选全部站点"
                        onChange={handleToggleAll}
                      />
                      <button
                        type="button"
                        onClick={() => handleSelectBrowseCategory('all')}
                        className="truncate text-left font-medium"
                      >
                        全部站点
                      </button>
                    </div>
                    <span className="ml-2 shrink-0 text-[11px] tabular-nums opacity-85">
                      {rootCheckState === 'indeterminate'
                        ? `${selectedSitesCount}/${totalSitesCount}`
                        : totalSitesCount}
                    </span>
                  </div>

                  <div className="my-1.5 border-t border-border/60" />

                  {manifest && renderCategoryTree(manifest.categories)}
                </div>
              </nav>

              {/* 右侧：站点明细列表 */}
              <div ref={listScrollRef} className="flex-1 overflow-y-auto px-4 py-3.5 sm:px-5">
                <div className="mb-3 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="truncate tabular-nums">
                    当前视图 <strong className="text-foreground">{filteredSites.length}</strong> 个站点
                    {searchQuery && `（搜索：“${searchQuery}”）`}
                  </span>

                  {filteredSites.length > 0 && (
                    <button
                      type="button"
                      onClick={handleToggleFilteredSites}
                      className="shrink-0 font-medium text-primary hover:underline"
                    >
                      {filteredSelectionState.allChecked ? '取消本页已选' : '勾选本页全部'}
                    </button>
                  )}
                </div>

                {filteredSites.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border py-14 text-center">
                    <p className="text-sm font-medium text-foreground">未找到匹配的站点</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      尝试更换关键词，或切换到「全部站点」查看
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('')
                        setActiveCategoryId('all')
                      }}
                      className="mt-4 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
                    >
                      重置筛选条件
                    </button>
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {filteredSites.map((site) => {
                      const isSelected = selectedSiteIds.has(site.id)
                      return (
                        <li
                          key={`${site.categoryId}-${site.id}`}
                          onClick={() => handleToggleSite(site.id)}
                          className={cn(
                            'group flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-all',
                            isSelected
                              ? 'border-primary/35 bg-card hover:border-primary/60'
                              : 'border-border/50 bg-muted/25 opacity-65 hover:opacity-100',
                          )}
                        >
                          <div className="pt-2">
                            <TriStateCheckbox
                              state={isSelected ? 'checked' : 'unchecked'}
                              ariaLabel={`选择站点 ${site.name}`}
                              onChange={() => handleToggleSite(site.id)}
                            />
                          </div>

                          <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/60 bg-background p-1">
                            <SiteFavicon
                              title={site.name}
                              url={site.url}
                              icon={site.icon}
                              className="h-full w-full object-contain"
                            />
                          </span>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="truncate text-[13px] font-semibold text-foreground">
                                  {site.name}
                                </span>
                                <span className="hidden shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground sm:inline">
                                  {site.categoryName}
                                </span>
                              </div>

                              <a
                                href={safeHref(site.url)}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={`访问 ${site.name}`}
                                onClick={(e) => e.stopPropagation()}
                                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            </div>

                            {site.description && (
                              <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                                {site.description}
                              </p>
                            )}

                            <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                              <span className="truncate font-mono">{site.domain}</span>
                            </div>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>

        {/* 3. 吸底实时统计与按需安装操作栏 */}
        <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-border/70 bg-muted/35 px-5 py-3.5 sm:px-6">
          <div className="min-w-0">
            {hasSiteTree ? (
              <>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                  <span className="text-muted-foreground">已选</span>
                  <span
                    className={cn(
                      'font-bold tabular-nums',
                      selectedSitesCount === 0
                        ? 'text-destructive-text'
                        : isPartialSelection
                          ? 'text-primary'
                          : 'text-foreground',
                    )}
                  >
                    {selectedSitesCount} / {totalSitesCount}
                  </span>
                  <span className="text-muted-foreground">个站点</span>
                  <span className="text-border">·</span>
                  <span className="text-muted-foreground tabular-nums">
                    {selectedCategoryIds.length} 个类目
                  </span>
                  {isPartialSelection && (
                    <button
                      type="button"
                      onClick={() => setSelectedSiteIds(new Set(allUniqueSiteIds))}
                      className="relative ml-1 text-[11px] font-medium text-primary underline underline-offset-2 after:absolute after:inset-x-0 after:-inset-y-3.5 after:content-['']"
                    >
                      恢复全选
                    </button>
                  )}
                </div>
                <p className="mt-0.5 hidden truncate text-[11px] text-muted-foreground sm:block">
                  {selectedSitesCount === 0
                    ? '请在左侧分类树或右侧清单中至少勾选 1 个站点'
                    : isPartialSelection
                      ? '仅导入所选子集至工作台，随时可在「已安装管家」管理'
                      : '安装后将合并至你的导航工作台，随时可在「已安装管家」卸载'}
                </p>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                安装后立即生效，随时可在「已安装管家」卸载或回滚
              </p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="relative inline-flex h-9 items-center rounded-xl border border-border bg-background px-3.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground after:absolute after:inset-x-0 after:-inset-y-1 after:content-['']"
            >
              关闭
            </button>

            {plugin.installed && !isPartialSelection ? (
              <button
                type="button"
                disabled
                className="relative inline-flex h-9 items-center gap-1.5 rounded-xl border border-success/30 bg-success/10 px-4 text-xs font-semibold text-success-foreground after:absolute after:inset-x-0 after:-inset-y-1 after:content-['']"
              >
                <Check className="h-4 w-4" />
                <span>已安装至工作台</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={installing || !canInstall}
                onClick={handleConfirmInstall}
                className="relative inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground shadow-xs transition-all hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 after:absolute after:inset-x-0 after:-inset-y-1 after:content-['']"
              >
                {installing ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>导入中…</span>
                  </>
                ) : hasSiteTree && selectedSitesCount === 0 ? (
                  <span>请至少选 1 个站点</span>
                ) : isPartialSelection ? (
                  <>
                    <Download className="h-3.5 w-3.5" />
                    <span className="tabular-nums">安装所选 ({selectedSitesCount})</span>
                  </>
                ) : (
                  <>
                    <Download className="h-3.5 w-3.5" />
                    <span className="tabular-nums">
                      {hasSiteTree ? `一键安装全部 (${totalSitesCount})` : '一键安装插件'}
                    </span>
                  </>
                )}
              </button>
            )}
          </div>
        </footer>
      </aside>
    </div>
  )
}
