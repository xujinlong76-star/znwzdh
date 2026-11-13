'use client'

/**
 * 已安装插件管家中心 (/marketplace/installed)
 *
 * 核心功能：
 * 1. 全形态分类聚合：支持按全部、主题、搜索引擎包、网址包、工作台预设、组合包分类速览；
 * 2. 多主题一键切换器：展示浅/深调色板与双模支持状态，即时水合/激活切换或恢复系统默认主题；
 * 3. 搜索引擎直达总览与试搜台：展示 !前缀并支持直接输入关键词测试跳转；
 * 4. 批量运维工作台：一键全部升级、多选批量卸载（可访问 AlertDialog）、导出已装清单与一键打包为组合包。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { safeWindowOpen } from '@/lib/safe-url'
import { Container } from '@/components/ui/container'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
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
import {
  fetchInstalledPlugins,
  uninstallPlugin,
  installPlugin,
  fetchPluginDetail,
  type HubPluginInstalledItem,
} from '@/lib/navhub-api'
import { getIdentity } from '@/lib/identity'
import {
  getActiveTheme,
  isThemeSuspended,
  setActiveTheme,
  resetTheme,
  type ActiveThemeConfig,
} from '@/lib/plugins/theme-runtime'
import {
  getAllSearchEngines,
  matchSearchShortcut,
  registerSearchPackEngines,
  unregisterSearchPackEngines,
  type InstalledSearchEngine,
} from '@/lib/plugins/search-pack-runtime'
import {
  comparePluginVersions,
  type SearchPackPayload,
  type ThemePayload,
} from '@/lib/plugins/plugin-manifest'
import {
  ArrowLeft,
  Boxes,
  Check,
  Download,
  ExternalLink,
  FolderKanban,
  LayoutDashboard,
  Loader2,
  PackageCheck,
  Palette,
  RefreshCw,
  Search,
  Sparkles,
  Store,
  Trash2,
} from 'lucide-react'

type KindTab = 'all' | 'theme' | 'search-pack' | 'site-pack' | 'workspace-preset' | 'bundle'

function swatchStyleColor(tokenVal: string): string {
  return tokenVal.startsWith('#') || tokenVal.includes('(') ? tokenVal : `hsl(${tokenVal})`
}

export default function InstalledPluginsPage() {
  const router = useRouter()
  const [items, setItems] = useState<HubPluginInstalledItem[]>([])
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<KindTab>('all')
  const [activeThemeState, setActiveThemeState] = useState<ActiveThemeConfig | null>(null)
  const [themeSuspended, setThemeSuspended] = useState(false)
  const [searchEngines, setSearchEngines] = useState<InstalledSearchEngine[]>([])
  const [testSearchQuery, setTestSearchQuery] = useState('')
  const [upgradingSlug, setUpgradingSlug] = useState<string | null>(null)
  const [upgradingAll, setUpgradingAll] = useState(false)
  const [uninstallingSlug, setUninstallingSlug] = useState<string | null>(null)
  const [selectedSlugs, setSelectedSlugs] = useState<string[]>([])
  const [uninstallQueue, setUninstallQueue] = useState<HubPluginInstalledItem[]>([])
  const [removeSitesOnUninstall, setRemoveSitesOnUninstall] = useState(false)
  const [batchUninstalling, setBatchUninstalling] = useState(false)
  const [actionMessage, setActionMessage] = useState<string | null>(null)

  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const identity = getIdentity()
      const res = await fetchInstalledPlugins(identity)
      const list = res.items as HubPluginInstalledItem[]
      setItems(list)
      setSelectedSlugs((prev) => prev.filter((s) => list.some((i) => i.slug === s)))
      setActiveThemeState(getActiveTheme())
      setThemeSuspended(isThemeSuspended())
      setSearchEngines(getAllSearchEngines())
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadData()

    const onThemeChange = () => {
      setActiveThemeState(getActiveTheme())
      setThemeSuspended(isThemeSuspended())
    }
    const onSearchChange = () => setSearchEngines(getAllSearchEngines())
    window.addEventListener('navhub_theme_changed', onThemeChange)
    window.addEventListener('navhub_search_engines_changed', onSearchChange)
    return () => {
      window.removeEventListener('navhub_theme_changed', onThemeChange)
      window.removeEventListener('navhub_search_engines_changed', onSearchChange)
    }
  }, [loadData])

  const handleActivateTheme = async (item: HubPluginInstalledItem) => {
    try {
      let payload = item.manifest?.payload as Partial<ThemePayload> | undefined
      if (!payload) {
        const detail = await fetchPluginDetail(item.slug)
        payload = detail?.plugin?.manifest?.payload as Partial<ThemePayload> | undefined
      }
      if (!payload) {
        setActionMessage('无法激活主题：未能加载清单配置')
        return
      }
      setActiveTheme({
        slug: item.slug,
        name: item.name,
        tokens: payload.tokens,
        tokensDark: payload.tokensDark,
        accent: payload.accent,
      })
      setActiveThemeState(getActiveTheme())
      setThemeSuspended(isThemeSuspended())
      // 深色模式下无 tokensDark 的主题只保存不注入：别谎称已启用，明说暂停、回浅色自动恢复
      setActionMessage(
        isThemeSuspended()
          ? `已保存主题「${item.name}」，深色模式下暂停，回到浅色自动恢复`
          : `已成功启用主题「${item.name}」`
      )
      setTimeout(() => setActionMessage(null), 3500)
    } catch (err) {
      setActionMessage(`主题应用失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleResetTheme = () => {
    resetTheme()
    setActiveThemeState(null)
    setThemeSuspended(false)
    setActionMessage('已恢复系统默认主题')
    setTimeout(() => setActionMessage(null), 3000)
  }

  const upgradeOneItem = async (item: HubPluginInstalledItem) => {
    const wasActiveTheme = item.kind === 'theme' && activeThemeState?.slug === item.slug
    await installPlugin(item.slug)

    if (wasActiveTheme) {
      const detail = await fetchPluginDetail(item.slug)
      const payload = detail?.plugin?.manifest?.payload as Partial<ThemePayload> | undefined
      if (payload) {
        setActiveTheme({
          slug: item.slug,
          name: detail?.plugin?.name || item.name,
          tokens: payload.tokens,
          tokensDark: payload.tokensDark,
          accent: payload.accent,
        })
        setActiveThemeState(getActiveTheme())
        setThemeSuspended(isThemeSuspended())
      }
    }

    if (item.kind === 'search-pack') {
      const detail = await fetchPluginDetail(item.slug)
      const payload = detail?.plugin?.manifest?.payload as Partial<SearchPackPayload> | undefined
      if (payload?.engines) registerSearchPackEngines(item.slug, payload.engines)
    }
  }

  const handleUpgrade = async (item: HubPluginInstalledItem) => {
    setUpgradingSlug(item.slug)
    try {
      await upgradeOneItem(item)
      setActionMessage(`插件「${item.name}」已成功升级至 v${item.version}`)
      await loadData()
      setTimeout(() => setActionMessage(null), 3000)
    } catch (err) {
      setActionMessage(`升级失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setUpgradingSlug(null)
    }
  }

  const openUninstallDialog = (targets: HubPluginInstalledItem[]) => {
    setRemoveSitesOnUninstall(targets.some((t) => t.kind === 'site-pack'))
    setUninstallQueue(targets)
  }

  const handleConfirmUninstall = async () => {
    if (uninstallQueue.length === 0) return
    const queue = [...uninstallQueue]
    setBatchUninstalling(true)
    if (queue.length === 1) setUninstallingSlug(queue[0].slug)
    try {
      let successCount = 0
      const failedNames: string[] = []
      for (const item of queue) {
        try {
          await uninstallPlugin(
            item.slug,
            undefined,
            item.kind === 'site-pack' ? removeSitesOnUninstall : false,
          )
          if (item.kind === 'theme' && activeThemeState?.slug === item.slug) {
            resetTheme()
          }
          if (item.kind === 'search-pack') {
            unregisterSearchPackEngines(item.slug)
          }
          successCount += 1
        } catch {
          failedNames.push(item.name)
        }
      }
      setUninstallQueue([])
      setSelectedSlugs((prev) => prev.filter((s) => !queue.some((q) => q.slug === s)))
      if (failedNames.length === 0) {
        setActionMessage(
          successCount === 1
            ? `已成功卸载插件「${queue[0].name}」`
            : `已批量卸载 ${successCount} 个插件并清理运行时状态`
        )
      } else {
        setActionMessage(`已卸载 ${successCount} 个，以下卸载失败：${failedNames.join('、')}`)
      }
      await loadData()
      setTimeout(() => setActionMessage(null), 4000)
    } finally {
      setBatchUninstalling(false)
      setUninstallingSlug(null)
    }
  }

  const hasUpdate = (item: HubPluginInstalledItem) =>
    Boolean(
      item.hasUpdate ||
        (item.version &&
          item.installedVersion &&
          comparePluginVersions(item.version, item.installedVersion) > 0),
    )

  const updatableItems = items.filter(hasUpdate)
  const updateCount = updatableItems.length

  const handleUpgradeAll = async () => {
    if (updatableItems.length === 0) return
    setUpgradingAll(true)
    let upgraded = 0
    const failed: string[] = []
    try {
      for (const item of updatableItems) {
        try {
          await upgradeOneItem(item)
          upgraded += 1
        } catch {
          failed.push(item.name)
        }
      }
      setActionMessage(
        failed.length === 0
          ? `已一键升级全部 ${upgraded} 个插件至最新版本`
          : `已升级 ${upgraded} 个，失败：${failed.join('、')}`
      )
      await loadData()
      setTimeout(() => setActionMessage(null), 4000)
    } finally {
      setUpgradingAll(false)
    }
  }

  const handleRunSearchShortcutTest = () => {
    const raw = testSearchQuery.trim()
    if (!raw) return
    const fallback = searchEngines[0]?.prefix ?? '!gh'
    const normalized = raw.startsWith('!') ? raw : `${fallback} ${raw}`
    const matched = matchSearchShortcut(normalized, searchEngines)
    if (!matched.matched || !matched.directUrl) {
      setActionMessage('未匹配到已安装的 !前缀 引擎，请检查前缀拼写（如 !gh react）')
      setTimeout(() => setActionMessage(null), 3500)
      return
    }
    const opened = safeWindowOpen(matched.directUrl)
    if (!opened) {
      setActionMessage('目标搜索链接不符合安全策略，已拦截打开')
    }
  }

  const handleExportInstalledSnapshot = () => {
    const snapshot = {
      exportedAt: new Date().toISOString(),
      total: items.length,
      plugins: items.map((item) => ({
        slug: item.slug,
        name: item.name,
        kind: item.kind,
        installedVersion: item.installedVersion,
        latestVersion: item.version,
      })),
    }
    const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `navhub-installed-plugins-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
    setActionMessage(`已导出 ${items.length} 个已安装插件清单快照`)
    setTimeout(() => setActionMessage(null), 3000)
  }

  const selectedItems = useMemo(
    () => items.filter((i) => selectedSlugs.includes(i.slug)),
    [items, selectedSlugs],
  )

  const handlePackageBundle = () => {
    const source = (selectedItems.length > 0 ? selectedItems : items).filter(
      (i) => i.kind !== 'bundle',
    )
    if (source.length === 0) {
      setActionMessage('请至少选择或安装 1 个非组合包插件后再打包为组合包')
      return
    }
    const slugs = source.slice(0, 12).map((i) => i.slug).join(',')
    router.push(`/marketplace/publish?kind=bundle&items=${encodeURIComponent(slugs)}`)
  }

  const toggleSelectSlug = (slug: string) => {
    setSelectedSlugs((prev) =>
      prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug],
    )
  }

  // 有更新的插件置顶，其余保持后端顺序
  const filteredItems = items
    .filter((item) => activeTab === 'all' || item.kind === activeTab)
    .sort((a, b) => Number(hasUpdate(b)) - Number(hasUpdate(a)))

  const themeItems = items.filter((i) => i.kind === 'theme')

  return (
    <Container as="main" id="main-content">
      <div className="py-6 sm:py-10 space-y-6">
        {/* 顶部展板 */}
        <div className="relative overflow-hidden rounded-2xl border border-border/70 glass-surface market-hero p-4 sm:p-7 shadow-xs">
          <div className="flex items-center gap-2 mb-3">
            <Link
              href="/marketplace"
              className="inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors px-2.5 py-1 rounded-md bg-background/60 hover:bg-background border border-border/60"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>返回市场</span>
            </Link>
            <span className="text-border">/</span>
            <span className="text-xs text-primary font-medium flex items-center gap-1">
              <PackageCheck className="w-3.5 h-3.5" />
              已安装管家
            </span>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-foreground">
                已安装插件管家
              </h1>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1.5 leading-relaxed max-w-2xl">
                管理当前设备与账号已安装的所有扩展。支持浅/深双模主题切换、快捷前缀直达试搜、批量升级卸载及组合包打包。
              </p>
              {updateCount > 0 && (
                <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-2">
                  有 {updateCount} 个插件可升级，已置顶显示。
                </p>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {updateCount > 0 && (
                <Button
                  size="sm"
                  disabled={upgradingAll}
                  onClick={() => void handleUpgradeAll()}
                  className="h-8 gap-1.5 text-xs"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${upgradingAll ? 'animate-spin' : ''}`} />
                  一键全部升级 ({updateCount})
                </Button>
              )}
              {items.length > 0 && (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handlePackageBundle}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    打包为组合包
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleExportInstalledSnapshot}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <Download className="w-3.5 h-3.5" />
                    导出清单
                  </Button>
                </>
              )}
              <Button asChild size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
                <Link href="/marketplace">
                  <Store className="w-3.5 h-3.5" />
                  浏览插件市场
                </Link>
              </Button>
            </div>
          </div>
        </div>

        {/* 提示消息 */}
        {actionMessage && (
          <div
            role="status"
            aria-live="polite"
            className="p-3 text-sm rounded-lg border border-primary/30 bg-primary/10 text-primary flex items-center justify-between animate-in fade-in"
          >
            <span>{actionMessage}</span>
            <button
              type="button"
              onClick={() => setActionMessage(null)}
              className="text-xs opacity-70 hover:opacity-100"
            >
              关闭
            </button>
          </div>
        )}

        {/* 主题快速切换中心（仅当安装了主题插件时展示） */}
        {themeItems.length > 0 && (
          <div className="p-5 rounded-2xl border border-border/70 bg-card/60 backdrop-blur-xs space-y-4 shadow-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Palette className="w-4 h-4 text-primary" />
                <h2 className="text-base font-semibold text-foreground">主题调色板与外观切换器</h2>
              </div>
              {activeThemeState && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={handleResetTheme}
                  className="h-7 text-xs text-muted-foreground hover:text-foreground"
                >
                  恢复系统默认主题
                </Button>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              {themeItems.map((theme) => {
                const isActive = activeThemeState?.slug === theme.slug
                const lightColors = theme.summary?.palettePreview ?? []
                const darkColors = theme.summary?.paletteDarkPreview ?? []
                return (
                  <div
                    key={theme.slug}
                    className={`p-3.5 rounded-xl border transition-all flex items-center justify-between gap-3 ${
                      isActive
                        ? 'border-primary bg-primary/10 shadow-xs'
                        : 'border-border/60 bg-background/50 hover:border-border'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold truncate text-foreground">
                          {theme.name}
                        </span>
                        {isActive && !themeSuspended && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded font-bold bg-primary text-primary-foreground leading-none">
                            生效中
                          </span>
                        )}
                        {isActive && themeSuspended && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded font-bold bg-muted text-muted-foreground leading-none">
                            深色模式已暂停
                          </span>
                        )}
                        {theme.summary?.hasDarkTokens && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/10 text-violet-700 dark:text-violet-300 leading-none">
                            深浅双模
                          </span>
                        )}
                      </div>
                      {(lightColors.length > 0 || darkColors.length > 0) ? (
                        <div className="flex items-center gap-1 pt-0.5">
                          {lightColors.slice(0, 5).map((c, idx) => (
                            <span
                              key={`l-${idx}`}
                              className="w-3 h-3 rounded-full border border-black/15 dark:border-white/20"
                              style={{ backgroundColor: swatchStyleColor(c) }}
                            />
                          ))}
                          {darkColors.length > 0 && (
                            <>
                              <span className="text-[10px] text-muted-foreground px-0.5">/</span>
                              {darkColors.slice(0, 3).map((c, idx) => (
                                <span
                                  key={`d-${idx}`}
                                  className="w-3 h-3 rounded-full border border-black/25 dark:border-white/25"
                                  style={{ backgroundColor: swatchStyleColor(c) }}
                                />
                              ))}
                            </>
                          )}
                        </div>
                      ) : (
                        <p className="text-xs text-muted-foreground truncate">
                          {theme.description}
                        </p>
                      )}
                    </div>
                    {isActive ? (
                      <span className="shrink-0 text-primary p-1" aria-label="当前生效主题">
                        <Check className="w-4 h-4" />
                      </span>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => void handleActivateTheme(theme)}
                        className="h-7 text-xs shrink-0"
                      >
                        启用
                      </Button>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* 搜索引擎快捷前缀速查与实时试搜面板 */}
        {searchEngines.length > 0 && (
          <div className="p-5 rounded-2xl border border-border/70 bg-card/60 backdrop-blur-xs space-y-3 shadow-xs">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Search className="w-4 h-4 text-primary" />
                <h2 className="text-base font-semibold text-foreground">已启用的主搜索框快捷直达引擎</h2>
              </div>
              <span className="text-xs text-muted-foreground">输入「!前缀 关键词」实时测试直达跳转</span>
            </div>

            <div className="flex items-center gap-2">
              <Input
                value={testSearchQuery}
                onChange={(e) => setTestSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleRunSearchShortcutTest()
                }}
                placeholder={`试一下：${searchEngines[0]?.prefix ?? '!gh'} navhub`}
                aria-label="测试搜索包直达语法"
                className="h-8 text-xs font-mono"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleRunSearchShortcutTest}
                className="h-8 text-xs shrink-0 gap-1"
              >
                <Search className="w-3.5 h-3.5" />
                试搜
              </Button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2">
              {searchEngines.map((eng) => (
                <button
                  type="button"
                  key={eng.prefix}
                  onClick={() => safeWindowOpen(eng.searchUrl.replace('{q}', ''))}
                  className="p-2.5 rounded-lg border border-border/60 bg-background/60 hover:bg-muted/70 hover:border-primary/40 cursor-pointer transition-all flex flex-col gap-1 group text-left"
                  title={`${eng.description ?? eng.name} (点击直达)`}
                >
                  <div className="flex items-center justify-between w-full">
                    <span className="font-mono text-xs font-bold px-1.5 py-0.5 rounded bg-primary/10 text-primary group-hover:bg-primary group-hover:text-primary-foreground transition-colors">
                      {eng.prefix}
                    </span>
                    <ExternalLink className="w-3 h-3 text-muted-foreground opacity-40 group-hover:opacity-100" />
                  </div>
                  <span className="text-xs font-medium text-foreground truncate mt-1">
                    {eng.name}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 分类标签栏 + 批量操作条 */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border/60 pb-2">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar touch-pan-x">
            {(
              [
                { key: 'all', label: `全部 (${items.length})` },
                { key: 'site-pack', label: '网址包', icon: FolderKanban },
                { key: 'theme', label: '主题', icon: Palette },
                { key: 'search-pack', label: '搜索引擎包', icon: Search },
                { key: 'bundle', label: '组合包', icon: Boxes },
                { key: 'workspace-preset', label: '工作台', icon: LayoutDashboard },
              ] as const
            ).map((tab) => {
              const isSelected = activeTab === tab.key
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                    isSelected
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                  }`}
                >
                  {'icon' in tab && <tab.icon className="w-3.5 h-3.5" />}
                  {tab.label}
                </button>
              )
            })}
          </div>

          {selectedItems.length > 0 && (
            <div className="flex items-center gap-2 shrink-0 text-xs">
              <span className="text-muted-foreground">已选 {selectedItems.length} 项</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handlePackageBundle}
                className="h-7 text-xs gap-1"
              >
                <Boxes className="w-3 h-3" />
                打包所选
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                onClick={() => openUninstallDialog(selectedItems)}
                className="h-7 text-xs gap-1"
              >
                <Trash2 className="w-3 h-3" />
                批量卸载
              </Button>
              <button
                type="button"
                onClick={() => setSelectedSlugs([])}
                className="text-muted-foreground hover:text-foreground underline underline-offset-2"
              >
                取消选择
              </button>
            </div>
          )}
        </div>

        {/* 已安装列表渲染 */}
        {loading ? (
          <div className="py-16 text-center text-sm text-muted-foreground">
            <Loader2 className="w-5 h-5 animate-spin mx-auto mb-3" />
            正在加载已安装插件清单…
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="py-14 text-center border border-dashed border-border/70 rounded-2xl space-y-3">
            <PackageCheck className="w-8 h-8 mx-auto text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              {activeTab === 'all'
                ? '你尚未安装任何插件，前往市场一键开启'
                : '当前分类下没有已安装的插件'}
            </p>
            <Button asChild size="sm" variant="outline">
              <Link href="/marketplace">探索插件市场</Link>
            </Button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredItems.map((item) => {
              const itemHasUpdate = hasUpdate(item)
              const isUpgrading = upgradingSlug === item.slug
              const isUninstalling = uninstallingSlug === item.slug
              const checked = selectedSlugs.includes(item.slug)

              return (
                <div
                  key={item.id}
                  className={`p-4 rounded-xl border bg-card/80 backdrop-blur-xs flex flex-col justify-between shadow-xs transition-all space-y-3 ${
                    checked ? 'border-primary ring-1 ring-primary/30' : 'border-border/70 hover:border-border'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSelectSlug(item.slug)}
                          aria-label={`选择插件 ${item.name}`}
                          className="mt-1 rounded border-border shrink-0"
                        />
                        {item.icon ? (
                          <span className="text-2xl shrink-0">{item.icon}</span>
                        ) : (
                          <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center font-bold shrink-0">
                            {item.name.slice(0, 1)}
                          </div>
                        )}
                        <div className="min-w-0">
                          <Link
                            href={`/marketplace/${encodeURIComponent(item.slug)}`}
                            className="text-sm font-semibold text-foreground hover:text-primary transition-colors truncate block"
                          >
                            {item.name}
                          </Link>
                          <span className="text-[11px] text-muted-foreground">
                            已安装 v{item.installedVersion}
                            {itemHasUpdate && (
                              <span className="ml-1.5 text-amber-600 dark:text-amber-400 font-medium">
                                · 最新 v{item.version}
                              </span>
                            )}
                          </span>
                        </div>
                      </div>
                      <span className="text-[10px] px-1.5 py-0.5 rounded uppercase font-mono font-bold bg-muted text-muted-foreground shrink-0">
                        {item.kind}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                      {item.description}
                    </p>
                  </div>

                  <div className="pt-2 border-t border-border/50 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      {itemHasUpdate && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={isUpgrading || upgradingAll}
                          onClick={() => void handleUpgrade(item)}
                          className="h-7 text-xs gap-1 border-amber-500/40 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10"
                        >
                          <RefreshCw className={`w-3 h-3 ${isUpgrading ? 'animate-spin' : ''}`} />
                          升级至 v{item.version}
                        </Button>
                      )}
                      <Button asChild size="sm" variant="ghost" className="h-7 text-xs">
                        <Link href={`/marketplace/${encodeURIComponent(item.slug)}`}>
                          查看详情
                        </Link>
                      </Button>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={isUninstalling || batchUninstalling}
                      onClick={() => openUninstallDialog([item])}
                      className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive-text hover:bg-destructive/15"
                      title="卸载此插件"
                      aria-label={`卸载插件 ${item.name}`}
                    >
                      {isUninstalling ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <AlertDialog
        open={uninstallQueue.length > 0}
        onOpenChange={(open) => {
          if (!open && !batchUninstalling) setUninstallQueue([])
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {uninstallQueue.length === 1
                ? `确认卸载插件「${uninstallQueue[0]?.name}」？`
                : `确认批量卸载选中的 ${uninstallQueue.length} 个插件？`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              卸载后会移除插件安装记录与关联的快捷引擎/生效主题状态，可随时回到插件市场重新安装。
            </AlertDialogDescription>
          </AlertDialogHeader>

          {uninstallQueue.some((t) => t.kind === 'site-pack') && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground py-1 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={removeSitesOnUninstall}
                onChange={(e) => setRemoveSitesOnUninstall(e.target.checked)}
                className="rounded border-border"
              />
              <span>同时清理网址包导入的站点（软删除，可在回收站找回）</span>
            </label>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={batchUninstalling}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={batchUninstalling}
              onClick={() => void handleConfirmUninstall()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {batchUninstalling ? '正在卸载…' : '确认卸载'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Container>
  )
}
