'use client'

/**
 * 首页顶部工具栏（融合升级 2026-11-24）：
 *   1. 三合一唯一融合搜索窗（全站检索 × AI 找站 × 找相似）；
 *   2. 效率三合一入口（📅 今日与效率：今日专注/简报/接力 + 桌面微件 + 极客微工具）；
 *   3. 探索矩阵升级为分组 2 列网格大菜单（零超长滚动，与侧栏唯一收口）；
 *   4. 外观与阅读聚合浮层（🎨 深浅主题 / 字号 / 高对比 / 长辈模式 / 密度），移动端保留一键 AA 字号与 DIY 排版。
 */
import { memo, useEffect, useRef, useState } from 'react'
import { sanitizeBrandText } from '@/lib/brand'
import Link from 'next/link'
import { Button } from '@/registry/new-york/ui/button'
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
  LayoutGrid,
  Layers,
  MoreHorizontal,
  Store,
  CheckSquare,
  ListChecks,
  Sparkles,
  User,
  Clapperboard,
  Newspaper,
  Palette,
  CalendarDays,
  Puzzle,
  SlidersHorizontal,
  Sun,
  Moon,
  Radar,
  Search,
  Workflow,
} from 'lucide-react'
import { useTheme } from '@/components/theme-provider'
import { GithubIcon } from '@/components/icons'
import dynamic from 'next/dynamic'
import type { SiteConfig } from '@/types/site'
import { FontSizeToggle } from '@/components/font-size-toggle'
import { VisualStyleToggle } from '@/components/visual-style-toggle'
import { useInitialViewMode } from '@/components/initial-view-mode-context'
import { getCardDisplayModeMeta } from '@/lib/modular/card-display-modes'
import { TooltipProvider } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { trackDiyEvent } from '@/lib/diy-telemetry'
import { summarizeSelection } from '@/lib/selection'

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

  // A-05：未挂载态是真实 GET 表单——无 JS/水合前回车直达 /search?q=，
  // 核心旅程不依赖面板浮层；水合后聚焦即挂载 SearchPalette 接管。
  return (
    <form
      action="/search"
      method="get"
      role="search"
      className="flex h-10 w-full items-center gap-2 rounded-xl border border-border-strong bg-background/90 pl-3 pr-2 shadow-xs transition-colors hover:border-primary/40 focus-within:border-primary/40 focus-within:ring-2 focus-within:ring-primary/50"
      onSubmit={(e) => {
        e.preventDefault()
        setMounted(true)
      }}
    >
      <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <input
        type="search"
        name="q"
        placeholder={placeholder}
        aria-label={placeholder}
        autoComplete="off"
        className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
        onFocus={() => setMounted(true)}
      />
      <span className="hidden shrink-0 items-center gap-1.5 text-[11px] font-semibold text-muted-foreground lg:inline-flex" aria-hidden="true">
        <span className="inline-flex h-6 items-center gap-0.5 rounded-full px-1.5">
          <Sparkles className="h-3 w-3" aria-hidden="true" />
          <span>AI</span>
        </span>
        <span className="inline-flex h-6 items-center gap-0.5 rounded-full px-1.5">
          <Radar className="h-3 w-3" aria-hidden="true" />
          <span>相似</span>
        </span>
      </span>
    </form>
  )
}

// 动态加载网址展示模式切换器组件（只在需要时拉 chunk）
const loadSiteDisplayModeSwitcher = () =>
  import('@/components/site-display-mode-switcher').then((m) => m.SiteDisplayModeSwitcher)
const SiteDisplayModeSwitcher = dynamic(loadSiteDisplayModeSwitcher, { ssr: false })

// 懒加载展示模式切换器：首屏只渲染触发按钮，点开才拉 chunk
function LazySiteDisplayModeSwitcher({
  onOpenChange,
}: {
  onOpenChange?: (open: boolean) => void
}) {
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

  if (ready) return <SiteDisplayModeSwitcher defaultOpen onOpenChange={onOpenChange} />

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
  onOpenAppearanceGuide?: (tab?: 'appearance' | 'guide') => void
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
  pinnedWidgetCount?: number
  onOpenTodayCenter?: () => void
  onOpenWidgetBox?: () => void
  onOpenAppearanceGuide?: (tab?: 'appearance' | 'guide') => void
  onToggleDiyLayout?: () => void
  onPrefetchDiyChunks?: () => void
  isEditingLayout?: boolean
  onOpenAiFinder?: (mode?: 'ai' | 'similar', initialQuery?: string) => void
  unreadNotifications?: number
  /** 嵌入分类聚焦下拉抽屉时去掉 sticky，由外层抽屉承接定位与底色 */
  embedded?: boolean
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
  pinnedWidgetCount: _pinnedWidgetCount = 0,
  onOpenTodayCenter,
  onOpenWidgetBox,
  onOpenAppearanceGuide,
  onToggleDiyLayout,
  onPrefetchDiyChunks,
  isEditingLayout = false,
  onOpenAiFinder,
  embedded = false,
}: NavigationToolbarProps) {
  "use memo"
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
  // 「更多」菜单受控开合（2026-12-13 CI 定性）：外观浮层/展示面板嵌在菜单内，
  // Radix 层栈里嵌套层交互不关闭下层菜单——外观 CTA 打开向导小窗、展示面板
  // 选完骨架后，模态菜单仍残留打开并 aria-hidden 整页（工作台标题/胶囊按钮
  // 在无障碍树里消失、焦点被菜单陷阱夺回）。故打开向导小窗前先关菜单；
  // 展示面板关闭后关菜单并把焦点归还「更多」按钮（面板触发器随菜单卸载）。
  const [moreOpen, setMoreOpen] = useState(false)
  const moreButtonRef = useRef<HTMLButtonElement | null>(null)
  const handleOpenAppearanceGuide = (tab?: 'appearance' | 'guide') => {
    setMoreOpen(false)
    onOpenAppearanceGuide?.(tab)
  }
  const handleDisplayPanelOpenChange = (open: boolean) => {
    if (open) return
    setMoreOpen(false)
    requestAnimationFrame(() => moreButtonRef.current?.focus())
  }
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
          : "sticky top-0 bg-background/85 dark:bg-background/80 backdrop-blur-md z-30 px-2.5 sm:px-6 pt-[max(env(safe-area-inset-top,0px),0px)] border-b border-border/40 shadow-2xs"
      )}
    >
      <div className="flex min-h-14 flex-wrap max-sm:flex-nowrap items-center justify-between gap-x-1 gap-y-1 py-1 sm:h-auto sm:min-h-14 sm:gap-x-3 sm:gap-y-1 sm:py-1 lg:h-14 lg:flex-nowrap lg:py-0">
        <div
          className={cn(
            'flex items-center gap-1.5 transition-all duration-300 ease-out',
            mobileSearchOpen
              ? 'min-w-0 flex-1 sm:min-w-[260px] sm:max-w-[880px]'
              : 'shrink-0 max-sm:w-auto sm:flex-1 sm:min-w-[260px] sm:max-w-[880px]',
          )}
        >
          {/* 移动端唯一可见品牌主标题（2026-12-20 Muse 终审：改为 58q8 短标+原色 Logo，与菜单/搜索/DIY 合并单行） */}
          {!mobileSearchOpen ? (
            <span
              className="inline-flex items-center gap-1.5 shrink-0 lg:hidden"
              title={sanitizeBrandText(siteConfig.basic.title || '58q8')}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- 静态矢量品牌标原色直出，避免额外 Image 配置 */}
              <img
                src={siteConfig.appearance?.logo || '/logo.svg'}
                alt="58q8"
                width={22}
                height={22}
                data-brand-mark=""
                className="h-[22px] w-[22px] shrink-0 object-contain rounded-none"
              />
              <span
                role="heading"
                aria-level={1}
                className="whitespace-nowrap text-base font-bold tracking-tight text-foreground"
              >
                {(() => {
                  const t = sanitizeBrandText(siteConfig.basic.title || '58q8').trim()
                  return t.replace(/网址|大全/g, '').slice(0, 6) || '58q8'
                })()}
              </span>
            </span>
          ) : null}
          {/* 移动端搜索图标钮：幽灵无框，避免厚重直角大方框突兀；保持 h-10 w-10 类名兼顾布局守卫，窄屏热区 >=44px */}
          {!mobileSearchOpen ? (
            <button
              type="button"
              onClick={openMobileSearch}
              aria-label="打开搜索"
              aria-expanded={false}
              className="inline-flex h-10 w-10 max-sm:min-h-11 max-sm:min-w-11 pointer-coarse:h-11 pointer-coarse:w-11 shrink-0 items-center justify-center rounded-none border-0 bg-transparent text-foreground/80 transition-colors hover:bg-muted/60 hover:text-foreground sm:hidden cursor-pointer"
            >
              <Search className="h-5 w-5" aria-hidden />
            </button>
          ) : null}
          <div className={cn('min-w-0 flex-1', mobileSearchOpen ? 'block' : 'hidden sm:block')}>
            {/* 58q8三合一融合检索引擎（全站检索 × AI 找站 × 找相似） */}
            <LazySearchPalette
              siteConfig={siteConfig}
              placeholder="搜索站点、标签或拼音…"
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
        </div>

        {/* 右侧工具组（2026-11-24 融合瘦身）：
            360px/390px 移动端工具行独占一行，7 个 44px 按钮（今日 / 探索 / 热榜 / 字号 / 外观 / DIY 排版 / 菜单），
            7×44 + 6×2 = 320px ≤ 336px（360 档内容宽），全可见零溢出；桌面端仅保留 7 组核心控台。 */}
        <div
          className={cn(
            'max-sm:w-auto max-sm:shrink-0 sm:shrink-0',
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

            {/* 🧭 探索矩阵（2 列分组网格大菜单，与侧栏唯一收口，零超长滚动） */}
            {/* modal=false（2026-12-13 探针实证）：模态菜单的 scroll-lock
                给 body 加 overflow:hidden，吸顶 header 的 sticky 随之失效
                ——页面滚到 900px 点「更多」，header 从 y=0 跳到 y=-900，
                菜单锚定触发器跟到 y=-846 沉到视口上方不可见不可点
                （display-mode scroll-anchor CI 红根因，用户滚动后开菜单
                同样中招）。非模态不锁滚动、sticky 不失效；嵌套层
                （外观/字号/展示面板的 Popover portal）在菜单 DOM 之外，
                交互会被判「菜单外」而关菜单、连带卸载面板触发器，故
                onInteractOutside 对 popper 浮层内的交互放行不关。 */}
            <DropdownMenu open={moreOpen} onOpenChange={setMoreOpen} modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={moreButtonRef}
                  variant="ghost"
                  size="icon"
                  className="h-11 w-11 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors"
                  title="更多"
                  aria-label="更多"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              {/* 限高滚动：360px 单列时菜单全高超视口（发现/生态两列纵排 +
                  快捷动作 + 外观行），不限高则底部「多选模式/外观与阅读」
                  沉到视口外且无滚动可达（2026-12-13 CI E2E 三分片同红
                  toolbar-360-overflow 多选例）。max-h 按 dvh 留顶栏余量，
                  overflow-y-auto 覆盖 ui 默认 overflow-hidden。 */}
              <DropdownMenuContent
                align="end"
                onInteractOutside={(event) => {
                  const target = event.detail.originalEvent.target as HTMLElement | null
                  if (target?.closest('[data-radix-popper-content-wrapper]')) {
                    event.preventDefault()
                  }
                }}
                className="w-[min(460px,calc(100vw-1.5rem))] max-h-[calc(100dvh-6rem)] overflow-y-auto overscroll-contain p-2.5 bg-popover text-popover-foreground border border-border shadow-2xl ring-1 ring-black/5 dark:ring-white/10"
              >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {/* 左列：发现与认知 */}
                  <div className="space-y-0.5">
                    <DropdownMenuLabel className="text-[11px] text-muted-foreground font-semibold px-2 py-1">
                      发现与认知矩阵
                    </DropdownMenuLabel>
                    <DropdownMenuItem asChild>
                      <Link href="/similar" className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Radar className="h-4 w-4 text-primary shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">相似网站发现</span>
                          <span className="truncate text-[11px] text-muted-foreground">输入网址秒查 5 维平替</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/scenes" className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Workflow className="h-4 w-4 text-teal-500 shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">场景工作流</span>
                          <span className="truncate text-[11px] text-muted-foreground">24 个场景包，把一件事办完的网站流程</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/hot" className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Flame className="h-4 w-4 text-pinned shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">热度趋势榜</span>
                          <span className="truncate text-[11px] text-muted-foreground">全站高频与新品趋势</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/graph" className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Network className="h-4 w-4 text-pink-500 shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">技术生态图谱</span>
                          <span className="truncate text-[11px] text-muted-foreground">架构选型与平替网络</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/collections" className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Layers className="h-4 w-4 text-scene-ai shrink-0" />
                        <span className="font-medium text-foreground">精选专题合集</span>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/tags" className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Tags className="h-4 w-4 text-category shrink-0" />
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
                      <Link href="/drama" className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Clapperboard className="h-4 w-4 text-scene-media shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">短剧专区</span>
                          <span className="truncate text-[11px] text-muted-foreground">热门短剧与追剧清单</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/brief" className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Newspaper className="h-4 w-4 text-sky-info shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">今日简报</span>
                          <span className="truncate text-[11px] text-muted-foreground">全网热点与新收录一页读完</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/marketplace" className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <Store className="h-4 w-4 text-scene-media shrink-0" />
                        <div className="min-w-0 flex flex-col">
                          <span className="font-medium text-foreground">插件市场</span>
                          <span className="truncate text-[11px] text-muted-foreground">社区网址包与扩展</span>
                        </div>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/custom" className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <LayoutGrid className="h-4 w-4 text-success shrink-0" />
                        <span className="font-medium text-foreground">模块化工作台</span>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <Link href="/videos" className="flex items-center gap-2.5 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                        <MonitorPlay className="h-4 w-4 text-info shrink-0" />
                        <span className="font-medium text-foreground">视频教程导航</span>
                      </Link>
                    </DropdownMenuItem>
                  </div>
                </div>

                <DropdownMenuSeparator className="my-2" />

                {/* 底部快捷动作区（工具 / 书签 / 投稿 / 移动端专属项） */}
                <div className="grid grid-cols-2 gap-1">
                  {onOpenTodayCenter ? (
                    <DropdownMenuItem onClick={() => onOpenTodayCenter()} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                      <CalendarDays className="h-3.5 w-3.5 text-sky-info shrink-0" />
                      <span className="font-medium text-foreground truncate">今日与效率</span>
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => onToggleSelectMode()} aria-pressed={selectionMode} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                    <CheckSquare className="h-3.5 w-3.5 text-primary shrink-0" />
                    <span className="font-medium text-foreground truncate">{selectionMode ? `退出多选（已选 ${selectedIds.length}）` : '多选模式 (M)'}</span>
                  </DropdownMenuItem>
                  {selectionMode ? (
                    <DropdownMenuItem onClick={() => onSelectAllVisible()} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                      <ListChecks className="h-3.5 w-3.5 text-primary shrink-0" />
                      <span className="font-medium text-foreground truncate">{summarizeSelection(selectedIds, visibleSiteCount)}</span>
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => onOpenTools()} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                    <Wrench className="h-3.5 w-3.5 text-success shrink-0" />
                    <span className="font-medium text-foreground truncate">微工具箱 (T)</span>
                  </DropdownMenuItem>
                  {onOpenWidgetBox ? (
                    <DropdownMenuItem onClick={() => onOpenWidgetBox()} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                      <Puzzle className="h-3.5 w-3.5 text-scene-ai shrink-0" />
                      <span className="font-medium text-foreground truncate">桌面小组件盒</span>
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => onOpenShortcuts()} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                    <HelpCircle className="h-3.5 w-3.5 text-sky-info shrink-0" />
                    <span className="font-medium text-foreground truncate">快捷键指南 (?)</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/import" className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                      <Upload className="h-3.5 w-3.5 text-success shrink-0" />
                      <span className="font-medium text-foreground truncate">导入浏览器书签</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/submit" className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                      <Send className="h-3.5 w-3.5 text-pinned shrink-0" />
                      <span className="font-medium text-foreground truncate">投稿收录网站</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/me/settings#profile" className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                      <Sparkles className="h-3.5 w-3.5 text-scene-ai shrink-0" />
                      <span className="font-medium text-foreground truncate">个性化偏好</span>
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')} className="flex items-center gap-2 px-2 py-1.5 text-xs rounded-md cursor-pointer hover:bg-accent">
                    {resolvedTheme === 'dark' ? (
                      <Moon className="h-3.5 w-3.5 text-category shrink-0" />
                    ) : (
                      <Sun className="h-3.5 w-3.5 text-pinned shrink-0" />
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
                <DropdownMenuSeparator className="my-2" />
                {/* 方案 C：主题/字号/展示模式/双视觉风格收进「更多」，顶栏只留用户中心 + DIY + 更多 */}
                <div className="flex flex-wrap items-center gap-1 px-1">
                  <span className="px-1 text-xs font-medium text-foreground">外观与阅读</span>
                  <VisualStyleToggle variant="compact" />
                  <LazyAppearanceQuickPopover onOpenAppearanceGuide={handleOpenAppearanceGuide} />
                  <FontSizeToggle />
                  <LazySiteDisplayModeSwitcher onOpenChange={handleDisplayPanelOpenChange} />
                </div>
              </DropdownMenuContent>
            </DropdownMenu>


            <Button
              asChild
              variant="ghost"
              size="icon"
              className="h-11 w-11 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 inline-flex"
            >
              <Link href="/me" title="用户中心" aria-label="用户中心">
                <User className="h-4 w-4" />
              </Link>
            </Button>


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
                  'relative flex h-11 min-w-11 w-12 flex-col items-center justify-center gap-0.5 rounded-lg px-0 transition-colors shrink-0 sm:w-auto sm:flex-row sm:gap-1.5 sm:px-2.5',
                  isEditingLayout
                    ? 'bg-primary text-primary-foreground hover:bg-primary/90 shadow-xs font-semibold'
                    : 'text-muted-foreground hover:text-foreground hover:bg-muted/60',
                )}
                title={isEditingLayout ? '退出 DIY 排版编辑模式 (Esc / Ctrl+E)' : '一键进入 DIY 自由排版工坊 (Ctrl+E)'}
                aria-label={isEditingLayout ? '退出 DIY 排版编辑模式' : 'DIY 排版：进入自由排版工坊'}
              >
                <SlidersHorizontal className="h-4 w-4 shrink-0" />
                <span className="text-center text-[10px] font-medium leading-none whitespace-nowrap tracking-tight sm:text-xs sm:tracking-normal">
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
