'use client'

/**
 * SearchPalette 外壳件（2026-12-03 巨型组件拆分批一抽取）：
 * 三合一模式头、插件市场分区与搜索输入行。纯展示组件，
 * 行为与原内联 JSX 逐字一致。
 */
import type { KeyboardEvent, RefObject } from 'react'
import Link from 'next/link'
import {
  ArrowRight,
  Download,
  Loader2,
  Maximize2,
  Radar,
  Search,
  Sparkles,
  Star,
  Store,
  X,
} from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import { Input } from '@/registry/new-york/ui/input'
import { pluginKindLabel } from '@/lib/plugins/plugin-manifest'
import { resolveAiModeInput } from '@/lib/search-ai-mode'
import {
  resolveSimilarModeInput,
  type SearchDiscoveryTab,
} from '@/lib/search-discovery-intent'
import { spotlightHotkeyHint } from '@/lib/user-preferences'
import type { SpotlightShortcutMode } from '@/lib/user-settings'
import { Highlighted, NavDigitBadge } from './palette-primitives'
import type { useDiscoveryModes } from './use-discovery-modes'
import type { usePaletteKeyboard } from './use-palette-keyboard'
import type { useSearchFetch } from './use-search-fetch'

type Modes = ReturnType<typeof useDiscoveryModes>
type Keyboard = ReturnType<typeof usePaletteKeyboard>
type Fetch = ReturnType<typeof useSearchFetch>

export interface PaletteModeHeaderProps {
  activeDiscoveryTab: SearchDiscoveryTab
  selectDiscoveryTab: Modes['selectDiscoveryTab']
  query: string
  inputRef: RefObject<HTMLInputElement | null>
  onOpenDiscoveryDialog?: (mode?: 'ai' | 'similar', initialQuery?: string) => void
  setIsFocused: (v: boolean) => void
}

export function PaletteModeHeader(props: PaletteModeHeaderProps) {
  const { activeDiscoveryTab, selectDiscoveryTab, query, inputRef, onOpenDiscoveryDialog, setIsFocused } = props
  return (
<div className="sticky top-0 z-20 flex items-center justify-between gap-1.5 border-b border-border/70 bg-popover px-2.5 py-2">
  <div
    role="tablist"
    aria-label="三合一融合搜索模式"
    className="inline-flex min-w-0 items-center rounded-lg border border-border/70 bg-muted/50 p-0.5"
  >
    <button
      type="button"
      role="tab"
      aria-selected={activeDiscoveryTab === 'search'}
      onClick={() => selectDiscoveryTab('search')}
      className={`inline-flex h-7 items-center gap-1 rounded-md px-2 sm:px-2.5 text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
        activeDiscoveryTab === 'search'
          ? 'bg-primary text-primary-foreground shadow-2xs'
          : 'text-muted-foreground hover:text-foreground'
      }`}
    >
      <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>全站检索</span>
    </button>
    <button
      type="button"
      role="tab"
      aria-selected={activeDiscoveryTab === 'ai'}
      onClick={() => selectDiscoveryTab('ai')}
      className={`inline-flex h-7 items-center gap-1 rounded-md px-2 sm:px-2.5 text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
        activeDiscoveryTab === 'ai'
          ? 'bg-primary text-primary-foreground shadow-2xs'
          : 'text-muted-foreground hover:text-foreground'
      }`}
    >
      <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>AI 找站</span>
    </button>
    <button
      type="button"
      role="tab"
      aria-selected={activeDiscoveryTab === 'similar'}
      onClick={() => selectDiscoveryTab('similar')}
      className={`inline-flex h-7 items-center gap-1 rounded-md px-2 sm:px-2.5 text-xs font-semibold transition-all cursor-pointer whitespace-nowrap ${
        activeDiscoveryTab === 'similar'
          ? 'bg-primary text-primary-foreground shadow-2xs'
          : 'text-muted-foreground hover:text-foreground'
      }`}
    >
      <Radar className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>找相似</span>
    </button>
  </div>

  <div className="flex shrink-0 items-center gap-1">
    {onOpenDiscoveryDialog ? (
      <button
        type="button"
        onClick={() => {
          const targetMode: 'ai' | 'similar' = activeDiscoveryTab === 'similar' ? 'similar' : 'ai'
          setIsFocused(false)
          onOpenDiscoveryDialog(targetMode, query.trim() || undefined)
        }}
        className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/70 bg-card px-2 text-[11px] font-medium text-muted-foreground hover:border-primary/40 hover:text-primary transition-colors cursor-pointer whitespace-nowrap"
        title="在宽屏独立工作台弹窗中深度探索与 VS 横评"
        aria-label="打开宽屏独立工作台弹窗"
      >
        <Maximize2 className="h-3 w-3 shrink-0" />
        <span className="hidden sm:inline">大窗工作台</span>
      </button>
    ) : null}
    <button
      type="button"
      onClick={() => {
        setIsFocused(false)
        inputRef.current?.blur()
      }}
      className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors cursor-pointer"
      title="收起搜索面板 (Esc)"
      aria-label="收起搜索面板"
    >
      <X className="h-3.5 w-3.5" />
    </button>
  </div>
</div>
  )
}

export interface PalettePluginSectionProps {
  pluginItems: Keyboard['pluginItems']
  pluginLoading: Fetch['pluginLoading']
  pluginFailed: Fetch['pluginFailed']
  pluginSemanticFallback: Fetch['pluginSemanticFallback']
  navIndexById: Keyboard['navIndexById']
  activeIndex: number
  query: string
  setRetryToken: Fetch['setRetryToken']
  setIsFocused: (v: boolean) => void
}

export function PalettePluginSection(props: PalettePluginSectionProps) {
  const {
    pluginItems,
    pluginLoading,
    pluginFailed,
    pluginSemanticFallback,
    navIndexById,
    activeIndex,
    query,
    setRetryToken,
    setIsFocused,
  } = props
  return (
<>
  {pluginItems.length > 0 && (
    <div className="border-b border-border/60">
      <div className="px-3.5 py-2 flex items-center justify-between gap-2 bg-primary/5">
        <span className="text-xs font-semibold text-primary flex items-center gap-1.5">
          <Store className="h-3.5 w-3.5" />
          插件市场
          {pluginLoading && <Loader2 className="h-3 w-3 animate-spin opacity-60" />}
          {pluginSemanticFallback && (
            <span className="text-[10px] font-normal text-muted-foreground">语义未就绪 · 关键词匹配</span>
          )}
        </span>
        <Link
          href={`/marketplace?q=${encodeURIComponent(query.trim())}`}
          onClick={() => setIsFocused(false)}
          className="text-[11px] text-primary/80 hover:text-primary hover:underline"
        >
          查看全部插件结果
        </Link>
      </div>
      <div className="p-1.5 space-y-1">
        {pluginItems.map((p) => (
          <Link
            key={p.id}
            id={`navhub-search-opt-${navIndexById.get('plugin-' + p.id) ?? -1}`}
            data-nav-index={navIndexById.get('plugin-' + p.id) ?? -1}
            data-nav-item="plugin"
            aria-current={navIndexById.get('plugin-' + p.id) === activeIndex ? 'true' : undefined}
            href={`/marketplace/${encodeURIComponent(p.slug)}`}
            onClick={() => setIsFocused(false)}
            className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors ${
              navIndexById.get('plugin-' + p.id) === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
            }`}
          >
            <NavDigitBadge index={navIndexById.get('plugin-' + p.id) ?? -1} />
            <span className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/15 flex items-center justify-center shrink-0">
              <Store className="h-4 w-4 text-primary" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1.5">
                <span className="text-sm font-medium truncate">
                  <Highlighted text={p.name} query={query} />
                </span>
                <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground shrink-0">
                  {pluginKindLabel(p.kind)}
                </span>
              </span>
              {p.description && (
                <span className="block text-xs text-muted-foreground truncate mt-0.5">
                  <Highlighted text={p.description} query={query} />
                </span>
              )}
            </span>
            <span className="flex items-center gap-2 text-[10px] text-muted-foreground shrink-0 font-mono">
              {(p.installCount ?? 0) > 0 && (
                <span className="inline-flex items-center gap-0.5">
                  <Download className="h-3 w-3" />
                  {p.installCount}
                </span>
              )}
              {(p.reviewCount ?? 0) > 0 && (
                <span className="inline-flex items-center gap-0.5 text-amber-500">
                  <Star className="h-3 w-3 fill-amber-400" />
                  {(p.ratingAvg ?? 0).toFixed(1)}
                </span>
              )}
              <ArrowRight className="h-3 w-3 opacity-40" />
            </span>
          </Link>
        ))}
      </div>
    </div>
  )}
  {pluginFailed && pluginItems.length === 0 && (
    <div className="px-3.5 py-2 text-[11px] text-amber-700 dark:text-amber-400 border-b flex items-center gap-1.5">
      <Store className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>插件结果本次没有取回（不是插件市场没有匹配），站点结果不受影响。</span>
      <button
        className="underline underline-offset-2 hover:no-underline shrink-0"
        onClick={() => setRetryToken((n) => n + 1)}
      >
        重试
      </button>
    </div>
  )}
</>
  )
}

export interface PaletteInputRowProps {
  aiMode: boolean
  similarMode: boolean
  effectivePlaceholder: string
  inputRef: RefObject<HTMLInputElement | null>
  isFocused: boolean
  showResults: boolean
  activeIndex: number
  navItems: Keyboard['navItems']
  onSearchKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void
  query: string
  setQuery: (q: string) => void
  setIsFocused: (v: boolean) => void
  applyModeFromInput: Modes['applyModeFromInput']
  loading: boolean
  toggleAiMode: Modes['toggleAiMode']
  toggleSimilarMode: Modes['toggleSimilarMode']
  modKey: string
  spotlightShortcut: SpotlightShortcutMode
  isComposingRef: RefObject<boolean>
  debounceRef: RefObject<ReturnType<typeof setTimeout> | null>
  abortRef: RefObject<AbortController | null>
  moreAbortRef: RefObject<AbortController | null>
  skipDebounceRef: RefObject<boolean>
}

export function PaletteInputRow(props: PaletteInputRowProps) {
  const {
    aiMode,
    similarMode,
    effectivePlaceholder,
    inputRef,
    isFocused,
    showResults,
    activeIndex,
    navItems,
    onSearchKeyDown,
    query,
    setQuery,
    setIsFocused,
    applyModeFromInput,
    loading,
    toggleAiMode,
    toggleSimilarMode,
    modKey,
    spotlightShortcut,
    isComposingRef,
    debounceRef,
    abortRef,
    moreAbortRef,
    skipDebounceRef,
  } = props
  // 搜索框 Flex 内布局：外层做输入框边框样式，左侧图标 + 中间 input（flex-1 min-w-0）
  // + 右侧 shrink-0 操作区（AI 切换 / 清空 / ⌘K 徽章）。右侧操作区不用裸 absolute
  // 定位——旧实现里 absolute 簇 + 固定右 padding 在 1024px 档会被
  // 根节点的 lg 档 420px 最小宽度顶出父容器，与「AI 找站」「今日」按钮叠在一起。
  return (
  <div
    className={`flex items-center gap-2 rounded-xl border bg-background/90 pl-3 pr-2 shadow-xs transition-all focus-within:ring-2 hover:border-border-strong dark:bg-muted/20 ${
      aiMode
        ? 'border-violet-400/70 focus-within:border-violet-400/80 focus-within:ring-violet-400/30'
        : similarMode
          ? 'border-sky-500/70 focus-within:border-sky-500/80 focus-within:ring-sky-500/30'
          : 'border-border-strong focus-within:border-primary/50 focus-within:ring-primary/20'
    }`}
  >
    {aiMode ? (
      <Sparkles className="h-4 w-4 shrink-0 text-violet-700 dark:text-violet-300" aria-hidden="true" />
    ) : similarMode ? (
      <Radar className="h-4 w-4 shrink-0 text-sky-700 dark:text-sky-300" aria-hidden="true" />
    ) : (
      <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    )}
    <Input aria-label={effectivePlaceholder}
      data-search-input
      ref={inputRef}
      /* 2026-11-21 移动端输入人因（与 ui/search-input 同口径）：
         关闭 autoCapitalize/autoCorrect 防「react」被改写；
         enterKeyHint 让 iOS/Android 回车键显示「搜索」。 */
      type="search"
      inputMode="search"
      enterKeyHint="search"
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck={false}
      role="combobox"
      aria-expanded={isFocused}
      aria-autocomplete="list"
      aria-controls={
        isFocused && aiMode
          ? 'navhub-search-ai-panel'
          : isFocused && similarMode
            ? 'navhub-search-similar-panel'
            : showResults
              ? 'navhub-search-results-panel'
              : isFocused
                ? 'navhub-search-suggest-panel'
                : undefined
      }
      aria-activedescendant={
        activeIndex >= 0 && navItems.length > 0 ? `navhub-search-opt-${activeIndex}` : undefined
      }
      onKeyDown={onSearchKeyDown}
      placeholder={effectivePlaceholder}
      value={query}
      onChange={(e) => {
        // 与 Spotlight 同一约定：行首 `?` / `ai ` 自动进 AI 模式；`sim ` / `相似 ` 自动进找相似模式。
        const resolvedSimilar = resolveSimilarModeInput(e.target.value)
        if (resolvedSimilar.similarMode) {
          applyModeFromInput('similar')
          setQuery(resolvedSimilar.query)
          setIsFocused(true)
          return
        }
        const resolved = resolveAiModeInput(e.target.value)
        if (resolved.aiMode && !aiMode) {
          applyModeFromInput('ai')
        }
        setQuery(resolved.query)
        setIsFocused(true)
      }}
      // IME 组词期暂停防抖检索（04 §5.2-2，三件套之二）：
      // 开始组词时取消在途检索（复用 AbortController 取消逻辑），防止
      // 半截查询回包覆盖组词完成后的结果；组词完成后立即用完整 query
      // 触发一次检索（不等待 200ms 防抖，见 skipDebounceRef）。
      onCompositionStart={() => {
        isComposingRef.current = true
        if (debounceRef.current) clearTimeout(debounceRef.current)
        if (abortRef.current) abortRef.current.abort()
        if (moreAbortRef.current) moreAbortRef.current.abort()
      }}
      onCompositionEnd={() => {
        isComposingRef.current = false
        skipDebounceRef.current = true
      }}
      onFocus={() => setIsFocused(true)}
      className="h-9.5 min-w-0 flex-1 border-0 bg-transparent px-0 py-1 shadow-none focus-visible:ring-0 text-base sm:text-sm placeholder:text-[13px] sm:placeholder:text-sm [&::-webkit-search-cancel-button]:hidden"
    />
    <div className="flex shrink-0 items-center gap-1.5">
      {loading && !aiMode && !similarMode && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
      {!query && !aiMode && !similarMode && (
        <kbd
          aria-hidden="true"
          title="按 / 快速搜索"
          className="hidden h-5 min-w-5 select-none items-center justify-center rounded border border-border/60 bg-muted/60 px-1.5 font-mono text-[11px] font-medium text-muted-foreground shadow-2xs xl:inline-flex pointer-coarse:hidden"
        >
          /
        </kbd>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={toggleAiMode}
        aria-pressed={aiMode}
        aria-label={aiMode ? '退出 AI 模式' : '切换到 AI 模式'}
        title={aiMode ? 'AI 模式开：场景找站或回车问 AI' : 'AI 找站：场景推荐或回车直接问 AI'}
        className={`h-6 px-1.5 rounded-full text-[11px] font-semibold gap-0.5 ${aiMode ? 'bg-violet-500/15 text-violet-600 dark:text-violet-300 ring-1 ring-violet-400/60' : 'text-muted-foreground hover:bg-muted'}`}
      >
        <Sparkles className="h-3 w-3 shrink-0" />
        <span className="md:hidden xl:inline">AI</span>
      </Button>
      <Button
        variant="ghost"
        size="sm"
        onClick={toggleSimilarMode}
        aria-pressed={similarMode}
        aria-label={similarMode ? '退出找相似模式' : '切换到找相似模式'}
        title={similarMode ? '找相似模式开：输入网址或站名查平替' : '找相似网站：输入网址或站名查 5 维相似平替（也可输入 sim 域名）'}
        className={`h-6 px-1.5 rounded-full text-[11px] font-semibold gap-0.5 ${similarMode ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300 ring-1 ring-sky-400/60' : 'text-muted-foreground hover:bg-muted'}`}
      >
        <Radar className="h-3 w-3 shrink-0" />
        <span className="md:hidden xl:inline">相似</span>
      </Button>
      {query && (
        <Button variant="ghost" size="sm" onClick={() => { setQuery(''); inputRef.current?.focus() }} className="h-6 w-6 p-0 rounded-full hover:bg-muted" aria-label="清空搜索词" title="清空搜索词">
          <X className="h-3 w-3" />
        </Button>
      )}
      {/* <1536px 隐藏：1280px 档徽章 91px 会把输入框压到只剩 18px（复核
          2026-11-20 实测），占位符全截断、核心搜索近乎不可用；改到 min-[1536px]
          才显示。隐藏后呼出键仍可按 ⌘K / / 使用，title 保留提示。
          2026-11-20：徽标改为可点击按钮——超级搜索改由 Ctrl/⌘+Shift+K 或
          此按钮触发（派发 open-spotlight，网守与弹窗都会接），Ctrl/⌘+K
          改为聚焦顶栏搜索框。 */}
      <button
        type="button"
        onClick={() => window.dispatchEvent(new CustomEvent('open-spotlight'))}
        className="hidden h-5 select-none items-center gap-0.5 rounded-md border border-border/50 bg-muted/60 px-1.5 font-mono text-xs font-semibold text-muted-foreground opacity-100 min-[1536px]:flex min-[1536px]:pointer-coarse:hidden shadow-2xs hover:bg-muted cursor-pointer"
        title={spotlightHotkeyHint(spotlightShortcut, modKey) + ' 呼出超级搜索（点击打开）'}
        aria-label="打开超级搜索"
      >
        {/* 徽标必须与真正生效的呼出键一致：选了「仅 /」还显示 ⌘K 就是在骗用户 */}
        <kbd>
          <span>{spotlightHotkeyHint(spotlightShortcut, modKey)}</span>
        </kbd>
      </button>
    </div>
  </div>
  )
}
