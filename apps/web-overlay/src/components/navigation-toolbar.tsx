'use client'

/**
 * 首页顶部工具栏（融合升级 2026-11-24）：
 *   1. 三合一唯一融合搜索窗（全站检索 × AI 找站 × 找相似）；
 *   2. 效率三合一入口（📅 今日与效率：今日专注/简报/考试/接力 + 桌面微件 + 极客微工具）；
 *   3. 探索矩阵升级为分组 2 列网格大菜单（零超长滚动，与侧栏唯一收口）；
 *   4. 外观与阅读聚合浮层（🎨 深浅主题 / 字号 / 高对比 / 长辈模式 / 密度），移动端保留一键 AA 字号与 DIY 排版。
 */
import { memo, useEffect, useState, type ReactNode } from 'react'
import Link from 'next/link'
import { Button } from '@/registry/new-york/ui/button'
import { HomeFilterDropdown } from '@/components/home-filter-dropdown'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/new-york/ui/dropdown-menu'
import {
  HelpCircle,
  MonitorPlay,
  Send,
  Flame,
  Tags,
  Wrench,
  Menu,
  X,
  Network,
  Upload,
  Cpu,
  LayoutGrid,
  Layers,
  Compass,
  Store,
  CheckSquare,
  ListChecks,
  Sparkles,
  User,
  Clapperboard,
  Newspaper,
  GraduationCap,
  Palette,
  CalendarDays,
  Puzzle,
  SlidersHorizontal,
  Sun,
  Moon,
  Radar,
  Search,
} from 'lucide-react'
import { useTheme } from '@/components/theme-provider'
import { GithubIcon } from '@/components/icons'
import dynamic from 'next/dynamic'
import type { SiteConfig } from '@/types/site'
import { FontSizeToggle } from '@/components/font-size-toggle'
import { useInitialViewMode } from '@/components/initial-view-mode-context'
import { getCardDisplayModeMeta } from '@/lib/modular/card-display-modes'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { trackDiyEvent } from '@/lib/diy-telemetry'
import { summarizeSelection } from '@/lib/selection'

/**
 * 带 Tooltip 的图标按钮包装（顶栏收敛 2026-11-21）：用 Radix Tooltip 而不是裸 title，
 * title 有约 1s 系统延迟、键盘聚焦不显示。快捷键提示精简为「（M）」短写法。
 */
function IconTip({
  label,
  children,
  side = 'bottom',
}: {
  label: string
  children: ReactNode
  side?: 'top' | 'bottom'
}) {
  "use memo"
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side} sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

const SearchPalette = dynamic(
  () => import('@/components/search-palette').then((m) => m.SearchPalette),
  {
    ssr: false,
    loading: () => (
      <div
        className="flex h-10 items-center gap-2 rounded-xl border border-border-strong bg-background/90 pl-3 pr-2 shadow-xs"
        aria-busy="true"
      >
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">正在加载搜索面板…</span>
      </div>
    ),
  }
)

// 懒加载搜索面板：首屏只渲染占位按钮，聚焦或点击后才挂载真实搜索框
function LazySearchPalette({
  siteConfig,
  placeholder,
  onOpenDiscoveryDialog,
}: {
  siteConfig: SiteConfig
  placeholder: string
  onOpenDiscoveryDialog?: (mode?: 'ai' | 'similar', initialQuery?: string) => void
}) {
  "use memo"
  const [mounted, setMounted] = useState(false)
  const [discoveryMode, setDiscoveryMode] = useState<'ai' | 'similar'>()

  useEffect(() => {
    // 聚焦搜索事件到达时按事件详情切发现模式并挂载搜索框
    const onFocusSearch = (event: Event) => {
      const detail = (event as CustomEvent<{ ai?: boolean; similar?: boolean }>).detail
      setDiscoveryMode(detail?.similar ? 'similar' : detail?.ai ? 'ai' : undefined)
      setMounted(true)
    }
    window.addEventListener('navhub:focus-search', onFocusSearch)
    return () => window.removeEventListener('navhub:focus-search', onFocusSearch)
  }, [])

  if (mounted) {
    return (
      <SearchPalette
        siteConfig={siteConfig}
        placeholder={placeholder}
        onOpenDiscoveryDialog={onOpenDiscoveryDialog}
        autoFocus
        initialDiscoveryMode={discoveryMode}
      />
    )
  }

  return (
    <button
      type="button"
      onClick={() => setMounted(true)}
      className="flex h-10 w-full items-center gap-2 rounded-xl border border-border-strong bg-background/90 pl-3 pr-2 text-left shadow-xs transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
      aria-label={placeholder}
    >
      <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{placeholder}</span>
      <span className="hidden shrink-0 items-center gap-1.5 text-[11px] font-semibold text-muted-foreground sm:inline-flex">
        <span className="inline-flex h-6 items-center gap-0.5 rounded-full px-1.5">
          <Sparkles className="h-3 w-3" aria-hidden="true" />
          <span>AI</span>
        </span>
        <span className="inline-flex h-6 items-center gap-0.5 rounded-full px-1.5">
          <Radar className="h-3 w-3" aria-hidden="true" />
          <span>相似</span>
        </span>
      </span>
    </button>
  )
}

// 动态加载网址展示模式切换器组件（只在需要时拉 chunk）
const loadSiteDisplayModeSwitcher = () =>
  import('@/components/site-display-mode-switcher').then((m) => m.SiteDisplayModeSwitcher)
const SiteDisplayModeSwitcher = dynamic(loadSiteDisplayModeSwitcher, { ssr: false })

// 懒加载展示模式切换器：首屏只渲染触发按钮，点开才拉 chunk
function LazySiteDisplayModeSwitcher() {
  "use memo"
  const initialViewMode = useInitialViewMode()
  const currentMeta = getCardDisplayModeMeta(initialViewMode)
  const [requested, setRequested] = useState(false)
  const [ready, setReady] = useState(false)

  // 点开切换器：首次点击才加载组件 chunk，加载失败允许重试
  const open = () => {
    if (requested) return
    setRequested(true)
    void loadSiteDisplayModeSwitcher().then(
      () => setReady(true),
      () => setRequested(false),
    )
  }

  if (ready) return <SiteDisplayModeSwitcher defaultOpen />

  return (
    <Button
      type="button"
      variant="ghost"
      data-testid="site-display-mode-trigger"
      aria-label={`切换网址展示模式，当前为${currentMeta.name}`}
      aria-expanded={false}
      aria-haspopup="dialog"
      aria-busy={requested}
      onClick={open}
      className="relative flex h-11 w-11 flex-col items-center justify-center gap-0.5 rounded-lg px-0 text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground sm:w-auto sm:flex-row sm:gap-1.5 sm:px-2.5 md:w-11 md:px-0 xl:w-auto xl:px-2.5"
    >
      <LayoutGrid className="h-4 w-4 shrink-0" />
      <span className="whitespace-nowrap text-[10px] leading-none sm:text-xs sm:font-medium">
        <span className="sm:hidden">展示</span>
        <span className="hidden sm:inline md:hidden">{currentMeta.shortName}</span>
        <span className="hidden xl:inline">{currentMeta.shortLabel}</span>
      </span>
    </Button>
  )
}

// 动态加载外观快捷设置弹窗组件（只在需要时拉 chunk）
const loadAppearanceQuickPopover = () =>
  import('@/components/appearance-quick-popover').then((m) => m.AppearanceQuickPopover)
const AppearanceQuickPopover = dynamic(loadAppearanceQuickPopover, { ssr: false })

// 懒加载外观快捷弹窗：首屏只渲染调色板按钮，点开才拉 chunk
function LazyAppearanceQuickPopover({
  onOpenAppearanceGuide,
}: {
  onOpenAppearanceGuide?: () => void
}) {
  "use memo"
  const [requested, setRequested] = useState(false)
  const [ready, setReady] = useState(false)

  // 点开外观弹窗：首次点击才加载组件 chunk，加载失败允许重试
  const open = () => {
    if (requested) return
    setRequested(true)
    void loadAppearanceQuickPopover().then(
      () => setReady(true),
      () => setRequested(false),
    )
  }

  if (ready) {
    return (
      <AppearanceQuickPopover
        defaultOpen
        onOpenAppearanceGuide={onOpenAppearanceGuide}
      />
    )
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className="h-11 w-11 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors"
      title="外观与阅读设置（深浅主题 / 字号 / 高对比 / 长辈模式 / 密度）"
      aria-label="打开外观与阅读设置"
      aria-busy={requested}
      onClick={open}
    >
      <Palette className="h-4 w-4" />
    </Button>
  )
}

interface NavigationToolbarProps {
  siteConfig: SiteConfig
  onToggleSidebar: () => void
  isSidebarOpen: boolean
  onOpenTools: () => void
  onOpenShortcuts: () => void
  selectionMode: boolean
  selectedIds: string[]
  visibleSiteCount: number
  onToggleSelectMode: () => void
  onSelectAllVisible: () => void
  todayBadge?: {
    todayCount: number
    urgentCount: number
    countdownLabel: string | null
  }
  pinnedWidgetCount?: number
  onOpenTodayCenter?: () => void
  onOpenWidgetBox?: () => void
  onOpenAppearanceGuide?: () => void
  onToggleDiyLayout?: () => void
  onPrefetchDiyChunks?: () => void
  isEditingLayout?: boolean
  onOpenAiFinder?: (mode?: 'ai' | 'similar', initialQuery?: string) => void
  unreadNotifications?: number
  /** 嵌入分类聚焦下拉抽屉时去掉 sticky，由外层抽屉承接定位与底色 */
  embedded?: boolean
  /** 当前聚焦的分类/子分类名称：动态融入全局搜索占位词，消除分类条第二个放大镜 */
  focusedCategoryTitle?: string | null
}

/**
 * 移动端顶栏品牌短名（与 sidebar.tsx 同口径）：去掉「网址」「大全」等长尾后缀，
 * 避免 390px 顶栏把「山羊胡网址导航大全」截成「山羊胡网...」。
 */
function shortToolbarBrandName(full?: string): string {
  const name = (full || '').trim()
  if (!name) return '山羊胡导航'
  if (name.length <= 6) return name
  const trimmed = name.replace(/网址/g, '').replace(/大全/g, '').trim()
  if (!trimmed) return name
  return trimmed.length > 6 ? trimmed.slice(0, 6) : trimmed
}

// P0-2：包 memo——父组件回调已全部 useCallback 化，浅比较才能生效。
export const NavigationToolbar = memo(function NavigationToolbar({
  siteConfig,
  onToggleSidebar,
  isSidebarOpen,
  onOpenTools,
  onOpenShortcuts,
  selectionMode,
  selectedIds,
  visibleSiteCount,
  onToggleSelectMode,
  onSelectAllVisible,
  todayBadge,
  pinnedWidgetCount = 0,
  onOpenTodayCenter,
  onOpenWidgetBox,
  onOpenAppearanceGuide,
  onToggleDiyLayout,
  onPrefetchDiyChunks,
  isEditingLayout = false,
  onOpenAiFinder,
  embedded = false,
  focusedCategoryTitle = null,
}: NavigationToolbarProps) {
  "use memo"
  const searchPlaceholder = focusedCategoryTitle
    ? `在「${focusedCategoryTitle}」中搜索，或按 Tab 搜全站…`
    : '搜索站点、标签或拼音…'
  const hasTodayAlert = Boolean(todayBadge && (todayBadge.urgentCount > 0 || todayBadge.todayCount > 0))
  const { resolvedTheme, setTheme } = useTheme()
  // 移动端顶栏（2026-12-04 修订 P0-6）：<640 时搜索收为 40×40 图标钮，点开后搜索框占满整行
  // （工具钮暂时让位）。工具行在移动端独占第二行（见下方宽度账）——P0-6 的单行横滑
  // 在 390px 下把字号/外观/DIY 三钮顶出视口（右缘 412/458/504），被 responsive-matrix
  // 与 toolbar-360-overflow 两道真机守卫判红；独占一行后 7×44+6×2=320 ≤ 336（360 档）全可见。
  // 搜索面板本体始终挂载（CSS 显隐），'/' 快捷键与聚焦事件监听不因收起而丢失。
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false)
  // 2026-12-05：外部聚焦请求（⌘K /「/」/ 引导「试试搜索」）须同步展开移动搜索行。
  // 此前 focus-search 只让面板挂载并 focus()，但 <640 搜索容器是 hidden sm:block，
  // 输入框挂在 display:none 祖先里不可见且聚焦无效——窄视口键盘用户静默失灵
  // （search mobile-narrow 6 条两轮同败）。桌面端 mobileSearchOpen 只影响 max-sm
  // 类名与 sm:hidden 品牌字，恒展开无副作用。
  useEffect(() => {
    const onFocusSearch = () => setMobileSearchOpen(true)
    window.addEventListener('navhub:focus-search', onFocusSearch)
    return () => window.removeEventListener('navhub:focus-search', onFocusSearch)
  }, [])
  useEffect(() => {
    if (!mobileSearchOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileSearchOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobileSearchOpen])
  const openMobileSearch = () => {
    setMobileSearchOpen(true)
    // 面板是懒加载块：展开后连发两次聚焦事件（立即 + 350ms 后），覆盖 chunk 未就绪的一帧；
    // 面板就绪后用户点输入框同样可聚焦，事件只是把键盘一步到位。
    const focus = () => window.dispatchEvent(new CustomEvent('navhub:focus-search'))
    requestAnimationFrame(focus)
    window.setTimeout(focus, 350)
  }
  return (
    <TooltipProvider>
    <header
      className={cn(
        embedded
          ? "relative bg-transparent px-3 sm:px-6 md:px-8 border-b border-border/40"
          : "sticky top-0 bg-background/85 dark:bg-background/80 backdrop-blur-md z-30 px-3 sm:px-6 pt-[max(env(safe-area-inset-top,0px),0px)] border-b border-border/40 shadow-2xs"
      )}
    >
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-2 gap-y-1 py-1 sm:h-auto sm:min-h-14 sm:gap-x-3 sm:gap-y-1 sm:py-1 lg:h-14 lg:flex-nowrap lg:py-0">
        <div
          className={cn(
            'flex items-center gap-1.5 transition-all duration-300 ease-out',
            mobileSearchOpen
              ? 'min-w-0 flex-1 sm:min-w-[260px] sm:max-w-[880px]'
              : 'shrink-0 sm:flex-1 sm:min-w-[260px] sm:max-w-[880px]',
          )}
        >
          {/* 移动端品牌（侧栏品牌 h1 在抽屉里，390 首屏显示完整短名不截断） */}
          {!mobileSearchOpen ? (
            <span
              title={siteConfig.basic.title || '山羊胡导航'}
              className="max-w-[120px] truncate text-sm font-bold tracking-tight text-foreground sm:hidden"
            >
              {shortToolbarBrandName(siteConfig.basic.title)}
            </span>
          ) : null}
          {/* 移动端搜索图标钮：40×40，点开 Spotlight 搜索行（P0-6） */}
          {!mobileSearchOpen ? (
            <button
              type="button"
              onClick={openMobileSearch}
              aria-label="打开搜索"
              aria-expanded={false}
              className="inline-flex h-10 w-10 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded-xl border border-border-strong bg-background text-muted-foreground transition-colors hover:text-foreground sm:hidden cursor-pointer"
            >
              <Search className="h-4.5 w-4.5" aria-hidden />
            </button>
          ) : null}
          <div className={cn('min-w-0 flex-1', mobileSearchOpen ? 'block' : 'hidden sm:block')}>
            {/* 山羊胡三合一融合检索引擎（全站检索 × AI 找站 × 找相似；聚焦单分类时动态透出分类作用域） */}
            <LazySearchPalette
              siteConfig={siteConfig}
              placeholder={searchPlaceholder}
              onOpenDiscoveryDialog={onOpenAiFinder}
            />
          </div>
          {mobileSearchOpen ? (
            <button
              type="button"
              onClick={() => setMobileSearchOpen(false)}
              aria-label="收起搜索"
              aria-expanded={true}
              className="inline-flex h-10 w-10 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-colors hover:text-foreground sm:hidden cursor-pointer"
            >
              <X className="h-4.5 w-4.5" aria-hidden />
            </button>
          ) : null}
          {/* 网址展示风格自由切换（7 大主流模式）：移动端搜索展开时让位给搜索框 */}
          <span className={cn(mobileSearchOpen && 'max-sm:hidden')}>
            <LazySiteDisplayModeSwitcher />
          </span>
          {/* 极简统一筛选下拉（网络直连 + 开源免费/免登录/原生中文合一）：md+ 顶栏常驻，移动端收敛在胶囊行避免 360px 顶栏溢出 */}
          <HomeFilterDropdown className="hidden md:inline-flex" />
        </div>

        {/* 右侧工具组（2026-11-24 融合瘦身）：
            360px/390px 移动端工具行独占一行，7 个 44px 按钮（今日 / 探索 / 热榜 / 字号 / 外观 / DIY 排版 / 菜单），
            7×44 + 6×2 = 320px ≤ 336px（360 档内容宽），全可见零溢出；桌面端仅保留 7 组核心控台。 */}
        <div
          className={cn(
            'max-sm:w-full sm:shrink-0',
            mobileSearchOpen && 'max-sm:hidden',
          )}
        >
        <div
          data-testid="nav-toolbar-actions"
          className={cn(
            // 移动端工具行独占一行右对齐（2026-12-04）：P0-6 同行横滑把字号/外观/DIY
            // 顶出 390 视口（实测右缘 412/458/504），responsive-matrix 与
            // toolbar-360-overflow 双双判红；独占一行后行宽 320 ≤ 336（360 档），
            // 7 钮全在视口内、44px 触控目标不变。sm 起恢复 shrink-0 右对齐可换行。
            'flex items-center justify-end max-sm:flex-nowrap sm:flex-wrap',
          )}
        >
          <div data-testid="toolbar-button-row" className="shrink-0 flex items-center gap-0.5 sm:gap-1.5">
            {/* 📅 效率三合一入口（今日中心 + 桌面小组件盒 + 极客微工具箱统一收纳） */}
            {onOpenTodayCenter ? (
              <Button
                type="button"
                variant="ghost"
                onClick={onOpenTodayCenter}
                className="relative flex h-11 w-11 flex-col items-center justify-center gap-0.5 rounded-lg px-0 text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors min-[1536px]:w-auto min-[1536px]:flex-row min-[1536px]:gap-1.5 min-[1536px]:px-2.5"
                title={
                  todayBadge?.countdownLabel
                    ? `今日与效率中心（${todayBadge.countdownLabel} · 含桌面微件与微工具 T）`
                    : '今日与效率中心：专注、简报、考试、桌面微件与极客微工具 (T)'
                }
                aria-label="打开今日中心小窗"
              >
                <CalendarDays className="h-4 w-4 shrink-0" />
                <span className="hidden whitespace-nowrap text-[10px] leading-none sm:text-xs min-[1536px]:inline">
                  {todayBadge && todayBadge.todayCount > 0 ? `今日 ${todayBadge.todayCount} 项` : '今日效率'}
                </span>
                {hasTodayAlert ? (
                  <span
                    aria-hidden="true"
                    className={
                      todayBadge && todayBadge.urgentCount > 0
                        ? 'absolute right-2 top-2 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-background'
                        : 'absolute right-2 top-2 h-2 w-2 rounded-full bg-primary ring-2 ring-background'
                    }
                  />
                ) : pinnedWidgetCount > 0 ? (
                  <span
                    aria-hidden="true"
                    className="absolute right-2 top-2 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-background"
                  />
                ) : null}
              </Button>
            ) : null}

            {/* 🧭 探索矩阵（2 列分组网格大菜单，与侧栏唯一收口，零超长滚动） */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-11 w-11 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors"
                  title="探索矩阵与全站导航"
                  aria-label="探索矩阵与导航工具箱"
                >
                  <Compass className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-[min(460px,calc(100vw-1.5rem))] p-2.5 bg-popover text-popover-foreground border border-border shadow-2xl ring-1 ring-black/5 dark:ring-white/10"
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {/* 左列：发现与认知 */}
                  <div className="space-y-0.5">
                    <DropdownMenuLabel className="text-[11px] text-muted-foreground font-semibold px-2 py-1">
                      发现与认知矩阵
                    </DropdownMenuLabel>
                    <DropdownMenuItem asChild>
                      <Link href="/similar" prefetch={false} className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Radar className="h-4 w-4 text-primary shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">相似网站发现</span>
                          <span className="truncate text-[11px] text-muted-foreground">输入网址秒查 5 维平替</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/hot" prefetch={false} className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Flame className="h-4 w-4 text-pinned shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">热度趋势榜</span>
                          <span className="truncate text-[11px] text-muted-foreground">全站高频与新品趋势</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/graph" prefetch={false} className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Network className="h-4 w-4 text-pink-500 shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">技术生态图谱</span>
                          <span className="truncate text-[11px] text-muted-foreground">架构选型与平替网络</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/algorithms" prefetch={false} className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Cpu className="h-4 w-4 text-cyan-500 shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">前沿算法实验室</span>
                          <span className="truncate text-[11px] text-muted-foreground">LinUCB / 双曲 / E2EE</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/collections" prefetch={false} className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Layers className="h-4 w-4 text-violet-500 shrink-0" />
                        <span className="font-medium text-foreground">精选专题合集</span>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/tags" prefetch={false} className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Tags className="h-4 w-4 text-indigo-500 shrink-0" />
                        <span className="font-medium text-foreground">全景标签云</span>
                      </Link>
                    </DropdownMenuItem>
                  </div>

                  {/* 右列：每日回访与生态 */}
                  <div className="space-y-0.5 sm:border-l sm:border-border/50 sm:pl-2">
                    <DropdownMenuLabel className="text-[11px] text-muted-foreground font-semibold px-2 py-1">
                      每日回访与社区生态
                    </DropdownMenuLabel>
                    <DropdownMenuItem asChild>
                      <Link href="/drama" prefetch={false} className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Clapperboard className="h-4 w-4 text-rose-500 shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">短剧专区</span>
                          <span className="truncate text-[11px] text-muted-foreground">热门短剧与追剧清单</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/brief" prefetch={false} className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Newspaper className="h-4 w-4 text-sky-500 shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">每日简报</span>
                          <span className="truncate text-[11px] text-muted-foreground">全网热点一页读完</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/exam" prefetch={false} className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <GraduationCap className="h-4 w-4 text-violet-500 shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">考试日历</span>
                          <span className="truncate text-[11px] text-muted-foreground">备考节点与倒计时</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/marketplace" prefetch={false} className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Store className="h-4 w-4 text-rose-500 shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">插件市场</span>
                          <span className="truncate text-[11px] text-muted-foreground">社区网址包与扩展</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/custom" prefetch={false} className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <LayoutGrid className="h-4 w-4 text-emerald-500 shrink-0" />
                        <span className="font-medium text-foreground">模块化工作台</span>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/videos" prefetch={false} className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <MonitorPlay className="h-4 w-4 text-blue-500 shrink-0" />
                        <span className="font-medium text-foreground">视频教程导航</span>
                      </Link>
                    </DropdownMenuItem>
                  </div>
                </div>

                <DropdownMenuSeparator className="my-2" />

                {/* 底部快捷动作区（工具 / 书签 / 投稿 / 移动端专属项） */}
                <div className="grid grid-cols-2 gap-1">
                  <DropdownMenuItem onClick={() => onOpenTools()} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                    <Wrench className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                    <span className="font-medium text-foreground truncate">微工具箱 (T)</span>
                  </DropdownMenuItem>
                  {onOpenWidgetBox ? (
                    <DropdownMenuItem onClick={() => onOpenWidgetBox()} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                      <Puzzle className="h-3.5 w-3.5 text-violet-500 shrink-0" />
                      <span className="font-medium text-foreground truncate">桌面小组件盒</span>
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => onOpenShortcuts()} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                    <HelpCircle className="h-3.5 w-3.5 text-sky-500 shrink-0" />
                    <span className="font-medium text-foreground truncate">快捷键指南 (?)</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/import" prefetch={false} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                      <Upload className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                      <span className="font-medium text-foreground truncate">导入浏览器书签</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/submit" prefetch={false} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                      <Send className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                      <span className="font-medium text-foreground truncate">投稿收录网站</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/preferences" prefetch={false} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                      <Sparkles className="h-3.5 w-3.5 text-violet-500 shrink-0" />
                      <span className="font-medium text-foreground truncate">个性化偏好</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => onToggleSelectMode()} aria-pressed={selectionMode} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent min-[1440px]:hidden">
                    <CheckSquare className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="font-medium text-foreground truncate">多选模式 (M)</span>
                  </DropdownMenuItem>
                  {onToggleDiyLayout ? (
                    <DropdownMenuItem onClick={() => onToggleDiyLayout()} className="hidden md:flex lg:hidden items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                      <SlidersHorizontal className="h-3.5 w-3.5 text-primary shrink-0" />
                      <span className="font-medium text-foreground truncate">DIY 排版（桌面端体验更佳）</span>
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent sm:hidden">
                    {resolvedTheme === 'dark' ? (
                      <Moon className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                    ) : (
                      <Sun className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                    )}
                    <span className="font-medium text-foreground truncate">切换深色 / 浅色</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link
                      href="https://github.com/tianyaxiang/NavSphere"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent"
                    >
                      <GithubIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                      <span className="font-medium text-foreground truncate">GitHub 开源仓库</span>
                    </Link>
                  </DropdownMenuItem>
                </div>
              </DropdownMenuContent>
            </DropdownMenu>

            {/* 🔥 热榜直达（M-02）：首屏/顶栏可见入口。原入口只在探索下拉与页脚——
                首页 2 个 /hot 链接其一 0×0、其一在约 57k px 页底，首屏无“热榜”字样；
                手机底部 tab 按 mobile-touch-targets 锁死不放热榜，故入口放顶栏。
                宽度账：移动端行内 7×44 + 6×2 = 320px ≤ 336px（360px 档），仍在预算内。 */}
            <Button
              asChild
              variant="ghost"
              className="relative flex h-11 w-11 flex-col items-center justify-center gap-0.5 rounded-lg px-0 text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors min-[1440px]:w-auto min-[1440px]:flex-row min-[1440px]:gap-1.5 min-[1440px]:px-2.5"
              title="热榜：全站高频与新品趋势"
              aria-label="热榜"
            >
              <Link href="/hot">
                <Flame className="h-4 w-4 shrink-0 text-amber-500" aria-hidden />
                <span className="text-center text-[10px] leading-none whitespace-nowrap tracking-tight sm:hidden min-[1440px]:inline min-[1440px]:text-xs min-[1440px]:tracking-normal">
                  热榜
                </span>
              </Link>
            </Button>

            <Button
              asChild
              variant="ghost"
              size="icon"
              className="h-11 w-11 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 hidden md:inline-flex"
            >
              <Link href="/me" title="用户中心" aria-label="用户中心">
                <User className="h-4 w-4" />
              </Link>
            </Button>

            {/* 多选模式（Priority+ P2：宽屏 >=1440px 常驻，13 寸本与平板端收纳进「更多工具」下拉菜单） */}
            <IconTip label={selectionMode ? '退出多选模式（M）' : '多选模式：批量导出 / 复制 / 置顶（M）'}>
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  'relative h-11 w-11 rounded-lg transition-colors hidden min-[1440px]:inline-flex',
                  selectionMode
                    ? 'text-primary bg-primary/10'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted/60',
                )}
                onClick={onToggleSelectMode}
                aria-pressed={selectionMode}
                aria-label="多选模式"
              >
                <CheckSquare className="h-4 w-4" />
                {selectionMode && selectedIds.length > 0 && (
                  <span className="absolute -right-0.5 -top-0.5 min-w-4 h-4 px-1 rounded-full bg-primary text-primary-foreground text-xs leading-4 font-mono">
                    {selectedIds.length}
                  </span>
                )}
              </Button>
            </IconTip>

            {selectionMode && (
              <Button
                variant="ghost"
                size="sm"
                className="hidden h-9 w-auto gap-1.5 rounded-lg px-2 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground sm:inline-flex"
                onClick={onSelectAllVisible}
                title={summarizeSelection(selectedIds, visibleSiteCount) + '（点击全选当前可见站点）'}
              >
                <ListChecks className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">{summarizeSelection(selectedIds, visibleSiteCount)}</span>
              </Button>
            )}

            <div className="h-4 w-px bg-border/60 mx-1 hidden lg:block" />

            {/* 移动端 <sm 保留独立一键 AA 字号放大（A13 长辈刚需）；桌面端收敛进右侧「外观与阅读」浮层 */}
            <div className="inline-flex sm:hidden">
              <FontSizeToggle />
            </div>

            {/* 🎨 外观与阅读紧凑聚合浮层（整合字号 / 高对比 / 深浅主题 / 长辈模式 / 卡片密度） */}
            <LazyAppearanceQuickPopover onOpenAppearanceGuide={onOpenAppearanceGuide} />

            {/* DIY 排版一键直达开关（点击即进入/退出自由画布编辑态，悬停预热编辑包，无需再进二级弹窗找开关） */}
            {(onToggleDiyLayout || onOpenAppearanceGuide) ? (
              <Button
                type="button"
                variant={isEditingLayout ? 'default' : 'ghost'}
                data-testid="diy-toggle-btn"
                aria-pressed={isEditingLayout}
                onMouseEnter={onPrefetchDiyChunks}
                onFocus={onPrefetchDiyChunks}
                onClick={() => {
                  if (onToggleDiyLayout) {
                    if (!isEditingLayout) trackDiyEvent('diy_open_click')
                    onToggleDiyLayout()
                  } else if (onOpenAppearanceGuide) {
                    trackDiyEvent('diy_appearance_click')
                    onOpenAppearanceGuide()
                  }
                }}
                className={cn(
                  'relative flex h-11 w-11 flex-col items-center justify-center gap-0.5 rounded-lg px-0 transition-colors sm:w-auto sm:flex-row sm:gap-1.5 sm:px-2.5 md:hidden lg:inline-flex',
                  isEditingLayout
                    ? 'bg-primary text-primary-foreground hover:bg-primary/90 shadow-xs font-semibold'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted/60',
                )}
                title={isEditingLayout ? '退出 DIY 排版编辑模式 (Esc / Ctrl+E)' : '一键进入 DIY 自由排版工坊 (Ctrl+E)'}
                aria-label={isEditingLayout ? '退出 DIY 排版编辑模式' : 'DIY 排版：进入自由排版工坊'}
              >
                <SlidersHorizontal className="h-4 w-4 shrink-0" />
                <span className="text-center text-[10px] leading-none whitespace-nowrap tracking-tight sm:text-xs sm:tracking-normal">
                  {isEditingLayout ? '退出 DIY' : 'DIY 排版'}
                </span>
              </Button>
            ) : null}

            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 rounded-lg lg:hidden text-muted-foreground hover:text-foreground max-sm:order-first"
              onClick={() => onToggleSidebar()}
              title="打开菜单"
              aria-label="打开菜单"
              aria-expanded={isSidebarOpen}
              aria-controls="mobile-nav-drawer"
            >
              <Menu className="h-4 w-4" />
            </Button>
          </div>
        </div>
        </div>
      </div>
    </header>
    </TooltipProvider>
  )
})
