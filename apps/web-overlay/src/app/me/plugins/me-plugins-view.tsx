'use client'

/**
 * 「插件中心」：把用户域下的已安装 / 已星标 / 我发布与快捷管理入口收拢到统一工作台。
 *
 * 数据口径：
 * - 概览计数与身份四态复用 `useMeOverview()`；失败必须显式落 error + 重试，绝不伪造 0；
 * - 详情工作台读取 `fetchMePlugins`（已装 + 星标）与 `fetchMyPlugins`（我发布的），
 *   匿名态无缝兼容公开匿名接口，失败同样显式展示可重试错误卡。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { Container } from '@/components/ui/container'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Footer } from '@/components/footer'
import { useToast } from '@/components/ui/use-toast'
import { CenterPageHeader } from '@/components/user-center/center-page-header'
import { AnonymousHintInline } from '@/components/user-center/anonymous-hint'
import { SectionState } from '@/components/user-center/section-state'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/registry/new-york/ui/alert-dialog'
import { useMeOverview } from '@/hooks/use-me-overview'
import { getIdentity } from '@/lib/identity'
import { safeHref, safeWindowOpen } from '@/lib/safe-url'
import {
  fetchMePlugins,
  fetchMyPlugins,
  installPlugin,
  unstarPlugin,
  uninstallPlugin,
  type HubMePluginInstalledItem,
  type HubMePluginStarredItem,
  type HubPluginItem,
} from '@/lib/navhub-api'
import { pluginDetailHref } from '@/lib/plugins/detail-href'
import {
  getActiveTheme,
  isThemeSuspended,
  resetTheme,
  setActiveTheme,
  type ActiveThemeConfig,
} from '@/lib/plugins/theme-runtime'
import {
  matchSearchShortcut,
  registerSearchPackEngines,
  unregisterSearchPackEngines,
  type InstalledSearchEngine,
} from '@/lib/plugins/search-pack-runtime'
import type { SearchPackPayload, ThemePayload } from '@/lib/plugins/plugin-manifest'
import {
  ArrowRight,
  ArrowUpCircle,
  CheckCircle2,
  ExternalLink,
  LayoutGrid,
  Loader2,
  Package,
  PackageCheck,
  Palette,
  Search,
  Send,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react'

type ActiveTab = 'installed' | 'starred' | 'authored'

const KIND_LABELS: Record<string, string> = {
  'site-pack': '网址包',
  'workspace-preset': '工作台预设',
  theme: '主题配色',
  'search-pack': '搜索包',
  bundle: '组合包',
}

const STATUS_BADGE: Record<string, { label: string; className: string }> = {
  published: {
    label: '已上架',
    className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  },
  pending: {
    label: '审核中',
    className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/40',
  },
  rejected: {
    label: '已退回',
    className: 'bg-destructive/15 text-destructive-text border-destructive/30',
  },
  delisted: {
    label: '已下架',
    className: 'bg-muted text-muted-foreground border-border',
  },
  quarantined: {
    label: '已隔离',
    className: 'bg-destructive/15 text-destructive-text border-destructive/30',
  },
}

export function MePluginsView() {
  const { toast } = useToast()
  const { state, overview, error, reload } = useMeOverview()
  const identity = useMemo(() => getIdentity(), [])

  const [activeTab, setActiveTab] = useState<ActiveTab>('installed')
  const [kindFilter, setKindFilter] = useState<string>('all')
  const [installedItems, setInstalledItems] = useState<HubMePluginInstalledItem[]>([])
  const [starredItems, setStarredItems] = useState<HubMePluginStarredItem[]>([])
  const [authoredItems, setAuthoredItems] = useState<HubPluginItem[]>([])
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  const [activeTheme, setActiveThemeState] = useState<ActiveThemeConfig | null>(null)
  const [themeSuspended, setThemeSuspended] = useState(false)
  const [busySlug, setBusySlug] = useState<string | null>(null)
  const [searchQueries, setSearchQueries] = useState<Record<string, string>>({})

  const [uninstallTarget, setUninstallTarget] = useState<HubMePluginInstalledItem | null>(null)
  const [removeSites, setRemoveSites] = useState(false)

  const syncThemeState = useCallback(() => {
    setActiveThemeState(getActiveTheme())
    setThemeSuspended(isThemeSuspended())
  }, [])

  useEffect(() => {
    syncThemeState()
    const onThemeChange = () => syncThemeState()
    window.addEventListener('navhub_theme_changed', onThemeChange)
    return () => window.removeEventListener('navhub_theme_changed', onThemeChange)
  }, [syncThemeState])

  const loadWorkspace = useCallback(async () => {
    if (state !== 'ready' && state !== 'anonymous') return
    setDetailLoading(true)
    setDetailError(null)
    try {
      const [mePlugins, mineRes] = await Promise.all([
        fetchMePlugins({ anonymous: state === 'anonymous' }),
        fetchMyPlugins({ identity: identity || undefined }),
      ])
      setInstalledItems(mePlugins.installed)
      setStarredItems(mePlugins.starred)
      setAuthoredItems(mineRes.items)
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : '插件明细加载失败，请稍后重试')
    } finally {
      setDetailLoading(false)
    }
  }, [identity, state])

  useEffect(() => {
    void loadWorkspace()
  }, [loadWorkspace])

  const handleToggleTheme = (item: HubMePluginInstalledItem) => {
    if (activeTheme?.slug === item.slug) {
      resetTheme()
      syncThemeState()
      toast({ title: '已恢复系统默认主题', description: `已停用「${item.name}」` })
      return
    }
    const payload = (item.manifest?.payload ?? {}) as Partial<ThemePayload>
    setActiveTheme({
      slug: item.slug,
      name: item.name,
      tokens: payload.tokens,
      tokensDark: payload.tokensDark,
      accent: payload.accent,
    })
    syncThemeState()
    const suspendedNow = isThemeSuspended()
    toast({
      title: suspendedNow ? `已保存主题「${item.name}」` : `已启用主题「${item.name}」`,
      description: suspendedNow
        ? '该主题未提供深色模式专属配色，深色模式下暂停、回到浅色自动恢复'
        : '主题色彩配置已即时应用到当前工作台',
    })
  }

  const handleUpgrade = async (item: HubMePluginInstalledItem) => {
    setBusySlug(item.slug)
    try {
      const res = (await installPlugin(item.slug, identity || undefined)) as unknown as {
        manifest?: { kind?: string; payload?: unknown }
      }
      if (item.kind === 'search-pack') {
        const payload = (res?.manifest?.payload ?? item.manifest?.payload) as Partial<SearchPackPayload> | undefined
        if (payload?.engines) registerSearchPackEngines(item.slug, payload.engines)
      }
      toast({ title: '升级成功', description: `「${item.name}」已更新至 v${item.latestVersion}` })
      await Promise.all([loadWorkspace(), reload()])
    } catch (err) {
      toast({
        title: '升级失败',
        description: err instanceof Error ? err.message : '请稍后重试',
        variant: 'destructive',
      })
    } finally {
      setBusySlug(null)
    }
  }

  const handleConfirmUninstall = async () => {
    if (!uninstallTarget) return
    const target = uninstallTarget
    setBusySlug(target.slug)
    try {
      await uninstallPlugin(
        target.slug,
        identity || undefined,
        target.kind === 'site-pack' ? removeSites : false,
      )
      if (target.kind === 'theme' && activeTheme?.slug === target.slug) {
        resetTheme()
        syncThemeState()
      }
      if (target.kind === 'search-pack') {
        unregisterSearchPackEngines(target.slug)
      }
      setUninstallTarget(null)
      setRemoveSites(false)
      toast({ title: '已卸载', description: `插件「${target.name}」已从当前工作台移除` })
      await Promise.all([loadWorkspace(), reload()])
    } catch (err) {
      toast({
        title: '卸载失败',
        description: err instanceof Error ? err.message : '请稍后重试',
        variant: 'destructive',
      })
    } finally {
      setBusySlug(null)
    }
  }

  const handleUnstar = async (item: HubMePluginStarredItem) => {
    if (!item.slug) return
    setBusySlug(item.slug)
    try {
      await unstarPlugin(item.slug, identity || undefined)
      setStarredItems((prev) => prev.filter((p) => p.pluginId !== item.pluginId))
      toast({ title: '已取消星标', description: `已取消关注「${item.name}」` })
      await reload()
    } catch (err) {
      toast({
        title: '操作失败',
        description: err instanceof Error ? err.message : '请稍后重试',
        variant: 'destructive',
      })
    } finally {
      setBusySlug(null)
    }
  }

  const handleSearchTest = (item: HubMePluginInstalledItem) => {
    const engines = ((item.manifest?.payload as Partial<SearchPackPayload> | undefined)?.engines ?? []).map(
      (e, idx): InstalledSearchEngine => ({
        id: `${item.slug}::${e.prefix}::${idx}`,
        name: e.name,
        prefix: e.prefix,
        searchUrl: e.searchUrl,
        description: e.description,
        icon: e.icon,
        pluginSlug: item.slug,
      }),
    )
    const fallbackPrefix = engines[0]?.prefix ?? item.summary?.enginePrefixes?.[0] ?? ''
    const rawInput = (searchQueries[item.slug] ?? '').trim()
    const query = rawInput.startsWith('!') ? rawInput : `${fallbackPrefix} ${rawInput || 'navhub'}`.trim()
    const matched = matchSearchShortcut(query, engines)
    if (!matched.matched || !matched.directUrl) {
      toast({ title: '无法解析检索前缀', description: '请输入如 !gh react 的直达检索格式', variant: 'destructive' })
      return
    }
    const win = safeWindowOpen(matched.directUrl)
    if (!win) {
      toast({ title: '目标地址被安全策略拦截', description: '仅允许打开 HTTPS/HTTP 安全检索地址', variant: 'destructive' })
    }
  }

  const counts = overview?.counts
  // 卡片语言与概览统计卡一致；发布入口指向真实插件发布向导 `/marketplace/publish`
  const cards: Array<{
    href: string
    title: string
    hint: string
    icon: typeof PackageCheck
    count: number | undefined
    chip: string
    cta?: string
  }> = [
    {
      href: '/marketplace/installed',
      title: '已安装插件',
      hint: '批量管理主题、搜索包与网址包',
      icon: PackageCheck,
      count: counts?.activePluginInstalls,
      chip: 'bg-violet-500/10 text-violet-700 dark:text-violet-300',
    },
    {
      href: '/marketplace/mine',
      title: '我发布的插件',
      hint: '版本发布、审理日志与升级历史',
      icon: Sparkles,
      count: counts?.authoredPlugins,
      chip: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    },
    {
      href: '/marketplace',
      title: '星标插件',
      hint: '在插件市场发现并关注更多扩展',
      icon: Star,
      count: counts?.pluginStars,
      chip: 'bg-amber-500/10 text-amber-700 dark:text-amber-300',
    },
    {
      href: '/marketplace/publish',
      title: '发布新插件',
      hint: '可视化制作或提交声明式插件清单',
      icon: Send,
      count: undefined,
      chip: 'bg-sky-500/10 text-sky-700 dark:text-sky-300',
      cta: '前往发布',
    },
  ]

  const filteredInstalled = useMemo(
    () =>
      kindFilter === 'all'
        ? installedItems
        : installedItems.filter((item) => item.kind === kindFilter),
    [installedItems, kindFilter],
  )

  return (
    <Container as="main" id="main-content" className="space-y-5 pb-8 pt-3 sm:space-y-6 sm:pb-10 sm:pt-4">
      <CenterPageHeader
        title="插件中心"
        icon={Package}
        eyebrow="扩展"
        back={{ href: '/me', label: '用户中心' }}
        description="统一管理已安装的主题、搜索包、网址包与星标收藏；升级、切换主题与直达试搜都在这里完成。"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline" size="sm" className="w-full text-xs sm:w-auto">
              <Link href="/marketplace/publish">发布插件</Link>
            </Button>
            <Button asChild variant="outline" size="sm" className="w-full text-xs sm:w-auto">
              <Link href="/marketplace">前往插件市场</Link>
            </Button>
          </div>
        }
      />

      {state === 'loading' && (
        <SectionState variant="loading" rows={4} rowClassName="h-28" loadingLabel="正在加载插件数据" />
      )}

      {state === 'error' && (
        <SectionState
          variant="error"
          title="插件数据暂时取不到"
          description={error ?? '这不代表你没有安装插件——恢复后计数会回来。'}
          onRetry={() => void reload()}
        />
      )}

      {(state === 'ready' || state === 'anonymous') && (
        <>
          {state === 'anonymous' && (
            <AnonymousHintInline>
              当前是匿名身份：插件安装记录保存在本机，登录后自动同步到云端。下方计数按 0 展示。
            </AnonymousHintInline>
          )}

          <section aria-label="插件入口" className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {cards.map(({ href, title, hint, icon: Icon, count, chip, ...rest }) => (
              <Link
                key={href}
                href={href}
                className="group flex flex-col justify-between gap-3 rounded-2xl border border-border/70 bg-card/60 p-4 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:bg-primary/5 hover:shadow-md dark:hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-5"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${chip}`}>
                      <Icon className="h-4 w-4" aria-hidden />
                    </span>
                    <span className="truncate text-sm font-medium">{title}</span>
                  </span>
                  <ArrowRight
                    className="h-4 w-4 shrink-0 text-border transition-all group-hover:translate-x-0.5 group-hover:text-primary"
                    aria-hidden
                  />
                </div>
                <p className="text-[11px] leading-relaxed text-muted-foreground">{hint}</p>
                {typeof count === 'number' ? (
                  <p className="text-2xl font-semibold leading-none tracking-tight tabular-nums">{count}</p>
                ) : (
                  <p className="text-xs font-medium text-primary">
                    {rest.cta}
                    <span aria-hidden className="ml-1 inline-block transition-transform group-hover:translate-x-0.5">→</span>
                  </p>
                )}
              </Link>
            ))}
          </section>

          {/* 交互式工作台区块：已安装 / 已星标 / 我发布 */}
          <section aria-label="插件工作台" className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-border/50 pb-3">
              <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="插件分组切换">
                {(
                  [
                    { id: 'installed', label: `已安装 (${installedItems.length})` },
                    { id: 'starred', label: `已星标 (${starredItems.length})` },
                    { id: 'authored', label: `我发布的 (${authoredItems.length})` },
                  ] as const
                ).map((tab) => {
                  const active = activeTab === tab.id
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setActiveTab(tab.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                        active
                          ? 'bg-primary text-primary-foreground shadow-xs'
                          : 'text-muted-foreground hover:text-foreground hover:bg-muted/60'
                      }`}
                    >
                      {tab.label}
                    </button>
                  )
                })}
              </div>

              {activeTab === 'installed' && (
                <div className="flex flex-wrap items-center gap-1">
                  {[
                    { id: 'all', label: '全部' },
                    { id: 'theme', label: '主题' },
                    { id: 'search-pack', label: '搜索包' },
                    { id: 'site-pack', label: '网址包' },
                    { id: 'workspace-preset', label: '工作台' },
                    { id: 'bundle', label: '组合包' },
                  ].map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setKindFilter(f.id)}
                      className={`px-2 py-1 rounded-md text-[11px] transition-colors ${
                        kindFilter === f.id
                          ? 'bg-secondary text-foreground font-medium'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {detailLoading && (
              <SectionState variant="loading" rows={2} rowClassName="h-24" loadingLabel="正在同步插件工作台数据" />
            )}

            {!detailLoading && detailError && (
              <SectionState
                variant="error"
                title="插件工作台暂未同步"
                description={detailError}
                onRetry={() => void loadWorkspace()}
              />
            )}

            {!detailLoading && !detailError && activeTab === 'installed' && (
              filteredInstalled.length === 0 ? (
                <div className="py-8 text-center space-y-2 text-xs text-muted-foreground">
                  <p>当前筛选下暂无已安装插件。</p>
                  <Button asChild size="sm" variant="outline" className="text-xs">
                    <Link href="/marketplace">浏览插件市场</Link>
                  </Button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {filteredInstalled.map((item) => {
                    const isActiveTheme = item.kind === 'theme' && activeTheme?.slug === item.slug
                    const themePayload = (item.manifest?.payload ?? {}) as Partial<ThemePayload>
                    const lightSwatches = item.summary?.palettePreview ?? []
                    const darkSwatches = item.summary?.paletteDarkPreview ?? []
                    const prefixes = item.summary?.enginePrefixes ?? []
                    return (
                      <div
                        key={item.pluginId}
                        className="rounded-xl border border-border/60 bg-background/70 p-4 flex flex-col justify-between gap-3"
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Link
                                  href={safeHref(pluginDetailHref(item.slug, 'published'), '/marketplace')}
                                  className="text-sm font-semibold hover:text-primary transition-colors truncate"
                                >
                                  {item.name}
                                </Link>
                                <Badge variant="outline" className="text-[10px]">
                                  {KIND_LABELS[item.kind] ?? item.kind}
                                </Badge>
                                <span className="text-[10px] font-mono text-muted-foreground">
                                  v{item.installedVersion}
                                </span>
                                {item.hasUpdate && (
                                  <Badge className="text-[10px] bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/40" variant="outline">
                                    可升级 → v{item.latestVersion}
                                  </Badge>
                                )}
                              </div>
                              {item.description && (
                                <p className="mt-1 text-xs text-muted-foreground line-clamp-2">{item.description}</p>
                              )}
                            </div>
                          </div>

                          {item.kind === 'theme' && (lightSwatches.length > 0 || darkSwatches.length > 0) && (
                            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                              {lightSwatches.length > 0 && (
                                <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                                  <span>浅色</span>
                                  {lightSwatches.map((hex, idx) => (
                                    <span
                                      key={idx}
                                      className="h-3.5 w-3.5 rounded-full border border-border/70"
                                      style={{ backgroundColor: hex }}
                                    />
                                  ))}
                                </span>
                              )}
                              {darkSwatches.length > 0 && (
                                <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                                  <span>深色</span>
                                  {darkSwatches.map((hex, idx) => (
                                    <span
                                      key={idx}
                                      className="h-3.5 w-3.5 rounded-full border border-border/70"
                                      style={{ backgroundColor: hex }}
                                    />
                                  ))}
                                </span>
                              )}
                              {themePayload.tokensDark && (
                                <Badge variant="outline" className="text-[10px]">
                                  支持深浅双模
                                </Badge>
                              )}
                              {isActiveTheme && themeSuspended && (
                                <Badge variant="outline" className="text-[10px] text-amber-700 dark:text-amber-300">
                                  深色模式下暂停
                                </Badge>
                              )}
                            </div>
                          )}

                          {item.kind === 'search-pack' && (
                            <div className="space-y-1.5 pt-0.5">
                              {prefixes.length > 0 && (
                                <div className="flex flex-wrap gap-1">
                                  {prefixes.map((prefix) => (
                                    <Badge key={prefix} variant="outline" className="font-mono text-[10px]">
                                      {prefix}
                                    </Badge>
                                  ))}
                                </div>
                              )}
                              <div className="flex items-center gap-1.5">
                                <Input
                                  value={searchQueries[item.slug] ?? ''}
                                  onChange={(e) =>
                                    setSearchQueries((prev) => ({ ...prev, [item.slug]: e.target.value }))
                                  }
                                  placeholder={`输入 ${prefixes[0] ?? '!gh'} 关键词 快速直达试搜`}
                                  aria-label={`使用 ${item.name} 快捷检索`}
                                  className="h-7 text-xs font-mono"
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleSearchTest(item)
                                  }}
                                />
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-7 px-2 text-xs shrink-0"
                                  onClick={() => handleSearchTest(item)}
                                >
                                  <Search className="h-3 w-3 mr-1" />
                                  试搜
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/40">
                          <Link
                            href={safeHref(pluginDetailHref(item.slug, 'published'), '/marketplace')}
                            className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-primary"
                          >
                            <span>查看详情</span>
                            <ExternalLink className="h-3 w-3" />
                          </Link>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {item.kind === 'theme' && (
                              <Button
                                type="button"
                                size="sm"
                                variant={isActiveTheme ? 'default' : 'outline'}
                                className="h-7 text-xs gap-1"
                                onClick={() => handleToggleTheme(item)}
                              >
                                {isActiveTheme ? (
                                  <>
                                    <CheckCircle2 className="h-3 w-3" />
                                    停用主题
                                  </>
                                ) : (
                                  <>
                                    <Palette className="h-3 w-3" />
                                    设为当前主题
                                  </>
                                )}
                              </Button>
                            )}

                            {item.hasUpdate && (
                              <Button
                                type="button"
                                size="sm"
                                variant="default"
                                disabled={busySlug === item.slug}
                                className="h-7 text-xs gap-1"
                                onClick={() => void handleUpgrade(item)}
                              >
                                {busySlug === item.slug ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <ArrowUpCircle className="h-3 w-3" />
                                )}
                                升级
                              </Button>
                            )}

                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={busySlug === item.slug}
                              className="h-7 text-xs text-destructive-text hover:text-destructive-text hover:bg-destructive/15 gap-1"
                              onClick={() => {
                                setRemoveSites(false)
                                setUninstallTarget(item)
                              }}
                            >
                              <Trash2 className="h-3 w-3" />
                              卸载
                            </Button>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )
            )}

            {!detailLoading && !detailError && activeTab === 'starred' && (
              starredItems.length === 0 ? (
                <div className="py-8 text-center space-y-2 text-xs text-muted-foreground">
                  <p>你还没有星标任何插件，逛逛市场把喜欢的加入收藏吧。</p>
                  <Button asChild size="sm" variant="outline" className="text-xs">
                    <Link href="/marketplace">发现优质插件</Link>
                  </Button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {starredItems.map((item) => (
                    <div
                      key={item.pluginId}
                      className="rounded-xl border border-border/60 bg-background/70 p-4 flex items-start justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Link
                            href={safeHref(item.slug ? pluginDetailHref(item.slug, 'published') : '/marketplace', '/marketplace')}
                            className="text-sm font-semibold hover:text-primary transition-colors truncate"
                          >
                            {item.name}
                          </Link>
                          {item.kind && (
                            <Badge variant="outline" className="text-[10px]">
                              {KIND_LABELS[item.kind] ?? item.kind}
                            </Badge>
                          )}
                          {item.version && (
                            <span className="text-[10px] font-mono text-muted-foreground">v{item.version}</span>
                          )}
                        </div>
                        {item.description && (
                          <p className="text-xs text-muted-foreground line-clamp-2">{item.description}</p>
                        )}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!item.slug || busySlug === item.slug}
                        className="h-7 text-xs shrink-0 gap-1"
                        onClick={() => void handleUnstar(item)}
                      >
                        <Star className="h-3 w-3 fill-amber-400 text-amber-500" />
                        取消星标
                      </Button>
                    </div>
                  ))}
                </div>
              )
            )}

            {!detailLoading && !detailError && activeTab === 'authored' && (
              authoredItems.length === 0 ? (
                <div className="py-8 text-center space-y-2 text-xs text-muted-foreground">
                  <p>你还没有公开发布过插件，可以去可视化创作向导一键打包发布。</p>
                  <Button asChild size="sm" variant="outline" className="text-xs">
                    <Link href="/marketplace/publish">立即创作并发布</Link>
                  </Button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {authoredItems.map((item) => {
                    const statusInfo = STATUS_BADGE[item.status] ?? {
                      label: item.status,
                      className: 'bg-muted text-muted-foreground border-border',
                    }
                    return (
                      <div
                        key={item.id}
                        className="rounded-xl border border-border/60 bg-background/70 p-4 flex items-start justify-between gap-3"
                      >
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Link
                              href={safeHref(pluginDetailHref(item.slug, item.status), '/marketplace/mine')}
                              className="text-sm font-semibold hover:text-primary transition-colors truncate"
                            >
                              {item.name}
                            </Link>
                            <Badge variant="outline" className={`text-[10px] ${statusInfo.className}`}>
                              {statusInfo.label}
                            </Badge>
                            <span className="text-[10px] font-mono text-muted-foreground">v{item.version}</span>
                          </div>
                          <p className="text-xs text-muted-foreground line-clamp-2">{item.description}</p>
                        </div>
                        <Button asChild size="sm" variant="outline" className="h-7 text-xs shrink-0">
                          <Link href="/marketplace/mine">版本管理</Link>
                        </Button>
                      </div>
                    )
                  })}
                </div>
              )
            )}
          </section>

          <section className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5">
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <LayoutGrid className="h-4 w-4 shrink-0 text-primary" aria-hidden />
              工作台与扩展
            </h2>
            <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
              首页模块化布局保存在你的金库（E2EE），换设备后可在工作台恢复。
            </p>
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Button asChild variant="outline" size="sm" className="w-full text-xs sm:w-auto">
                <Link href="/custom">模块化工作台</Link>
              </Button>
              <Button asChild variant="outline" size="sm" className="w-full text-xs sm:w-auto">
                <Link href="/preferences">偏好与 AI 配置</Link>
              </Button>
            </div>
          </section>
        </>
      )}

      <AlertDialog
        open={Boolean(uninstallTarget)}
        onOpenChange={(open) => {
          if (!open) setUninstallTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认卸载插件「{uninstallTarget?.name}」？</AlertDialogTitle>
            <AlertDialogDescription>
              卸载后可随时回到插件市场重新安装。
              {uninstallTarget?.kind === 'theme' && ' 若该主题当前处于激活状态，卸载将同步恢复默认配色。'}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {uninstallTarget?.kind === 'site-pack' && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground py-1 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={removeSites}
                onChange={(e) => setRemoveSites(e.target.checked)}
                className="rounded border-border"
              />
              <span>同时清理该网址包导入到我导航库中的站点（手工编辑保留的站点建议取消勾选）</span>
            </label>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void handleConfirmUninstall()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              确认卸载
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Footer />
    </Container>
  )
}
