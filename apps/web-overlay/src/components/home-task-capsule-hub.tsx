'use client'

/**
 * 首页任务胶囊中心（长期 C · 阶段 1，William 点选乙）。
 *
 * 将首屏聚焦为「主角搜索 + 高频任务胶囊 + 精选入口」，零广告、零虚假评分、
 * 零硬编码站点数；旧分类网格降为二级可展开区（在 navigation-content.tsx 中挂载）。
 *
 * - 原生 <form action="/search" method="GET">：无 JS 亦可提交检索；
 * - 快捷/零结果多引擎跳转统一复用 @/lib/zero-result-engines 的 buildZeroResultEngines；
 * - 本地品牌图标容器统一 rounded-none 直角 + 白底兜底（深色模式下深色透明标仍清晰可读）；
 * - 键盘友好：任务胶囊支持 role="tablist" + 左右/Home/End 漫游，命令面板按钮与 Ctrl/⌘+Shift+K 或 / 同源（Ctrl/⌘+K 聚焦顶栏搜索框）。
 */
import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import Link from 'next/link'
import {
  ArrowRight,
  Bot,
  Clapperboard,
  CloudSun,
  Code2,
  ExternalLink,
  Film,
  GitCompareArrows,
  GraduationCap,
  Image as ImageIcon,
  Landmark,
  Languages,
  Layers,
  PackageSearch,
  Presentation,
  Search,
  Sparkles,
  Store,
  type LucideIcon,
} from 'lucide-react'
import { SiteFavicon } from '@/components/site-favicon'
import {
  DEFAULT_TASK_CAPSULE_ID,
  HOME_FEATURED_CAPSULE,
  HOME_FEATURED_HUB_LINKS,
  HOME_TASK_CAPSULE_META,
  HOME_TASK_SELECT_EVENT,
  isKnownTaskCapsuleId,
  type HomeTaskCapsule,
  type HomeTaskCapsuleIconKey,
} from '@/lib/home-task-capsule-shell'
import { buildZeroResultEngines } from '@/lib/zero-result-engines'
import { getModifierKey } from '@/lib/platform'
import { safeHref } from '@/lib/safe-url'
import { spotlightHotkeyHint, useSpotlightShortcutMode } from '@/lib/user-preferences'
import { cn } from '@/lib/utils'

const TASK_ICON_MAP: Record<HomeTaskCapsuleIconKey, LucideIcon> = {
  sparkles: Sparkles,
  express: PackageSearch,
  drama: Clapperboard,
  ai: Bot,
  gov: Landmark,
  cutout: ImageIcon,
  paper: GraduationCap,
  ppt: Presentation,
  translate: Languages,
  weather: CloudSun,
  code: Code2,
  scenes: Layers,
  videos: Film,
  direct: Sparkles,
  similar: GitCompareArrows,
  compare: GitCompareArrows,
  marketplace: Store,
}

export interface HomeTaskCapsuleHubProps {
  /** 仅用于展示动态真实大类数量提示；0 或未传时不显示数字 */
  totalCategories?: number
}

export function HomeTaskCapsuleHub({ totalCategories = 0 }: HomeTaskCapsuleHubProps) {
  const [activeId, setActiveId] = useState<string>(DEFAULT_TASK_CAPSULE_ID)
  const [loadedCapsules, setLoadedCapsules] = useState<readonly HomeTaskCapsule[] | null>(null)
  const [query, setQuery] = useState('')
  const shortcutMode = useSpotlightShortcutMode()
  // 首绘固定 'Ctrl' 避免与 SSR 文本冲突（与 OnboardingCard / KeyboardShortcutsDialog 同款写法），挂载后按平台校正
  const [modKey, setModKey] = useState<'⌘' | 'Ctrl'>('Ctrl')

  useEffect(() => {
    setModKey(getModifierKey())
  }, [])
  const spotlightKeyLabel = spotlightHotkeyHint(shortcutMode, modKey)

  useEffect(() => {
    if (activeId === DEFAULT_TASK_CAPSULE_ID || loadedCapsules !== null) return
    let cancelled = false
    void import('@/lib/home-task-capsules').then((mod) => {
      if (!cancelled) setLoadedCapsules(mod.HOME_TASK_CAPSULES)
    })
    return () => {
      cancelled = true
    }
  }, [activeId, loadedCapsules])

  useEffect(() => {
    const syncFromUrl = () => {
      try {
        const task = new URLSearchParams(window.location.search).get('task')
        setActiveId(isKnownTaskCapsuleId(task))
      } catch {
        // 忽略异常查询参数
      }
    }
    const onTaskSelect = (event: Event) => {
      const detail = (event as CustomEvent<{ taskId?: string }>).detail
      if (detail?.taskId) {
        setActiveId(isKnownTaskCapsuleId(detail.taskId))
        return
      }
      syncFromUrl()
    }
    syncFromUrl()
    window.addEventListener('popstate', syncFromUrl)
    window.addEventListener(HOME_TASK_SELECT_EVENT, onTaskSelect)
    return () => {
      window.removeEventListener('popstate', syncFromUrl)
      window.removeEventListener(HOME_TASK_SELECT_EVENT, onTaskSelect)
    }
  }, [])

  const activeCapsule = useMemo(() => {
    if (activeId === DEFAULT_TASK_CAPSULE_ID) return HOME_FEATURED_CAPSULE
    return loadedCapsules?.find((capsule) => capsule.id === activeId) ?? HOME_FEATURED_CAPSULE
  }, [activeId, loadedCapsules])

  const engineQuery = query.trim() || activeCapsule.searchQuery
  const quickEngines = useMemo(() => buildZeroResultEngines(engineQuery).slice(0, 5), [engineQuery])

  const handleSelectCapsule = (nextId: string) => {
    const resolvedId = isKnownTaskCapsuleId(nextId)
    setActiveId(resolvedId)
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href)
        if (resolvedId === DEFAULT_TASK_CAPSULE_ID) {
          url.searchParams.delete('task')
        } else {
          url.searchParams.set('task', resolvedId)
        }
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
      } catch {
        // 忽略 history 限制环境
      }
    }
  }

  const handleTabKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End']
    if (!keys.includes(e.key)) return
    const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
    const idx = tabs.findIndex((t) => t === document.activeElement)
    if (idx === -1 || tabs.length === 0) return
    e.preventDefault()
    const nextIdx =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? tabs.length - 1
          : e.key === 'ArrowRight'
            ? (idx + 1) % tabs.length
            : (idx - 1 + tabs.length) % tabs.length
    tabs[nextIdx]?.focus()
    tabs[nextIdx]?.click()
  }

  const openSpotlight = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('open-spotlight'))
    }
  }

  const ActiveIcon = TASK_ICON_MAP[activeCapsule.iconKey]

  return (
    <section
      aria-label="搜索与任务胶囊"
      data-testid="home-task-capsule-hub"
      className="mb-4 rounded-xl border border-border bg-card p-3 sm:p-5 space-y-4"
    >
      {/* 1. 主角搜索区：原生 GET /search 表单（无 JS 可搜）+ 命令面板快捷键触发 */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-base sm:text-xl font-bold tracking-tight text-foreground">
              想办什么事？搜一下或直接选任务
            </h2>
            <p className="mt-0.5 text-xs sm:text-sm text-muted-foreground">
              直达真实工具与官方服务，无竞价混排；站内未收录时可一键转多引擎检索。
              {totalCategories > 0 ? ` 底部保留 ${totalCategories} 个传统分类索引。` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={openSpotlight}
            data-testid="hero-spotlight-trigger"
            title={`按 ${spotlightKeyLabel} 打开命令面板`}
            aria-label={`打开命令面板（${spotlightKeyLabel}）`}
            className="hidden sm:inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-border-strong bg-background px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>命令面板</span>
            <kbd className="rounded-sm border border-border bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-foreground">
              {spotlightKeyLabel}
            </kbd>
          </button>
        </div>

        <form
          action="/search"
          method="GET"
          role="search"
          aria-label="首页任务与全站搜索"
          data-testid="home-task-search-form"
          className="flex items-stretch gap-2"
        >
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-primary"
              aria-hidden
            />
            <input
              type="search"
              name="q"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              inputMode="search"
              enterKeyHint="search"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              aria-label="输入要办的任务、工具名或网址"
              placeholder="搜工具、查快递、看剧、找免费AI、办政务、抠图、写论文…"
              className="h-11 sm:h-12 w-full rounded-lg border border-border-strong bg-background pl-10 pr-3 text-sm sm:text-base text-foreground placeholder:text-muted-foreground shadow-2xs transition-colors focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>
          <button
            type="submit"
            className="inline-flex h-11 sm:h-12 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 sm:px-6 text-sm font-semibold text-primary-foreground shadow-2xs transition-opacity hover:opacity-95 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          >
            <span>搜索</span>
            <ArrowRight className="h-4 w-4 hidden sm:inline" aria-hidden />
          </button>
        </form>

        {/* 多引擎直达与零结果救援预备带：统一复用 buildZeroResultEngines 单一来源 */}
        <div
          data-testid="home-task-zero-engines"
          className="flex flex-wrap items-center gap-1.5 text-xs"
        >
          <span className="shrink-0 text-[11px] font-medium text-muted-foreground">
            {query.trim() ? `「${query.trim().slice(0, 18)}」多引擎直搜：` : `「${activeCapsule.label}」快捷外搜：`}
          </span>
          {quickEngines.map((engine) => (
            <a
              key={engine.id}
              href={safeHref(engine.url)}
              target="_blank"
              rel="noopener noreferrer nofollow"
              className="inline-flex min-h-11 sm:min-h-7 shrink-0 items-center gap-1 rounded-full border border-border bg-secondary/50 px-2.5 text-[11px] font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span>{engine.name}</span>
              <ExternalLink className="h-2.5 w-2.5 text-muted-foreground" aria-hidden />
            </a>
          ))}
        </div>
      </div>

      {/* 2. 任务胶囊区：高对比度可键盘漫游 tablist，点击即时切换下方精选入口 */}
      <div
        role="tablist"
        aria-label="高频办事任务胶囊"
        onKeyDown={handleTabKeyDown}
        className="flex flex-wrap items-center gap-1.5 sm:gap-2 border-t border-border/60 pt-3"
      >
        {HOME_TASK_CAPSULE_META.map((capsule) => {
          const Icon = TASK_ICON_MAP[capsule.iconKey]
          const isActive = capsule.id === activeId
          return (
            <button
              key={capsule.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              aria-controls="home-task-capsule-panel"
              tabIndex={isActive ? 0 : -1}
              data-testid={`task-capsule-${capsule.id}`}
              onClick={() => handleSelectCapsule(capsule.id)}
              className={cn(
                'inline-flex min-h-11 sm:min-h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 sm:px-3.5 text-xs sm:text-sm font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                isActive
                  ? 'border-primary bg-primary text-primary-foreground shadow-xs font-semibold'
                  : 'border-border bg-background text-foreground hover:border-primary/50 hover:bg-muted/60',
              )}
            >
              <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0" aria-hidden />
              <span>{capsule.label}</span>
            </button>
          )
        })}
      </div>

      {/* 3. 当前任务精选入口网格：真实站内详情、真实场景包与已核验本地品牌图标 */}
      <div
        id="home-task-capsule-panel"
        role="tabpanel"
        aria-label={`${activeCapsule.label}精选入口`}
        className="space-y-3 border-t border-border/60 pt-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-none border border-border bg-primary/10 text-primary">
              <ActiveIcon className="h-4 w-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground">{activeCapsule.label} · 精选入口</p>
              <p className="truncate text-xs text-muted-foreground">{activeCapsule.description}</p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {activeCapsule.sceneHref && activeCapsule.sceneLabel ? (
              <Link
                href={safeHref(activeCapsule.sceneHref)}
                prefetch={false}
                className="inline-flex min-h-11 sm:min-h-8 items-center gap-1 rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
              >
                <Layers className="h-3.5 w-3.5 text-primary" aria-hidden />
                <span>{activeCapsule.sceneLabel}</span>
              </Link>
            ) : null}
            <Link
              href={safeHref(activeCapsule.moreHref)}
              prefetch={false}
              data-testid="task-capsule-more-link"
              className="inline-flex min-h-11 sm:min-h-8 items-center gap-1 rounded-lg border border-primary/30 bg-primary/10 px-3 text-xs font-semibold text-primary transition-colors hover:bg-primary/15"
            >
              <span>{activeCapsule.moreLabel}</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </Link>
          </div>
        </div>

        <div
          data-testid="home-task-entries-grid"
          className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4"
        >
          {activeCapsule.entries.map((entry) => {
            const HubIcon = entry.hubIcon ? TASK_ICON_MAP[entry.hubIcon] : Sparkles
            return (
              <Link
                key={entry.id}
                href={safeHref(entry.href)}
                prefetch={false}
                data-testid={`task-entry-${entry.id}`}
                className="group flex min-h-[68px] min-w-0 items-center gap-3 rounded-lg border border-border bg-background p-2.5 transition-colors hover:border-primary/60 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {/* 图标容器保持直角 rounded-none + 纯白底兜底（深色模式下透明深色标仍可辨认） */}
                <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-none border border-border/70 bg-white">
                  {entry.icon ? (
                    <SiteFavicon
                      title={entry.title}
                      url={entry.siteUrl}
                      icon={entry.icon}
                      className="h-6 w-6 rounded-none object-contain"
                    />
                  ) : (
                    <HubIcon className="h-4.5 w-4.5 text-primary" aria-hidden />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 min-w-0">
                    <span className="truncate text-sm font-semibold text-foreground group-hover:text-link">
                      {entry.title}
                    </span>
                    {entry.tag ? (
                      <span className="shrink-0 rounded-sm border border-border bg-secondary/70 px-1.5 py-0.5 text-[10px] font-medium leading-none text-muted-foreground">
                        {entry.tag}
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                    {entry.subtitle}
                  </span>
                </span>
                <ArrowRight
                  className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-primary"
                  aria-hidden
                />
              </Link>
            )
          })}
        </div>
      </div>

      {/* 4. 精选垂直频道条：融合现有子站与 SEO 核心内链 */}
      <nav
        aria-label="精选垂直频道"
        className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-3 text-xs"
      >
        <span className="shrink-0 pr-1 text-[11px] font-medium text-muted-foreground">
          精选频道：
        </span>
        {HOME_FEATURED_HUB_LINKS.map((hub) => {
          const HubIcon = TASK_ICON_MAP[hub.iconKey]
          return (
            <Link
              key={hub.id}
              href={safeHref(hub.href)}
              prefetch={false}
              className="inline-flex min-h-11 sm:min-h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
              title={hub.desc}
            >
              <HubIcon className="h-3.5 w-3.5 text-primary" aria-hidden />
              <span>{hub.label}</span>
            </Link>
          )
        })}
      </nav>
    </section>
  )
}
