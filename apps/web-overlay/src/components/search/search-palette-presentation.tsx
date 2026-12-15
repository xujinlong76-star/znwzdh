'use client'

/**
 * SearchPalette 呈现层子组件（2026-12-07 双面板合体收尾从壳中抽出）：
 * 模式头、插件区、弹窗、输入栏、命令态、AI/相似面板、空查询面板与结果
 * 面板。全部状态与回调经 SearchPaletteController 传入，JSX 与抽出前逐行
 * 一致，行为不变。
 */

import { Fragment, type ReactNode } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { Input } from '@/registry/new-york/ui/input'
import { Command, CommandList } from '@/registry/new-york/ui/command'
import { Search, X, Star, Clock, Loader2, Sparkles, Layers, GitCompare, Zap, ArrowRight, GitFork, Store, Download, Copy, ExternalLink, PencilLine, Share2, Upload, RotateCcw, LayoutTemplate, Sun, Moon, Accessibility, Plus, Radar, Maximize2 } from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import { pluginKindLabel } from '@/lib/plugins/plugin-manifest'
import { highlightParts } from '@/lib/highlight'
import { SearchPaletteAiTab } from '@/components/search/search-palette-ai-tab'
import { SearchPaletteSimilarTab } from '@/components/search/search-palette-similar-tab'
import { relaxedPricingNotice, searchHref } from '@/lib/search-page'
import { SiteFavicon } from '@/components/site-favicon'
import { isSafeHttpUrl, safeHref, safeWindowOpen } from '@/lib/safe-url'
import { spotlightHotkeyHint } from '@/lib/user-preferences'
import type { DiyPaletteActionId, DiyPaletteActionItem } from '@/lib/modular/diy-palette-actions'
import { resolveAiModeInput, writeSearchAiMode } from '@/lib/search-ai-mode'
import { resolveSimilarModeInput } from '@/lib/search-discovery-intent'
import { openCopilot } from '@/lib/ai-entry'
import type { QuicklinkEntry } from '@/lib/quicklinks'
import { recordOfflineVisit } from '@/lib/offline-recent'
import { reportClick } from '@/lib/navhub-api/search'
import { stripFeaturePrefix } from '@/lib/modular/feature-mask-store'
import type { PaletteActionId } from '@/lib/palette-actions'
import { NavDigitBadge } from '@/components/search/InstantIntentCard'
import { OmnibarIntentCardView, WaybackHealAction } from '@/components/search/omnibar-extensions'
import { SearchCommandPanel, SearchPanelBottomBar } from '@/components/search/SearchCommandPanel'
import { AlgorithmHudBadge } from '../algorithm-hud-badge'
import type { SearchPaletteController } from '@/hooks/use-search-palette-controller'
import { humanizeCollectionDescription } from '@/lib/public-copy'
import { copyText, copyFailureToast } from '@/lib/clipboard'
import { compactDecisionBadge, DECISION_FILTER_OPTIONS, EMPTY_DECISION_FILTERS } from '@/lib/site-decision-badges'

/** 添加自定义站点弹窗（P1 #8）：与 navigation-content 同款懒加载，Radix Dialog 不进首屏 */
const AddSiteDialog = dynamic(
  () => import('@/components/add-site-dialog').then((m) => m.AddSiteDialog),
  { ssr: false }
)

const CHANNEL_LABELS: Record<string, string> = {
  exact: '精确',
  fts: '全文',
  pinyin: '拼音',
  semantic: '语义',
  personal: '个性化',
  ctr: '点击偏好',
}

/** DIY 操作行图标（8c） */
const DIY_ACTION_ICONS: Record<DiyPaletteActionId, typeof PencilLine> = {
  edit: PencilLine,
  preset: LayoutTemplate,
  share: Share2,
  import: Upload,
  reset: RotateCcw,
}

/** 万能栏操作行图标（P1 #8）：主题图标随深浅变，单独处理，不进这张表 */
const PALETTE_ACTION_ICONS: Record<Exclude<PaletteActionId, 'theme'>, typeof PencilLine> = {
  elder: Accessibility,
  'add-site': Plus,
  density: LayoutTemplate,
}

/** 结果行文本高亮：命中片段上色，未命中原样（仅字面命中的词有高亮，拼音/语义召回本就无字面） */
function Highlighted({ text, query }: { text: string; query: string }) {
  return (
    <>
      {highlightParts(text, query).map((seg, i) =>
        seg.hit ? (
          <span key={i} className="text-primary font-semibold bg-primary/10 rounded-xs px-0.5">
            {seg.text}
          </span>
        ) : (
          <Fragment key={i}>{seg.text}</Fragment>
        ),
      )}
    </>
  )
}

/**
 * 检索语法常驻提示（2026-11-29）：`#标签` / `@分类` / `-词` 三件套此前只在
 * 结果页（app/search/search-results.tsx）有说明，⌘K 面板里从没出现过——不写出来
 * 没人会去试一个不知道存在的语法。挂在面板 header 之下、输入框之外：不遮挡输入，
 * 也不参与卡片的悬浮显隐。纯提示，不加交互（可点的示例放在零结果引导里）。
 */
export function PaletteSyntaxHint() {
  return (
    <p
      data-search-syntax-hint=""
      className="flex flex-wrap items-center gap-x-1 gap-y-0.5 border-b border-border/60 bg-muted/20 px-3 py-1 text-xs text-muted-foreground"
    >
      <span className="shrink-0">语法：</span>
      <kbd className="rounded border border-border/70 bg-background px-1 font-mono">#标签</kbd>
      <span>限定范围</span>
      <span aria-hidden="true">·</span>
      <kbd className="rounded border border-border/70 bg-background px-1 font-mono">@分类</kbd>
      <span>限定类目</span>
      <span aria-hidden="true">·</span>
      <kbd className="rounded border border-border/70 bg-background px-1 font-mono">-词</kbd>
      <span>排除关键词</span>
    </p>
  )
}

export function SearchPaletteModeHeader({ c }: { c: SearchPaletteController }) {
  const { setIsFocused, query, activeDiscoveryTab, selectDiscoveryTab, isCommandMode, inputRef, onOpenDiscoveryDialog } = c
  return (
  isCommandMode ? null : (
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
            aria-label="打开沉浸检索大窗工作台"
          >
            <Maximize2 className="h-3 w-3 shrink-0" />
            <span className="hidden sm:inline">沉浸检索 ↗</span>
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
  )
}

export function SearchPalettePluginSection({ c }: { c: SearchPaletteController }) {
  const { setIsFocused, omni, query, pluginLoading, pluginFailed, pluginSemanticFallback, activeIndex, pluginItems, navIndexById } = c
  return (
    <>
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
            onClick={() => omni.retry()}
          >
            重试
          </button>
        </div>
      )}
    </>
    </>
  )
}

export function SearchPaletteDialogs({ c }: { c: SearchPaletteController }) {
  const { createOpen, setCreateOpen, createForm, setCreateForm, addSiteOpen, setAddSiteOpen, addSiteTitle, setAddSiteTitle, addSiteHref, setAddSiteHref, addSiteDesc, setAddSiteDesc, setAddSiteTargetCatId, addSiteSuggestion, diyImportInputRef, handleCreateFavoriteSubmit, handleDiyImportFile, handleAddCustomSiteSubmit } = c
  return (
    <>
      {/* DIY「导入」的文件选择框 */}
      <input
        ref={diyImportInputRef}
        type="file"
        accept=".json,application/json"
        aria-label="选择排版配置 JSON 文件"
        onChange={handleDiyImportFile}
        className="hidden"
      />
      {/* 添加自定义站点弹窗（P1 #8）：只在打开时挂载，Radix Dialog 不进首屏 */}
      {addSiteOpen && (
        <AddSiteDialog
          open={addSiteOpen}
          onOpenChange={(open) => { if (!open) setAddSiteOpen(false) }}
          title={addSiteTitle}
          href={addSiteHref}
          desc={addSiteDesc}
          onTitleChange={setAddSiteTitle}
          onHrefChange={setAddSiteHref}
          onDescChange={setAddSiteDesc}
          suggestion={addSiteSuggestion}
          onPickSuggestion={(categoryId) => setAddSiteTargetCatId(categoryId)}
          onSubmit={handleAddCustomSiteSubmit}
        />
      )}
      {/* 新建收藏预填弹窗（容错纠错出口二）：与 DIY 的 addSiteOpen 是两套状态，
          提交走 /api/me/custom-sites + 收藏联动，不是本地 DIY 板 */}
      {createOpen && (
        <AddSiteDialog
          open={createOpen}
          onOpenChange={(open) => { if (!open) setCreateOpen(false) }}
          title={createForm.title}
          href={createForm.href}
          desc={createForm.note}
          onTitleChange={(v) => setCreateForm((f) => ({ ...f, title: v }))}
          onHrefChange={(v) => setCreateForm((f) => ({ ...f, href: v }))}
          onDescChange={(v) => setCreateForm((f) => ({ ...f, note: v }))}
          suggestion={null}
          onPickSuggestion={() => {}}
          onSubmit={handleCreateFavoriteSubmit}
          dialogTitle="新建收藏"
          dialogDescription="保存到「我的站点」（登录后跨设备同步）。网址必填：请粘贴真实网址，不会按关键词猜一个地址。"
        />
      )}
    </>
  )
}

export function SearchPaletteInputBar({ c }: { c: SearchPaletteController }) {
  const { isFocused, setIsFocused, preferences, omni, query, setQuery, loading, slowLoading, degraded, activeIndex, aiMode, setAiMode, similarMode, setSimilarMode, effectivePlaceholder, setPreviewOpen, modKey, inputRef, cancelPendingSuggestionNav, handleInputFocus, showResults, displayHits, navItems, matchedCollections, onSearchKeyDown, panel } = c
  return (
    <>
      {/* 搜索框 Flex 内布局：外层做输入框边框样式，左侧图标 + 中间 input（flex-1 min-w-0）
          + 右侧 shrink-0 操作区（AI 切换 / 清空 / ⌘K 徽章）。右侧操作区不用裸 absolute
          定位——旧实现里 absolute 簇 + 固定右 padding 在 1024px 档会被
          根节点的 lg 档 420px 最小宽度顶出父容器，与「AI 找站」「今日」按钮叠在一起。 */}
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
            // 键盘回车点行（el.click()）不会移走焦点：用户不点输入框直接打字
            // 同样是改主意，同样要顶掉待定导航；见 cancelPendingSuggestionNav。
            cancelPendingSuggestionNav()
            setPreviewOpen(false)
            // 行首 `>` 进命令模式：不走 `?` / `ai ` / `sim ` 前缀解析，
            // `>` 后的过滤词原样保留；其余前缀行为一字不动。
            if (e.target.value.startsWith('>')) {
              setQuery(e.target.value)
              setIsFocused(true)
              return
            }
            // 与 Spotlight 同一约定：行首 `?` / `ai ` 自动进 AI 模式；`sim ` / `相似 ` 自动进找相似模式。
            const resolvedSimilar = resolveSimilarModeInput(e.target.value)
            if (resolvedSimilar.similarMode) {
              setAiMode(false)
              writeSearchAiMode(false)
              setSimilarMode(true)
              setQuery(resolvedSimilar.query)
              setIsFocused(true)
              return
            }
            const resolved = resolveAiModeInput(e.target.value)
            if (resolved.aiMode && !aiMode) {
              setSimilarMode(false)
              setAiMode(true)
              writeSearchAiMode(true)
            }
            setQuery(resolved.query)
            setIsFocused(true)
          }}
          // IME 组词期暂停防抖检索（04 §5.2-2，三件套之二）：
          // 开始组词时取消在途检索（复用 AbortController 取消逻辑），防止
          // 半截查询回包覆盖组词完成后的结果；组词完成后立即用完整 query
          // 触发一次检索（不等待 200ms 防抖，见 skipDebounceRef）。
          onCompositionStart={() => {
            omni.onCompositionStart()
            omni.cancelInFlight()
          }}
          onCompositionEnd={() => {
            omni.onCompositionEnd()
            omni.skipNextDebounce()
          }}
          onFocus={handleInputFocus}
          className="h-9.5 min-w-0 flex-1 border-0 bg-transparent px-0 py-1 shadow-none focus-visible:ring-0 text-base sm:text-sm placeholder:text-[13px] sm:placeholder:text-sm [&::-webkit-search-cancel-button]:hidden"
        />
        <div className="flex shrink-0 items-center gap-1.5">
          {loading && !aiMode && !similarMode && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
          {slowLoading && loading && !aiMode && !similarMode ? (
            <span className="whitespace-nowrap text-[11px] text-muted-foreground">检索较慢，正在等待站点结果…</span>
          ) : null}
          {/* 输入框右侧去重（search-command-panel-1130）：AI / 找相似的切换
              已有顶栏 Tab，输入框右侧不再重复放两个图标按钮；改放 ⌘K / /
              快捷键徽章（⌘K 聚焦本框，/ 呼出超级搜索，与全局网守一致）。 */}
          {!query && !aiMode && !similarMode && (
            <kbd
              aria-hidden="true"
              title="按 ⌘K / Ctrl+K 聚焦搜索框"
              className="hidden h-5 min-w-5 select-none items-center justify-center rounded border border-border/60 bg-muted/60 px-1.5 font-mono text-[11px] font-medium text-muted-foreground shadow-2xs xl:inline-flex pointer-coarse:hidden"
            >
              {modKey}K
            </kbd>
          )}
          {!query && !aiMode && !similarMode && (
            <kbd
              aria-hidden="true"
              title="按 / 快速搜索"
              className="hidden h-5 min-w-5 select-none items-center justify-center rounded border border-border/60 bg-muted/60 px-1.5 font-mono text-[11px] font-medium text-muted-foreground shadow-2xs xl:inline-flex pointer-coarse:hidden"
            >
              /
            </kbd>
          )}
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
            className="hidden min-h-6 select-none items-center gap-0.5 rounded-md border border-border/50 bg-muted/60 px-1.5 font-mono text-xs font-semibold text-muted-foreground opacity-100 min-[1536px]:flex min-[1536px]:pointer-coarse:hidden shadow-2xs hover:bg-muted cursor-pointer"
            title={spotlightHotkeyHint(preferences.spotlightShortcut, modKey) + ' 呼出超级搜索（点击打开）'}
            aria-label="打开超级搜索"
          >
            {/* 徽标必须与真正生效的呼出键一致：选了「仅 /」还显示 ⌘K 就是在骗用户 */}
            <kbd>
              <span>{spotlightHotkeyHint(preferences.spotlightShortcut, modKey)}</span>
            </kbd>
          </button>
        </div>
      </div>

      {/* 读屏播报：输入是防抖的，结果更新没有视觉焦点变化，
          没有 live region 时读屏用户完全不知道「搜到了几条 / 搜完了」。
          role=status 隐含 aria-live=polite，只播报增量，不打断当前朗读。 */}
      <p className="sr-only" role="status" aria-live="polite">
        {loading
          ? '正在检索'
          : query.trim()
            ? degraded && displayHits.length === 0
              ? // 读屏同样不能把「没问成功」说成「没有找到」
                '检索服务暂时不可用，本次没有取回站点结果'
              : (() => {
                  // 计数必须与面板实际列出的行数对账：站点行在 navItems 里，
                  // 专题行不在键盘导航里但同样列出；旧公式漏了专题/快捷/
                  // 建议/DIY/场景行，出现「找到 24 条、列出 26 条」。
                  const otherCount =
                    navItems.filter((item) => item.kind !== 'site').length +
                    matchedCollections.length
                  if (displayHits.length === 0 && otherCount === 0) return '没有找到匹配结果'
                  if (otherCount === 0) return `找到 ${displayHits.length} 个站点`
                  if (displayHits.length === 0)
                    return `没有找到站点，另有 ${otherCount} 项专题、快捷入口、工具或插件`
                  return `找到 ${displayHits.length} 个站点，另有 ${otherCount} 项专题、快捷入口、工具或插件`
                })()
            : ''}
      </p>
    </>
  )
}

export function SearchPaletteCommandPanel({ c, header }: { c: SearchPaletteController; header: ReactNode }) {
  const { isFocused, setIsFocused, activeIndex, panelMode, commandActiveIndex, setCommandActiveIndex, inputRef, resolvedTheme, commandItems, runCommandItem, panel } = c
  return (
    <>
      {isFocused && panelMode === 'command' && (
        <div id="navhub-search-command-panel" className="fixed inset-x-3 top-[calc(3.75rem+max(env(safe-area-inset-top,0px),0px))] sm:absolute sm:inset-x-auto sm:top-full sm:left-0 sm:w-[min(660px,calc(100vw-2rem))] md:w-[min(680px,calc(100vw-19rem))] mt-0 sm:mt-2.5 bg-popover text-popover-foreground border border-border rounded-xl shadow-2xl ring-1 ring-black/5 dark:ring-white/10 z-50 max-h-[min(440px,calc(100dvh-120px))] min-h-[min(360px,calc(100dvh-120px))] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
          {header}
          <SearchCommandPanel
            items={commandItems}
            activeIndex={commandActiveIndex}
            isDark={resolvedTheme === 'dark'}
            onActiveChange={setCommandActiveIndex}
            onExecute={runCommandItem}
            onClose={() => {
              setIsFocused(false)
              inputRef.current?.blur()
            }}
          />
        </div>
      )}
    </>
  )
}

export function SearchPaletteDiscoveryPanel({ c, header }: { c: SearchPaletteController; header: ReactNode }) {
  const { isFocused, setIsFocused, query, setQuery, aiMode, similarMode, aiAutoRun, similarSubmitReq, similarKeyNavRef, panelMode, switchToAiWithQuery, enterCommandMode, panel, onOpenDiscoveryDialog } = c
  return (
    <>
      {isFocused && panelMode !== 'command' && (aiMode || similarMode) && (
        <div
          id={aiMode ? 'navhub-search-ai-panel' : 'navhub-search-similar-panel'}
          className="fixed inset-x-3 top-[calc(3.75rem+max(env(safe-area-inset-top,0px),0px))] sm:absolute sm:inset-x-auto sm:top-full sm:left-0 sm:w-[min(660px,calc(100vw-2rem))] md:w-[min(700px,calc(100vw-19rem))] mt-0 sm:mt-2.5 bg-popover text-popover-foreground border border-border rounded-xl shadow-2xl ring-1 ring-black/5 dark:ring-white/10 z-50 max-h-[min(440px,calc(100dvh-120px))] min-h-[min(360px,calc(100dvh-120px))] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150"
        >
          {header}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {aiMode ? (
              <SearchPaletteAiTab
                query={query}
                onQueryChange={setQuery}
                autoRun={aiAutoRun}
                onAskCopilot={(q) => {
                  setIsFocused(false)
                  openCopilot({ query: q, source: 'programmatic' })
                }}
                onOpenExpandedDialog={
                  onOpenDiscoveryDialog
                    ? (q) => {
                        setIsFocused(false)
                        onOpenDiscoveryDialog('ai', q)
                      }
                    : undefined
                }
                onClosePanel={() => setIsFocused(false)}
              />
            ) : (
              <SearchPaletteSimilarTab
                query={query}
                onQueryChange={setQuery}
                submitRequest={similarSubmitReq}
                keyNavRef={similarKeyNavRef}
                onSwitchToAi={(q) => switchToAiWithQuery(q)}
                onOpenExpandedDialog={
                  onOpenDiscoveryDialog
                    ? (q) => {
                        setIsFocused(false)
                        onOpenDiscoveryDialog('similar', q)
                      }
                    : undefined
                }
                onClosePanel={() => setIsFocused(false)}
              />
            )}
          </div>
        <SearchPanelBottomBar onEnterCommand={enterCommandMode} />
        </div>
      )}
    </>
  )
}

export function SearchPaletteEmptyPanel({ c, header }: { c: SearchPaletteController; header: ReactNode }) {
  const { isFocused, setIsFocused, identity, query, setQuery, recent, recentDegraded, confirmClearRecent, aiMode, similarMode, panelMode, syntaxMenu, handleDeleteRecent, handleClearRecent, openFavorite, insertSyntaxPrefix, enterCommandMode, quicklinkBySiteId, orderedRecentVisits, emptyPanelFavorites, navItems, panel } = c
  return (
    <>
      {isFocused && panelMode !== 'command' && !aiMode && !similarMode && !query.trim() && (
        <div id="navhub-search-suggest-panel" className="fixed inset-x-3 top-[calc(3.75rem+max(env(safe-area-inset-top,0px),0px))] sm:absolute sm:inset-x-auto sm:top-full sm:left-0 sm:w-[min(660px,calc(100vw-2rem))] md:w-[min(680px,calc(100vw-19rem))] mt-0 sm:mt-2.5 bg-popover text-popover-foreground border border-border rounded-xl shadow-2xl ring-1 ring-black/5 dark:ring-white/10 z-50 max-h-[min(440px,calc(100dvh-120px))] min-h-[min(360px,calc(100dvh-120px))] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
          {header}
          <PaletteSyntaxHint />
          <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-border/60">
          {/* 快启条（search-command-panel-1130）：精简为一行纯提示；一键到达靠
              顶栏 Tab（search → ai → similar）与 `>` 命令，文案不与 Tab 重复。 */}
          <div className="px-3 py-1.5 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[11px] text-muted-foreground">
            <span className="font-medium">快启</span>
            <span className="font-mono">?</span>
            <span>问 AI</span>
            <span className="text-border">·</span>
            <span className="font-mono">sim</span>
            <span>查平替</span>
            <span className="text-border">·</span>
            <span className="font-mono">&gt;</span>
            <span>跑命令</span>
            <span className="text-border">·</span>
            <span>按 Tab 切换模式</span>
          </div>
          {recentDegraded && recent.length === 0 && (
            <div className="px-3.5 py-2 text-xs text-muted-foreground flex items-center gap-1.5 bg-muted/40">
              <Clock className="h-3 w-3" /> 最近搜索暂时不可用（服务未响应）
            </div>
          )}
          {recent.length > 0 && (
            <div>
              <div className="px-3.5 py-2 text-xs font-medium text-muted-foreground flex items-center justify-between gap-1.5 bg-muted/40">
                <span className="flex items-center gap-1.5">
                  <Clock className="h-3 w-3" /> 最近搜索
                </span>
                {/* P3-13：一键清空，两步确认（同 /me/history）；确认文案按
                    /me/history:6 的身份口径：当前身份是登录身份或本机匿名 id */}
                <button
                  type="button"
                  aria-label={confirmClearRecent ? '确认清空最近搜索' : '清空最近搜索'}
                  title={
                    confirmClearRecent
                      ? '将删除当前身份（登录身份或本机匿名 id）下的全部最近搜索'
                      : '清空最近搜索'
                  }
                  onClick={() => void handleClearRecent()}
                  className={
                    confirmClearRecent
                      ? 'rounded px-1.5 py-0.5 text-xs font-medium text-destructive-text hover:bg-destructive/15'
                      : 'rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground'
                  }
                >
                  {confirmClearRecent ? '确认清空' : '清空'}
                </button>
              </div>
              <div className="p-1">
                {/* R3：行容器是 div，点选回填区与 × 按钮并列——<button> 里
                    不能再嵌 <button>；× 命中区 32px，触屏 44px，不进 navItems */}
                {recent.map((item) => (
                  <div key={item.id} className="flex items-center gap-1 rounded hover:bg-accent/50">
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left px-3 py-1.5 text-xs rounded text-muted-foreground hover:text-foreground flex items-center justify-between gap-2"
                      onClick={() => setQuery(item.query)}
                    >
                      <span className="truncate min-w-0">{item.query}</span>
                      <ArrowRight className="h-3 w-3 shrink-0 opacity-40" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={`删除最近搜索“${item.query}”`}
                      title="删除这条最近搜索"
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleDeleteRecent(item)
                      }}
                      className="mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:h-11 pointer-coarse:w-11"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 我的收藏（P1 #8）：空查询时展示最近 8 条收藏，打字可在结果面板里筛选 */}
          {emptyPanelFavorites.length > 0 && (
            <div className="p-2.5 bg-muted/20">
              <div className="text-[11px] font-semibold text-muted-foreground flex items-center justify-between mb-2 px-1">
                <span className="flex items-center gap-1.5">
                  <Star className="h-3 w-3 text-amber-500 fill-amber-500" />
                  <span>我的收藏</span>
                </span>
                <span className="text-[10px] font-mono text-muted-foreground">打字可筛选</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {emptyPanelFavorites.map((fav) => {
                  // 回落 '' 而不是默认 '#'：'#' 恒真，`if (!href)` 守卫永远不触发，
                  // 不安全收藏会渲染成 href="#" 的死链接（见 openFavorite 同款注释）。
                  const href = safeHref(fav.href, '')
                  if (!href) return null
                  return (
                    <a
                      key={fav.siteId}
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => openFavorite(fav)}
                      className="flex items-center gap-2 p-1.5 rounded-lg border border-border/50 bg-background/60 hover:bg-accent/50 hover:border-primary/30 transition-all text-xs group"
                    >
                      <div className="w-4 h-4 shrink-0 flex items-center justify-center">
                        <SiteFavicon
                          title={fav.title}
                          url={href}
                          icon={fav.icon}
                          className="w-4 h-4 object-contain rounded"
                        />
                      </div>
                      <span className="truncate font-medium text-foreground group-hover:text-primary transition-colors text-[11px]">
                        {fav.title}
                      </span>
                      {(() => {
                        const ql = quicklinkBySiteId.get(fav.siteId)
                        if (!ql) return null
                        return (
                          <span className="shrink-0 rounded bg-primary/10 px-1 py-0.5 font-mono text-[10px] font-bold text-primary">
                            !{ql.quickPrefix}
                          </span>
                        )
                      })()}
                    </a>
                  )
                })}
              </div>
              {(() => {
                const chips = emptyPanelFavorites
                  .map((fav) => quicklinkBySiteId.get(fav.siteId))
                  // Map.get() 查不到返回 undefined 不是 null：只排 null 会把
                  // undefined 漏进 chips，随后读 c.quickPrefix 整页崩溃
                  //（2026-11-17 实况日志两起）。判空与同文件 `if (!ql)` 同口径。
                  .filter((e): e is QuicklinkEntry => e != null)
                if (chips.length === 0) return null
                return (
                  <p className="mt-2 px-1 text-[11px] text-muted-foreground">
                    输入 {chips.map((c) => `!${c.quickPrefix}`).join(' / ')} &lt;关键词&gt; 直达搜索
                  </p>
                )
              })()}
            </div>
          )}

          {/* 常用与最近常去站点快捷直达 */}
          {orderedRecentVisits.length > 0 && (
            <div className="p-2.5 bg-muted/20">
              <div className="text-[11px] font-semibold text-muted-foreground flex items-center justify-between mb-2 px-1">
                <span className="flex items-center gap-1.5">
                  <Star className="h-3 w-3 text-amber-500 fill-amber-500" />
                  <span>常用与最近常去</span>
                </span>
                <span className="text-[10px] font-mono text-muted-foreground">一键直达</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {orderedRecentVisits.map((visit) => (
                  <a
                    key={visit.id}
                    href={safeHref(visit.href)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      recordOfflineVisit(visit)
                      reportClick(visit.id, identity)
                      setIsFocused(false)
                    }}
                    className="flex items-center gap-2 p-1.5 rounded-lg border border-border/50 bg-background/60 hover:bg-accent/50 hover:border-primary/30 transition-all text-xs group"
                  >
                    <div className="w-4 h-4 shrink-0 flex items-center justify-center">
                      <SiteFavicon
                        title={visit.title}
                        url={visit.href}
                        icon={visit.icon}
                        className="w-4 h-4 object-contain rounded"
                      />
                    </div>
                    <span className="truncate font-medium text-foreground group-hover:text-primary transition-colors text-[11px]">
                      {visit.title}
                    </span>
                  </a>
                ))}
              </div>
            </div>
          )}

          {/* 语法提示（search-command-panel-1130）：算子表以 packages/core 的
              parseFacetedQuery 为准；点击胶囊插入前缀并弹出热门下拉。 */}
          <div className="px-3 py-2 flex flex-wrap items-center gap-1.5 border-b border-border/60">
            <span className="text-[11px] text-muted-foreground">快捷插入</span>
            <button
              type="button"
              onClick={() => insertSyntaxPrefix('#', 'tag')}
              aria-expanded={syntaxMenu === 'tag'}
              className="px-2 py-0.5 rounded-full bg-muted/60 hover:bg-accent text-xs font-mono text-muted-foreground transition-colors"
            >
              #标签
            </button>
            <button
              type="button"
              onClick={() => insertSyntaxPrefix('@', 'category')}
              aria-expanded={syntaxMenu === 'category'}
              className="px-2 py-0.5 rounded-full bg-muted/60 hover:bg-accent text-xs font-mono text-muted-foreground transition-colors"
            >
              @分类
            </button>
            <button
              type="button"
              onClick={() => insertSyntaxPrefix('-', null)}
              className="px-2 py-0.5 rounded-full bg-muted/60 hover:bg-accent text-xs font-mono text-muted-foreground transition-colors"
            >
              -排除词
            </button>
            <span className="text-[11px] text-muted-foreground">
              &quot;精确短语&quot; · pricing: / platform: / form: / language:
            </span>
          </div>
          <div className="p-3 bg-card">
            <div className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5 mb-2">
              <Sparkles className="h-3 w-3 text-pinned" />
              快捷工具与对比（点击立即体验）
            </div>

            <div className="space-y-2">
              <div>
                <div className="text-xs text-muted-foreground mb-1 flex items-center gap-1">
                  <GitCompare className="h-2.5 w-2.5 text-info" /> 技术选型对比
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: 'React vs Vue', q: 'react vs vue' },
                    { label: 'Cursor vs VS Code', q: 'cursor vs vscode' },
                    { label: 'pnpm vs Bun', q: 'pnpm vs bun' },
                  ].map((chip) => (
                    <button
                      key={chip.q}
                      onClick={() => setQuery(chip.q)}
                      className="px-2 py-0.5 rounded text-xs bg-info/10 text-info-foreground hover:bg-info/20 border border-info/25 transition-colors"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div className="text-xs text-muted-foreground mb-1 flex items-center gap-1">
                  <Layers className="h-2.5 w-2.5 text-category" /> 架构方案配方
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: '本地 RAG 知识库配方', q: '@recipe 本地rag' },
                    { label: '协同富文本配方', q: '@recipe 协同文档' },
                  ].map((chip) => (
                    <button
                      key={chip.q}
                      onClick={() => setQuery(chip.q)}
                      className="px-2 py-0.5 rounded text-xs bg-category/10 text-category-foreground hover:bg-category/20 border border-category/25 transition-colors"
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-1 gap-y-1 text-xs">
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  <Zap className="h-2.5 w-2.5 text-success" /> 即输即算：
                </span>
                {[
                  { label: '2^10*8', q: '2^10 * 8' },
                  { label: '#3b82f6', q: '#3b82f6' },
                  { label: 'now', q: 'now' },
                ].map((chip) => (
                  <button
                    key={chip.q}
                    type="button"
                    onClick={() => setQuery(chip.q)}
                    className="px-1.5 py-0.5 rounded font-mono text-xs bg-success/10 text-success-foreground hover:bg-success/20 border border-success/25 transition-colors"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          </div>
        <SearchPanelBottomBar onEnterCommand={enterCommandMode} />
        </div>
      )}
    </>
  )
}

export function SearchPaletteResultsPanel({ c, header, pluginSection }: { c: SearchPaletteController; header: ReactNode; pluginSection: ReactNode }) {
  const { identity, setIsFocused, favorites, toast, omni, query, setQuery, degraded, semanticAvailable, hasMore, loadingMore, moreFailed, suggestions, popular, fallbackHint, relaxedFacets, relationHits, inferredFacets, inferredTag, inferredCategory, excludedTerms, didYouMean, correction, setNocorrectQuery, queryExpansion, activeIndex, rankedHits, loadMore, aiMode, similarMode, panelMode, setPreviewOpen, syntaxMenu, hotTags, hotCategories, syntaxToken, switchToSimilarWithQuery, switchToAiWithQuery, matchedCollections, wantedNote, resultsPanelRef, featureMask, unhideCategory, theme, resolvedTheme, prunedRecall, intentExt, runPanelAction, linkTarget, handleDiyAction, handlePaletteAction, handlePaletteTool, openFavorite, openQuicklink, matchedDiyActions, matchedSceneActions, handleSceneAction, matchedPaletteActions, matchedPaletteTools, applySyntaxSelection, enterCommandMode, quicklinkMatch, matchedPaletteQuicklinks, matchedPaletteFavorites, suggestionGroups, applySuggestion, handleSuggestionLinkClick, openSite, openSiteDetail, showResults, displayHits, hiddenProxyHits, paletteDecisionFilters, setPaletteDecisionFilters, paletteFilterExpanded, setPaletteFilterExpanded, togglePaletteDecisionFilter, isCnDirectOnly, setNetworkMode, relatedStartIndex, exactSiteFirst, navItems, navIndexById, activePreview, findOptionElement, panel, omniCommand, searchIntentHint, appendSyntaxOperator } = c
  return (
    <>
      {showResults && panelMode !== 'command' && !aiMode && !similarMode && (
        <div id="navhub-search-results-panel" ref={resultsPanelRef} className="fixed inset-x-3 top-[calc(3.75rem+max(env(safe-area-inset-top,0px),0px))] sm:absolute sm:inset-x-auto sm:top-full sm:left-0 sm:w-[min(660px,calc(100vw-2rem))] md:w-[min(680px,calc(100vw-19rem))] mt-0 sm:mt-2.5 bg-popover text-popover-foreground border border-border rounded-xl shadow-2xl ring-1 ring-black/5 dark:ring-white/10 z-50 max-h-[min(440px,calc(100dvh-120px))] min-h-[min(360px,calc(100dvh-120px))] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
          {header}
          {/* 零结果引导区自带可点语法行（下方「换个写法试试」），此时再叠
              常驻提示就是同一句话说两遍（fullscan-1211 ⑥）：引导可见时
              隐藏常驻行，有结果时保留。 */}
          {panel.mode === 'hidden' ? <PaletteSyntaxHint /> : null}
          {syntaxMenu === 'tag' && /[#@][^\s]*$/.test(query) && (
            <div className="px-3 py-2 border-b border-border/60">
              <div className="text-[11px] font-medium text-muted-foreground mb-1.5">热门标签</div>
              <div className="flex flex-wrap gap-1.5">
                {hotTags
                  .filter((tag) => !syntaxToken || tag.name.toLowerCase().includes(syntaxToken) || tag.slug.toLowerCase().includes(syntaxToken))
                  .map((tag) => (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => applySyntaxSelection(`#${tag.slug || tag.name}`)}
                      className="px-2 py-0.5 rounded-full bg-muted/60 hover:bg-accent text-xs text-muted-foreground transition-colors"
                    >
                      #{tag.name}
                    </button>
                  ))}
                {hotTags.length === 0 && <span className="text-[11px] text-muted-foreground">加载中…</span>}
              </div>
            </div>
          )}
          {syntaxMenu === 'category' && /[#@][^\s]*$/.test(query) && (
            <div className="px-3 py-2 border-b border-border/60">
              <div className="text-[11px] font-medium text-muted-foreground mb-1.5">热门分类</div>
              <div className="flex flex-wrap gap-1.5">
                {hotCategories
                  .filter((cat) => !syntaxToken || cat.title.toLowerCase().includes(syntaxToken) || (cat.slug ?? '').toLowerCase().includes(syntaxToken))
                  .map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => applySyntaxSelection(`@${cat.slug || cat.title}`)}
                      className="px-2 py-0.5 rounded-full bg-muted/60 hover:bg-accent text-xs text-muted-foreground transition-colors"
                    >
                      @{cat.title}
                    </button>
                  ))}
                {hotCategories.length === 0 && <span className="text-[11px] text-muted-foreground">加载中…</span>}
              </div>
            </div>
          )}
          {/* 智能跨模式直达微条：输网址一键查相似 / 输需求句一键 AI 找站 / 命中站点一键找同类平替 */}
          {searchIntentHint === 'similar' ? (
            <div className="px-3 py-2 bg-info/10 border-b border-info/25 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-foreground truncate">
                <Radar className="mr-1 inline h-3.5 w-3.5 text-info-foreground" />
                检测到网址/域名「<strong className="font-semibold">{query.trim()}</strong>」
              </span>
              <button
                type="button"
                onClick={() => switchToSimilarWithQuery(query.trim())}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-primary px-2.5 text-[11px] font-semibold text-primary-foreground hover:opacity-95 cursor-pointer"
              >
                <span>一键查相似网站与平替</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          ) : searchIntentHint === 'ai' ? (
            <div className="px-3 py-2 bg-category/10 border-b border-category/25 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-foreground truncate">
                <Sparkles className="mr-1 inline h-3.5 w-3.5 text-category-foreground" />
                检测到任务需求句，可让 AI 直接匹配站单
              </span>
              <button
                type="button"
                onClick={() => switchToAiWithQuery(query.trim())}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full bg-primary px-2.5 text-[11px] font-semibold text-primary-foreground hover:opacity-95 cursor-pointer"
              >
                <span>切到「AI 找站」推荐</span>
                <ArrowRight className="h-3 w-3" />
              </button>
            </div>
          ) : displayHits.length > 0 && displayHits[0]?.site ? (
            <div className="px-3 py-1.5 bg-muted/35 border-b border-border/50 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="text-muted-foreground truncate">
                想探索与「<strong className="text-foreground font-semibold">{displayHits[0].site.title}</strong>」同类的平替网站？
              </span>
              <button
                type="button"
                onClick={() => {
                  const first = displayHits[0]?.site
                  if (!first) return
                  let host = first.title
                  try {
                    host = new URL(first.url).hostname.replace(/^www\./, '')
                  } catch {
                    host = first.title
                  }
                  switchToSimilarWithQuery(host || first.title)
                }}
                className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-primary/35 bg-primary/10 px-2.5 font-semibold text-primary hover:bg-primary/20 cursor-pointer"
              >
                <Radar className="h-3 w-3" />
                <span>找「{displayHits[0].site.title}」的相似站</span>
              </button>
            </div>
          ) : null}
          {/* 未知前缀明示行（04 §2.2）：静默 null 改为一行明示，置于列表顶部、
              quicklink 行之上；Enter 走普通搜索，不拦截、不外跳 */}
          {quicklinkMatch.kind === 'unknown-prefix' && (
            <div className="px-3.5 py-2.5 bg-amber-500/10 border-b border-amber-500/20 flex items-center gap-2">
              <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                未找到前缀 “{quicklinkMatch.prefix}”，按 Enter 按普通搜索
              </span>
            </div>
          )}
          {/* 模板无占位符明示行（04 §2.3）：Enter 不外跳、走普通搜索 */}
          {quicklinkMatch.kind === 'bad-template' && (
            <div className="px-3.5 py-2.5 bg-amber-500/10 border-b border-amber-500/20 flex items-center gap-2">
              <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                快捷链接模板缺少占位符，无法填入查询词
              </span>
            </div>
          )}
          {/* 快捷链接横幅：精确匹配时置顶（复用 search-bar 的 matchedShortcut 横幅样式），鼠标可点，回车直达；命中时 OMNI 横幅让位 */}
          {quicklinkMatch.kind === 'hit' && quicklinkMatch.url && (
            <div className="px-3.5 py-2.5 bg-primary/10 border-b border-primary/20 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() =>
                  openQuicklink({
                    key: `quicklink-${quicklinkMatch.entry.siteId}`,
                    entry: quicklinkMatch.entry,
                    arg: quicklinkMatch.arg,
                    url: quicklinkMatch.url!,
                  })
                }
                className="flex items-center gap-2 text-xs font-medium text-primary min-w-0 text-left cursor-pointer"
              >
                <span className="px-1.5 py-0.5 rounded bg-primary text-primary-foreground font-mono text-[10px] font-bold shrink-0">
                  !{quicklinkMatch.entry.quickPrefix}
                </span>
                <span className="truncate min-w-0">
                  在 <strong className="font-semibold">{quicklinkMatch.entry.title}</strong> 搜索：
                  <strong className="font-semibold underline underline-offset-2">
                    {quicklinkMatch.arg ? `"${quicklinkMatch.arg}"` : '(全部)'}
                  </strong>
                </span>
              </button>
              <span className="inline-flex items-center gap-1 text-[11px] text-primary shrink-0 font-medium">
                <span>回车直达</span>
                <ExternalLink className="w-3 h-3" />
              </span>
            </div>
          )}
          {quicklinkMatch.kind !== 'hit' && omniCommand && (
            <div className="px-3.5 py-2.5 bg-primary/10 border-b border-primary/20 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-medium text-primary min-w-0">
                <span className="px-1.5 py-0.5 rounded bg-primary/20 font-mono text-[10px] uppercase font-bold shrink-0">
                  {omniCommand.engineName}
                </span>
                <span className="truncate min-w-0">
                  按 Enter 直达外部搜索：<strong className="font-semibold underline underline-offset-2">{omniCommand.term}</strong>
                </span>
              </div>
              <a
                href={safeHref(omniCommand.url)}
                target={linkTarget}
                rel="noopener noreferrer"
                onClick={() => setIsFocused(false)}
                className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline shrink-0 font-medium cursor-pointer"
              >
                <span>直达</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          )}
          <Command className="border-0 shadow-none flex-1 min-h-0 overflow-hidden" shouldFilter={false}>
            <CommandList className="max-h-full overflow-y-auto">
              {degraded && panel.mode !== 'outage' && (
                <div className="px-3 py-2 text-xs text-amber-700 dark:text-amber-400 border-b flex items-center justify-between gap-2">
                  <span>
                    {displayHits.length > 0
                      ? '检索服务暂时不可用，已降级；下面结果可能不完整。'
                      : '站点检索这次没能问成功，下面的结果不保证覆盖；插件结果不受影响。'}
                  </span>
                  <button
                    className="underline underline-offset-2 hover:no-underline shrink-0"
                    onClick={() => omni.retry()}
                  >
                    重试
                  </button>
                </div>
              )}
              {!degraded && !semanticAvailable && (
                <div className="px-3 py-2 text-xs text-muted-foreground border-b">
                  语义检索不可用（未配置本地模型），当前为关键词 / 拼音 / 全文混合检索。
                </div>
              )}
              {/* 放宽提示只在真的展示了放宽结果时出现：弱语义填充被重排抑制、
                  面板走真空态时不再挂这条横幅（否则"没有找到"和"以下是放宽结果"自相矛盾） */}
              {fallbackHint && displayHits.length > 0 && (
                <div className="px-3 py-2 text-xs text-amber-700 dark:text-amber-400 border-b">
                  {fallbackHint === 'filter'
                    ? (relaxedPricingNotice(relaxedFacets) ??
                      '当前筛选下没有结果，已放宽到全库匹配（结果可能来自其他类目）。')
                    : '没有精确匹配，以下是放宽匹配后的结果。'}
                </div>
              )}
              {/* 全局「仅国内直连」模式防死胡同自救：搜到被隐藏的海外名站时一键切入国内直连平替（1214 live delta） */}
              {isCnDirectOnly && hiddenProxyHits.length > 0 && (
                <div
                  data-testid="palette-proxy-hidden-rescue"
                  className="px-3 py-2 text-xs border-b border-success/30 bg-success/10 flex flex-wrap items-center justify-between gap-2"
                >
                  <span className="text-foreground min-w-0">
                    「<strong>{hiddenProxyHits[0]?.site?.title || query.trim()}</strong>」
                    {hiddenProxyHits.length > 1 ? `等 ${hiddenProxyHits.length} 个站点` : ''}
                    需海外网络，当前已隐藏
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => switchToSimilarWithQuery(hiddenProxyHits[0]?.site?.title || query.trim())}
                      className="rounded-md bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground hover:opacity-90 cursor-pointer"
                    >
                      找国内平替
                    </button>
                    <button
                      type="button"
                      onClick={() => setNetworkMode('all')}
                      className="rounded-md border border-border/70 bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:border-primary/40 cursor-pointer"
                    >
                      显示全部
                    </button>
                  </span>
                </div>
              )}
              {/* 下拉内极简可折叠筛选条：默认 1 枚轻胶囊，点击展开 3 维快筛（1214 live delta） */}
              {showResults && rankedHits.ordered.length > 0 && (() => {
                const activeFilterCount =
                  (paletteDecisionFilters.freeOrOpen ? 1 : 0) +
                  (paletteDecisionFilters.noLogin ? 1 : 0) +
                  (paletteDecisionFilters.zhNative ? 1 : 0)
                const expanded = paletteFilterExpanded || activeFilterCount > 0
                return (
                  <div
                    data-testid="palette-quick-filter-bar"
                    className="px-3 py-1 border-b border-border/40 flex flex-wrap items-center justify-between gap-1.5 text-[11px]"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        onClick={() => setPaletteFilterExpanded((v) => !v)}
                        className={
                          activeFilterCount > 0
                            ? 'inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 font-medium text-primary transition-colors cursor-pointer'
                            : 'inline-flex items-center gap-1 rounded-full border border-border/60 bg-background px-2 py-0.5 text-muted-foreground hover:text-foreground hover:border-primary/40 transition-colors cursor-pointer'
                        }
                      >
                        <span>{activeFilterCount > 0 ? `筛选 · ${activeFilterCount}` : '筛选 ▾'}</span>
                      </button>
                      {expanded && DECISION_FILTER_OPTIONS.map((opt) => {
                        const active = paletteDecisionFilters[opt.key]
                        return (
                          <button
                            key={opt.key}
                            type="button"
                            aria-pressed={active}
                            onClick={() => togglePaletteDecisionFilter(opt.key)}
                            className={
                              active
                                ? 'rounded-full border border-primary/40 bg-primary text-primary-foreground px-2 py-0.5 font-medium transition-colors cursor-pointer'
                                : 'rounded-full border border-border/70 bg-background text-muted-foreground hover:text-foreground hover:border-primary/40 px-2 py-0.5 transition-colors cursor-pointer'
                            }
                          >
                            {opt.shortLabel}
                          </button>
                        )
                      })}
                      {activeFilterCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setPaletteDecisionFilters(EMPTY_DECISION_FILTERS)
                            setPaletteFilterExpanded(false)
                          }}
                          className="text-muted-foreground hover:text-foreground underline underline-offset-2 ml-0.5 cursor-pointer"
                        >
                          重置
                        </button>
                      )}
                    </div>
                  </div>
                )
              })()}
              {/* 分组建议（research #2）：打字时即时给出的快捷入口，排在结果分组之前。
                  历史 / 专题 / 相关搜索三组，匹配词加粗（Highlighted），↑↓/Enter 可达：
                  建议行与 DIY/插件/站点行共用同一条 navItems 扁平列表，DOM 顺序
                  即导航顺序；回车采纳建议（历史/相关搜索填回输入框，专题直接进页）。 */}
              {suggestionGroups.map((group) => (
                <div key={group.kind} className="border-b border-border/60">
                  <div className="px-3.5 py-2 flex items-center gap-1.5 bg-muted/30">
                    {group.kind === 'history' ? (
                      <Clock className="h-3.5 w-3.5 text-muted-foreground" />
                    ) : group.kind === 'collection' ? (
                      <Layers className="h-3.5 w-3.5 text-violet-500" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 text-primary" />
                    )}
                    <span className="text-xs font-semibold text-muted-foreground">{group.title}</span>
                  </div>
                  <div className="p-1.5 space-y-0.5">
                    {group.items.map((item) => {
                      const idx = navIndexById.get(`suggestion-${item.key}`) ?? -1
                      const selected = idx === activeIndex
                      const rowClass = `w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                        selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                      }`
                      const inner = (
                        <>
                          <NavDigitBadge index={idx} />
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium truncate">
                              <Highlighted text={item.label} query={query} />
                            </span>
                            {item.description && (
                              <span className="block text-xs text-muted-foreground line-clamp-1 mt-0.5">
                                <Highlighted text={item.description} query={query} />
                              </span>
                            )}
                          </span>
                          <ArrowRight className="h-3.5 w-3.5 text-muted-foreground shrink-0 opacity-60" />
                        </>
                      )
                      return item.href ? (
                        <Link
                          key={item.key}
                          href={safeHref(item.href)}
                          onClick={() => handleSuggestionLinkClick(safeHref(item.href))}
                          role="option"
                          id={`navhub-search-opt-${idx}`}
                          data-nav-index={idx}
                          data-nav-item="suggestion"
                          aria-selected={selected}
                          className={rowClass}
                        >
                          {inner}
                        </Link>
                      ) : (
                        <div
                          key={item.key}
                          role="option"
                          id={`navhub-search-opt-${idx}`}
                          data-nav-index={idx}
                          data-nav-item="suggestion"
                          aria-selected={selected}
                          onClick={() => applySuggestion(item.label)}
                          className={rowClass}
                        >
                          {inner}
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}
              {/* 快捷链接（命令命中）：建议之后、DIY 之前，↑↓/Enter 可达；命中时同一收藏不重复出现在收藏分组 */}
              {matchedPaletteQuicklinks.length > 0 && (
                <div className="border-b border-border/60">
                  <div className="px-3.5 py-2 flex items-center gap-1.5 bg-primary/5">
                    <Zap className="h-3.5 w-3.5 text-primary" />
                    <span className="text-xs font-semibold text-primary">快捷链接</span>
                  </div>
                  <div className="p-1.5 space-y-0.5">
                    {matchedPaletteQuicklinks.map((item) => {
                      const idx = navIndexById.get(item.key) ?? -1
                      return (
                        <div
                          key={item.key}
                          role="option"
                          id={`navhub-search-opt-${idx}`}
                          data-nav-index={idx}
                          data-nav-item="quicklink"
                          aria-selected={idx === activeIndex}
                          onClick={() => openQuicklink(item)}
                          className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                            idx === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                          }`}
                        >
                          <NavDigitBadge index={idx} />
                          <span className="px-1.5 py-0.5 rounded bg-primary text-primary-foreground font-mono text-[10px] font-bold shrink-0">
                            !{item.entry.quickPrefix}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium truncate">
                              在 {item.entry.title} 搜索：{item.arg ? `"${item.arg}"` : '(全部)'}
                            </span>
                            <span className="block text-xs text-muted-foreground line-clamp-1 mt-0.5">
                              {item.entry.href}
                            </span>
                          </span>
                          <span className="text-xs text-muted-foreground shrink-0">回车直达</span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
              {/* DIY 排版操作（8c）：查询命中操作关键词时置顶展示，参与 ↑↓/Enter 键盘导航 */}
              {matchedDiyActions.length > 0 && (
                <div className="border-b border-border/60">
                  <div className="px-3.5 py-2 flex items-center gap-1.5 bg-violet-500/5">
                    <LayoutTemplate className="h-3.5 w-3.5 text-violet-500" />
                    <span className="text-xs font-semibold text-violet-700 dark:text-violet-400">DIY 排版操作</span>
                  </div>
                  <div className="p-1.5 space-y-0.5">
                    {matchedDiyActions.map((item: DiyPaletteActionItem) => {
                      const idx = navIndexById.get(`diy-${item.key}`) ?? -1
                      const Icon = DIY_ACTION_ICONS[item.actionId]
                      return (
                        <div
                          key={item.key}
                          role="option"
                          id={`navhub-search-opt-${idx}`}
                          data-nav-index={idx}
                          data-nav-item="diy"
                          aria-selected={idx === activeIndex}
                          onClick={() => void handleDiyAction(item.actionId, item.presetId)}
                          className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                            idx === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                          }`}
                        >
                          <NavDigitBadge index={idx} />
                          <span className="w-8 h-8 rounded-lg bg-violet-500/10 border border-violet-500/15 flex items-center justify-center shrink-0">
                            <Icon className="h-4 w-4 text-violet-500" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium truncate">{item.title}</span>
                            <span className="block text-xs text-muted-foreground truncate mt-0.5">
                              {item.description}
                            </span>
                          </span>
                          {item.hint && (
                            <kbd className="px-1.5 py-0.5 rounded border border-border/50 bg-muted/60 font-mono text-[10px] text-muted-foreground shrink-0">
                              {item.hint}
                            </kbd>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
              {/* 我的场景（⌘K）：查询命中场景名或「场景」时展示，参与 ↑↓/Enter 键盘导航 */}
              {matchedSceneActions.length > 0 && (
                <div className="border-b border-border/60">
                  <div className="px-3.5 py-2 flex items-center gap-1.5 bg-teal-500/5">
                    <Layers className="h-3.5 w-3.5 text-teal-500" />
                    <span className="text-xs font-semibold text-teal-700 dark:text-teal-400">我的场景</span>
                  </div>
                  <div className="p-1.5 space-y-0.5">
                    {matchedSceneActions.map((item) => {
                      const idx = navIndexById.get(`scene-${item.key}`) ?? -1
                      return (
                        <div
                          key={item.key}
                          role="option"
                          id={`navhub-search-opt-${idx}`}
                          data-nav-index={idx}
                          data-nav-item="scene"
                          aria-selected={idx === activeIndex}
                          onClick={() => void handleSceneAction(item.sceneId)}
                          className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                            idx === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                          }`}
                        >
                          <NavDigitBadge index={idx} />
                          <span className="w-8 h-8 rounded-lg bg-teal-500/10 border border-teal-500/15 flex items-center justify-center shrink-0">
                            <Layers className="h-4 w-4 text-teal-500" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium truncate">
                              {item.title}
                              {item.isActive ? ' · 当前' : ''}
                            </span>
                            <span className="block text-xs text-muted-foreground line-clamp-1 mt-0.5">
                              {item.description}
                            </span>
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
              {/* 我的收藏（P1 #8）：只出现用户自己的收藏，命中查询词的排在站点之前；已在站点结果里的不重复出现 */}
              {matchedPaletteFavorites.length > 0 && (
                <div className="border-b border-border/60">
                  <div className="px-3.5 py-2 flex items-center gap-1.5 bg-amber-500/5">
                    <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500" />
                    <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">我的收藏</span>
                  </div>
                  <div className="p-1.5 space-y-0.5">
                    {matchedPaletteFavorites.map((fav) => {
                      const idx = navIndexById.get(`favorite-${fav.siteId}`) ?? -1
                      // 回落 '' 而不是默认 '#'：'#' 恒真，`if (!href)` 守卫永远不触发，
                      // 不安全收藏会占一个键盘导航位却打不开（死导航位）。源头
                      // matchPaletteFavorites 已先过滤，这里是纵深防御。
                      const href = safeHref(fav.href, '')
                      if (!href) return null
                      return (
                        <a
                          key={fav.siteId}
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          role="option"
                          id={`navhub-search-opt-${idx}`}
                          data-nav-index={idx}
                          data-nav-item="favorite"
                          aria-selected={idx === activeIndex}
                          onClick={() => openFavorite(fav)}
                          className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                            idx === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                          }`}
                        >
                          <NavDigitBadge index={idx} />
                          <span className="w-8 h-8 rounded-lg bg-amber-500/10 border border-amber-500/15 flex items-center justify-center shrink-0">
                            <SiteFavicon
                              title={fav.title}
                              url={href}
                              icon={fav.icon}
                              className="w-full h-full object-contain rounded-xs"
                            />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium truncate">
                              <Highlighted text={fav.title} query={query} />
                            </span>
                            <span className="block text-xs text-muted-foreground line-clamp-1 mt-0.5">
                              {fav.description ?? fav.href}
                            </span>
                          </span>
                          <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500 shrink-0" />
                        </a>
                      )
                    })}
                  </div>
                </div>
              )}
              {/* 快捷操作（P1 #8）：查询命中操作关键词时展示，↑↓/Enter 可达，点一下就执行 */}
              {matchedPaletteActions.length > 0 && (
                <div className="border-b border-border/60">
                  <div className="px-3.5 py-2 flex items-center gap-1.5 bg-amber-500/5">
                    <Zap className="h-3.5 w-3.5 text-amber-500" />
                    <span className="text-xs font-semibold text-amber-700 dark:text-amber-400">快捷操作</span>
                  </div>
                  <div className="p-1.5 space-y-0.5">
                    {matchedPaletteActions.map((action) => {
                      const idx = navIndexById.get(`action-${action.id}`) ?? -1
                      const Icon = action.id === 'theme' ? (resolvedTheme === 'dark' ? Sun : Moon) : PALETTE_ACTION_ICONS[action.id]
                      return (
                        <div
                          key={action.id}
                          role="option"
                          id={`navhub-search-opt-${idx}`}
                          data-nav-index={idx}
                          data-nav-item="action"
                          aria-selected={idx === activeIndex}
                          onClick={() => handlePaletteAction(action)}
                          className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                            idx === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                          }`}
                        >
                          <NavDigitBadge index={idx} />
                          <span className="w-8 h-8 rounded-lg bg-amber-500/10 border border-amber-500/15 flex items-center justify-center shrink-0">
                            <Icon className="h-4 w-4 text-amber-500" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block text-sm font-medium truncate">{action.label}</span>
                            <span className="block text-xs text-muted-foreground line-clamp-1 mt-0.5">
                              {action.description}
                            </span>
                          </span>
                          {action.hint && (
                            <kbd className="px-1.5 py-0.5 rounded border border-border/50 bg-muted/60 font-mono text-[10px] text-muted-foreground shrink-0">
                              {action.hint}
                            </kbd>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
              {/* 即输即算（search-command-panel-1130）：现四张卡 + 19 个极速工具
                  收敛到 InstantIntentCard 渲染；卡片只出现在结果列表顶部，
                  下方站点检索不受影响。 */}
              <OmnibarIntentCardView
                query={query}
                ext={intentExt}
                tools={matchedPaletteTools}
                toolNavIndex={(toolId) => navIndexById.get(`tool-${toolId}`) ?? -1}
                activeIndex={activeIndex}
                onToolSelect={handlePaletteTool}
              />
              {/* 自动识别的分面筛选与检索算子胶囊 */}
              {(Object.keys(inferredFacets).length > 0 || inferredTag || inferredCategory || excludedTerms.length > 0 || queryExpansion.length > 0) && (
                <div className="px-3 py-1.5 bg-primary/5 border-b border-border/50 flex items-center gap-1.5 text-xs text-muted-foreground flex-wrap">
                  <span className="flex items-center gap-1 text-primary font-medium text-[11px]">
                    <Sparkles className="w-3 h-3" />
                    <span>意图解析：</span>
                  </span>
                  {inferredTag && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-primary/10 text-primary border border-primary/20">
                      <span>#{inferredTag}</span>
                    </span>
                  )}
                  {inferredCategory && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20">
                      <span>@{inferredCategory}</span>
                    </span>
                  )}
                  {excludedTerms.map((ex) => (
                    <span
                      key={ex}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20"
                    >
                      <span>-{ex}</span>
                    </span>
                  ))}
                  {queryExpansion.map((exp) => (
                    <span
                      key={exp}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-blue-500/10 text-blue-700 dark:text-blue-400 border border-blue-500/20"
                    >
                      <span>~{exp}</span>
                    </span>
                  ))}
                  {Object.entries(inferredFacets).map(([fKey, vals]) => (
                    <span
                      key={fKey}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-secondary text-secondary-foreground border border-border/60"
                    >
                      <span className="text-muted-foreground">{fKey}:</span>
                      <span className="font-semibold text-foreground">{vals.join(', ')}</span>
                    </span>
                  ))}
                </div>
              )}
              {/* 知识图谱关联对标推荐 (Phase 3 知识图谱联动) */}
              {relationHits.length > 0 && (
                <div className="p-3 bg-gradient-to-r from-amber-500/10 via-amber-500/5 to-transparent border-b border-amber-500/20">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 dark:text-amber-400 mb-2">
                    <GitFork className="w-3.5 h-3.5 text-amber-500" />
                    <span>知识图谱关联对标：与 “{query}” 互为同类对标</span>
                  </div>
                  <div className="space-y-2">
                    {relationHits.map((rel) => (
                      <div
                        key={rel.id}
                        className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-card/90 border border-border/70 hover:border-amber-500/40 transition-colors shadow-2xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-xs sm:text-sm text-foreground truncate">
                              {rel.sourceSite?.title || '推荐站点'}
                            </span>
                            <span className="text-[11px] text-muted-foreground truncate">
                              与 {rel.targetTitle} 互为对标
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground truncate mt-0.5">
                            {rel.sourceSite?.description || `与 ${rel.targetTitle} 属于同类对标工具`}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 flex-shrink-0">
                          {rel.sourceSite && (
                            <Button asChild size="sm" variant="outline" className="h-7 text-xs px-2.5">
                              <Link href={`/site/${rel.sourceSite.id}`} onClick={() => setIsFocused(false)}>
                                详情
                              </Link>
                            </Button>
                          )}
                          {rel.sourceSite && (
                            <Button asChild size="sm" variant="default" className="h-7 text-xs px-2.5">
                              <a href={safeHref(rel.sourceSite.url)} target="_blank" rel="noopener noreferrer" onClick={() => { const s = rel.sourceSite; if (!s) return; recordOfflineVisit({ id: s.id, title: s.title, href: s.url }); reportClick(s.id, identity) }}>
                                直达
                              </a>
                            </Button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {/* 统一搜索：插件市场命中（语义/关键词由 /api/plugins/search 返回） */}
              {/* 精选专题匹配推荐 */}
              {matchedCollections.length > 0 && (
                <div className="border-b border-border/70 bg-violet-500/5 p-2.5">
                  <div className="flex items-center justify-between px-1 mb-2">
                    <span className="text-xs font-semibold text-violet-700 dark:text-violet-400 flex items-center gap-1.5">
                      <Layers className="h-3.5 w-3.5" />
                      精选专题推荐
                    </span>
                    <Link
                      href="/collections"
                      onClick={() => setIsFocused(false)}
                      className="text-[11px] text-muted-foreground hover:text-primary transition-colors"
                    >
                      查看全部专题 →
                    </Link>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
                    {matchedCollections.map((col) => (
                      <Link
                        key={col.id}
                        href={`/collections/${encodeURIComponent(col.slug)}`}
                        onClick={() => setIsFocused(false)}
                        className="flex items-center gap-2 p-2 rounded-lg border border-violet-500/20 bg-card hover:bg-violet-500/10 transition-colors"
                      >
                        <Layers className="h-4 w-4 text-violet-500 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-foreground truncate">{col.title}</div>
                          {humanizeCollectionDescription(col.description) && (
                            <div className="text-[10px] text-muted-foreground truncate">{humanizeCollectionDescription(col.description)}</div>
                          )}
                        </div>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-500/10 text-violet-700 dark:text-violet-400 shrink-0 font-medium">
                          {col.kind === 'roadmap' ? '路线图' : '专题'}
                        </span>
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {/* 精确命中站点时（如搜 gitlab/github），把站点结果排在插件包之前；否则插件包在前 */}
              {!exactSiteFirst ? pluginSection : null}
              {panel.mode !== 'hidden' ? (
                <div className="py-6 px-3 text-center">
                  <div className="text-muted-foreground text-sm">{panel.title}</div>
                  <div className="text-xs text-muted-foreground mt-1">{panel.hint}</div>
                  {/* 零结果时把语法摆到台面上：空态是用户最可能换写法的时刻。
                      三条都可点：把对应算子的骨架接到当前查询词末尾并聚焦输入框，
                      不清空用户已经打过的词（那不是他要的）。 */}
                  <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-muted-foreground">
                    <span className="shrink-0">换个写法试试：</span>
                    <button
                      type="button"
                      onClick={() => appendSyntaxOperator('@')}
                      className="inline-flex min-h-9 items-center gap-1 rounded-full border border-border/70 bg-background px-3 py-0.5 hover:border-primary/50 hover:text-primary transition-colors cursor-pointer"
                      title="只按类目限定，例如 @开发工具"
                    >
                      <kbd className="font-mono">@分类</kbd>
                      <span>限定类目</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => appendSyntaxOperator('#')}
                      className="inline-flex min-h-9 items-center gap-1 rounded-full border border-border/70 bg-background px-3 py-0.5 hover:border-primary/50 hover:text-primary transition-colors cursor-pointer"
                      title="在查询里用 #标签 限定范围"
                    >
                      <kbd className="font-mono">#标签</kbd>
                      <span>限定范围</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => appendSyntaxOperator('-')}
                      className="inline-flex min-h-9 items-center gap-1 rounded-full border border-border/70 bg-background px-3 py-0.5 hover:border-primary/50 hover:text-primary transition-colors cursor-pointer"
                      title="用 -词 把不想要的结果排除掉，例如 笔记 -广告"
                    >
                      <kbd className="font-mono">-词</kbd>
                      <span>排除关键词</span>
                    </button>
                  </div>
                  {correction ? (
                    <div
                      role="status"
                      className="mt-3 inline-flex flex-wrap items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/10 border border-primary/20 text-xs text-foreground"
                    >
                      <span>已替你纠正为：</span>
                      <button
                        type="button"
                        className="font-bold underline text-primary hover:text-primary/80 cursor-pointer"
                        onClick={() => setQuery(correction.corrected)}
                      >
                        {correction.corrected}
                      </button>
                      <span>不是这个？</span>
                      <button
                        type="button"
                        className="font-medium underline underline-offset-2 text-primary hover:no-underline cursor-pointer"
                        onClick={() => {
                          setNocorrectQuery(correction.original)
                          omni.retry()
                        }}
                      >
                        搜原来的「{correction.original}」
                      </button>
                    </div>
                  ) : didYouMean ? (
                    <div className="mt-3 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/10 border border-primary/20 text-xs text-foreground">
                      <span>💡 您是不是想搜：</span>
                      <button
                        type="button"
                        className="font-bold underline text-primary hover:text-primary/80 cursor-pointer"
                        onClick={() => setQuery(didYouMean)}
                      >
                        {didYouMean}
                      </button>
                      <span>？</span>
                    </div>
                  ) : null}
                  {/* 纠正后隐藏通用建议 chips（协调人决定 1：纠正后仍零结果
                      只留明确出口，不叠泛推荐）；未纠正时照常显示 */}
                  {!correction && suggestions.length > 0 && (
                    <div className="mt-4">
                      <div className="text-xs text-muted-foreground mb-2">试试这些搜索</div>
                      <div className="flex flex-wrap justify-center gap-1.5">
                        {suggestions.map((s) => (
                          <button
                            key={s}
                            className="text-xs px-2.5 py-1 rounded-full bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
                            onClick={() => setQuery(s)}
                          >
                            {s}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {!correction && popular.length > 0 && (
                    <div className="mt-4">
                      <div className="text-xs text-muted-foreground mb-2">热门搜索</div>
                      <div className="flex flex-wrap justify-center gap-1.5">
                        {popular.map((s) => (
                          <button
                            key={s}
                            className="text-xs px-2.5 py-1 rounded-full border border-border text-muted-foreground hover:bg-accent transition-colors"
                            onClick={() => setQuery(s)}
                          >
                            {s}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {panel.actions.length > 0 && (
                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                      {panel.actions.map((action) =>
                        action.external ? (
                          <a
                            key={action.kind}
                            href={safeHref(action.href ?? '', '')}
                            target={linkTarget}
                            rel="noopener noreferrer nofollow"
                            onClick={() => setIsFocused(false)}
                            className="text-xs px-2.5 py-1 rounded-full border border-border text-muted-foreground hover:bg-accent transition-colors inline-flex items-center gap-1"
                          >
                            <ExternalLink className="h-3 w-3" />
                            {action.label}
                          </a>
                        ) : action.href ? (
                          <Link
                            key={action.kind}
                            href={safeHref(action.href)}
                            onClick={() => setIsFocused(false)}
                            className="text-xs px-2.5 py-1 rounded-full border border-border text-muted-foreground hover:bg-accent transition-colors"
                          >
                            {action.label}
                          </Link>
                        ) : (
                          <button
                            key={action.kind}
                            className="text-xs px-2.5 py-1 rounded-full bg-primary/10 text-primary hover:bg-primary/20 transition-colors"
                            onClick={() => runPanelAction(action)}
                          >
                            {action.label}
                          </button>
                        ),
                      )}
                    </div>
                  )}
                  {!degraded && query.trim().length >= 2 && (
                    <div className="mt-2.5 flex flex-wrap justify-center gap-2">
                      <button
                        type="button"
                        onClick={() => switchToAiWithQuery(query.trim())}
                        className="inline-flex items-center gap-1 rounded-full border border-violet-500/30 bg-violet-500/10 px-2.5 py-1 text-xs font-medium text-violet-700 dark:text-violet-300 hover:bg-violet-500/20 transition-colors cursor-pointer"
                      >
                        <Sparkles className="h-3 w-3" />
                        <span>切到同窗「AI 找站」推荐</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => switchToSimilarWithQuery(query.trim())}
                        className="inline-flex items-center gap-1 rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-xs font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 transition-colors cursor-pointer"
                      >
                        <Radar className="h-3 w-3" />
                        <span>去「找相似」挖掘同类平替</span>
                      </button>
                    </div>
                  )}
                  {wantedNote ? (
                    <div className="mt-3 text-[11px] text-muted-foreground">{wantedNote}</div>
                  ) : null}
                  {query.trim() && (
                    <div className="mt-4 pt-3 border-t border-border/40 flex flex-col items-center gap-2">
                      <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                        <ExternalLink className="h-3 w-3 text-primary" />
                        <span>一键全网聚合搜索「{query.trim()}」：</span>
                      </div>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <a
                          href={safeHref(`https://www.google.com/search?q=${encodeURIComponent(query.trim())}`)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setIsFocused(false)}
                          className="text-xs px-2.5 py-1 rounded-lg bg-blue-500/10 text-blue-700 dark:text-blue-400 hover:bg-blue-500/20 border border-blue-500/20 transition-colors font-medium"
                        >
                          Google
                        </a>
                        <a
                          href={safeHref(`https://github.com/search?q=${encodeURIComponent(query.trim())}`)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setIsFocused(false)}
                          className="text-xs px-2.5 py-1 rounded-lg bg-neutral-500/10 text-neutral-800 dark:text-neutral-200 hover:bg-neutral-500/20 border border-neutral-500/20 transition-colors font-medium"
                        >
                          GitHub
                        </a>
                        <a
                          href={safeHref(`https://www.baidu.com/s?wd=${encodeURIComponent(query.trim())}`)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setIsFocused(false)}
                          className="text-xs px-2.5 py-1 rounded-lg bg-rose-500/10 text-rose-700 dark:text-rose-400 hover:bg-rose-500/20 border border-rose-500/20 transition-colors font-medium"
                        >
                          百度
                        </a>
                        <a
                          href={safeHref(`https://www.bing.com/search?q=${encodeURIComponent(query.trim())}`)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setIsFocused(false)}
                          className="text-xs px-2.5 py-1 rounded-lg bg-cyan-500/10 text-cyan-700 dark:text-cyan-400 hover:bg-cyan-500/20 border border-cyan-500/20 transition-colors font-medium"
                        >
                          Bing
                        </a>
                      </div>
                    </div>
                  )}
                </div>
              ) : (


                // 展示列表是重排后的 displayHits（失效站点已剔除、精确名称置顶、
                // 无强匹配时为空→走真空态）。语义联想组（related）单独标注"相关推荐"，
                // 不与主结果混排。
                displayHits.map((hit, displayIndex) => {
                  const site = hit.site
                  if (!site) return null
                  const channels = Object.keys(hit.contributions ?? {})
                  const faved = favorites.isFavorite(site.id)
                  return (
                    <Fragment key={hit.siteId}>
                      {displayIndex === relatedStartIndex && rankedHits.related.length > 0 && (
                        <div className="px-3.5 pt-3 pb-1 flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                          <Sparkles className="h-3 w-3 text-violet-500" />
                          <span>相关推荐</span>
                        </div>
                      )}
                      <div
                        id={`navhub-search-opt-${navIndexById.get('site-' + site.id) ?? -1}`}
                        role="option"
                        data-nav-index={navIndexById.get('site-' + site.id) ?? -1}
                        data-nav-item="site"
                        aria-selected={navIndexById.get('site-' + site.id) === activeIndex}
                        onClick={() => openSiteDetail(hit, displayIndex + 1)}
                        className={`flex items-center gap-3 py-3 px-3 cursor-pointer ${
                          navIndexById.get('site-' + site.id) === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                        }`}
                      >
                      <NavDigitBadge index={navIndexById.get('site-' + site.id) ?? -1} />
                      <div className="flex-shrink-0 w-8 h-8 rounded-md p-1 bg-muted/60 dark:bg-muted/30 border border-border/50 flex items-center justify-center">
                        <SiteFavicon
                          title={site.title}
                          url={site.url}
                          icon={site.iconKey ?? undefined}
                          className="w-full h-full object-contain rounded-xs"
                        />
                      </div>
                      <div className="flex flex-col flex-1 gap-1 min-w-0">
                        <span className="text-sm font-medium truncate flex items-center gap-1.5">
                          <span className="truncate"><Highlighted text={site.title} query={query} /></span>
                          {(() => {
                            const badge = compactDecisionBadge({
                              title: site.title,
                              href: site.url,
                              description: site.description ?? undefined,
                              tags: site.tags,
                              health: site.health,
                            })
                            if (!badge) return null
                            return (
                              <span
                                title={badge.title}
                                className={
                                  badge.tone === 'success'
                                    ? 'shrink-0 rounded-full border border-success/20 bg-success/10 px-1.5 py-px text-[10px] font-medium text-success-foreground'
                                    : badge.tone === 'info'
                                      ? 'shrink-0 rounded-full border border-primary/20 bg-primary/10 px-1.5 py-px text-[10px] font-medium text-primary'
                                      : 'shrink-0 rounded-full border border-border/60 bg-muted px-1.5 py-px text-[10px] font-medium text-muted-foreground'
                                }
                              >
                                {badge.label}
                              </span>
                            )
                          })()}
                        </span>
                        {site.description && (
                          <span className="text-xs text-muted-foreground truncate">
                            <Highlighted text={site.description} query={query} />
                          </span>
                        )}
                        <div className="flex items-center gap-1 flex-wrap">
                          {(site.status === 'broken' || site.health?.ok === false) && (
                            <>
                              <span
                                className="text-xs px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 font-medium border border-amber-500/20 inline-flex items-center gap-1"
                                title="检测到站点当前可能无法直接访问，已就绪 Wayback 时光机自愈镜像"
                              >
                                <Clock className="w-2.5 h-2.5 text-amber-500" />
                                <span>快照自愈</span>
                              </span>
                              <WaybackHealAction
                                siteId={site.id}
                                onHealed={(id, url) => omni.patchHit(id, { url, status: 'active' })}
                                onToast={(kind, title, description) =>
                                  toast({ title, description, variant: kind === 'error' ? 'destructive' : undefined })
                                }
                              />
                            </>
                          )}
                          {channels.map((c) => (
                            <span
                              key={c}
                              className="text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground"
                              title={c === 'personal' ? '来自你近 30 天的点击与收藏偏好（可在「偏好设置」查看或清理画像）' : undefined}
                            >
                              {(Object.hasOwn(CHANNEL_LABELS, c) ? CHANNEL_LABELS[c] : undefined) ?? c}
                            </span>
                          ))}
            <AlgorithmHudBadge contributions={hit.contributions} />
                          {site.tags?.slice(0, 3).map((t) => (
                            <span key={t} className="text-xs px-2 py-0.5 rounded bg-primary/10 text-primary">{t}</span>
                          ))}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors cursor-pointer"
                          title={`复制 ${site.title} 网址`}
                          aria-label={`复制 ${site.title} 网址`}
                          onClick={async (e) => {
                            e.stopPropagation()
                            const res = await copyText(site.url)
                            if (res.ok) {
                              toast({ title: '已复制网址', description: site.url })
                            } else {
                              toast(copyFailureToast(res))
                            }
                          }}
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md p-1.5 text-muted-foreground hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors cursor-pointer"
                          title={`直达「${site.title}」官网`}
                          aria-label={`直达 ${site.title} 官网`}
                          onClick={(e) => {
                            e.stopPropagation()
                            openSite(hit, displayIndex + 1)
                          }}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md p-1.5 text-muted-foreground hover:bg-primary/10 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring transition-colors cursor-pointer"
                          title={`查找与「${site.title}」相似的网站与平替`}
                          aria-label={`查找与 ${site.title} 相似的网站`}
                          onClick={(e) => {
                            e.stopPropagation()
                            let host = site.title
                            try {
                              host = new URL(site.url).hostname.replace(/^www\./, '')
                            } catch {
                              host = site.title
                            }
                            switchToSimilarWithQuery(host || site.title)
                          }}
                        >
                          <Radar className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md p-1.5 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer"
                          title={faved ? '取消收藏' : '收藏'}
                          aria-label={faved ? `取消收藏 ${site.title}` : `收藏 ${site.title}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            // 存储读不出来时写入会被拒绝（为了不覆盖原数据）：必须说出来
                            if (favorites.storageBlocked) {
                              toast({ title: '这一下没能保存', description: favorites.storageBlocked, variant: 'destructive' })
                              return
                            }
                            void favorites.toggle({
                              siteId: site.id, title: site.title, href: site.url,
                              icon: site.iconKey ?? undefined, description: site.description ?? undefined,
                            })
                          }}
                        >
                          <Star className={'h-4 w-4 ' + (faved ? 'fill-primary text-primary' : 'text-muted-foreground')} />
                        </button>
                      </div>
                      </div>
                    </Fragment>
                  )
                })
              )}
              {exactSiteFirst ? pluginSection : null}
              {showResults && displayHits.length > 0 && hasMore && (
                <div className="p-2 border-t">
                  <button
                    className="w-full text-xs py-2 rounded-md bg-muted hover:bg-accent text-muted-foreground transition-colors disabled:opacity-50"
                    onClick={loadMore}
                    disabled={loadingMore}
                  >
                    {loadingMore
                      ? '加载中…'
                      : moreFailed
                        ? `再试一次（已显示 ${displayHits.length} 条）`
                        : `加载更多（已显示 ${displayHits.length} 条）`}
                  </button>
                  {moreFailed && (
                    <p className="pt-1.5 text-[11px] text-amber-700 dark:text-amber-400">
                      下一页没加载成功（请求失败，不是没有更多了）。已显示的 {displayHits.length} 条仍然可用，点上面按钮可再试。
                    </p>
                  )}
                </div>
              )}
              {showResults && query.trim() && prunedRecall.count > 0 && (
                <div
                  data-search-penetration-recall=""
                  className="border-t border-amber-500/30 bg-amber-500/10 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                >
                  <div className="flex items-center gap-1.5 text-amber-800 dark:text-amber-300 font-medium min-w-0">
                    <span>
                      🔍 在您已删减的功能/分类中匹配到 {prunedRecall.count} 个结果
                      {prunedRecall.titles.length > 0
                        ? `（${prunedRecall.titles.slice(0, 2).join('、')}）`
                        : ''}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        featureMask.setBypassMaskTemporarily(true)
                        setIsFocused(false)
                        toast({
                          title: '👁️ 已开启完整版临时透视',
                          description: '已临时展现所有已删减分类与站点，您的精简掩码配置未丢失。',
                        })
                      }}
                      className="px-2 py-0.5 rounded-md bg-background/80 hover:bg-background text-foreground border border-border/70 text-[11px] font-medium transition-colors cursor-pointer"
                    >
                      点击临时查看
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        for (const item of prunedRecall.matchedTrashItems) {
                          featureMask.restoreFeature(item.id)
                          if (item.level === 'L2_CATEGORY') {
                            unhideCategory(stripFeaturePrefix(item.id))
                          }
                        }
                        for (const siteId of prunedRecall.matchedPrunedSiteIds) {
                          featureMask.restoreFeature(`site:${siteId}`)
                        }
                        toast({
                          title: `✨ 已恢复 ${prunedRecall.count} 项已删减的功能/站点`,
                          description: '对应模块与站点已无损还原至原位。',
                        })
                      }}
                      className="px-2 py-0.5 rounded-md bg-primary text-primary-foreground hover:opacity-90 text-[11px] font-semibold transition-opacity cursor-pointer"
                    >
                      一键恢复
                    </button>
                  </div>
                </div>
              )}
              {showResults && query.trim() && displayHits.length > 0 && (
                <div className="border-t border-border/60 bg-muted/10 px-2 py-1.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground flex-wrap">
                    <span className="inline-flex items-center gap-1">
                      <ExternalLink className="h-3 w-3 text-primary shrink-0" />
                      <span>全网搜索：</span>
                    </span>
                    <a
                      href={safeHref(`https://www.google.com/search?q=${encodeURIComponent(query.trim())}`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setIsFocused(false)}
                      className="px-1.5 py-0.5 rounded text-[11px] bg-blue-500/10 text-blue-700 dark:text-blue-400 hover:bg-blue-500/20 font-medium"
                    >
                      Google
                    </a>
                    <a
                      href={safeHref(`https://github.com/search?q=${encodeURIComponent(query.trim())}`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setIsFocused(false)}
                      className="px-1.5 py-0.5 rounded text-[11px] bg-neutral-500/10 text-neutral-800 dark:text-neutral-200 hover:bg-neutral-500/20 font-medium"
                    >
                      GitHub
                    </a>
                    <a
                      href={safeHref(`https://www.baidu.com/s?wd=${encodeURIComponent(query.trim())}`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setIsFocused(false)}
                      className="px-1.5 py-0.5 rounded text-[11px] bg-rose-500/10 text-rose-700 dark:text-rose-400 hover:bg-rose-500/20 font-medium"
                    >
                      百度
                    </a>
                    <a
                      href={safeHref(`https://www.bing.com/search?q=${encodeURIComponent(query.trim())}`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setIsFocused(false)}
                      className="px-1.5 py-0.5 rounded text-[11px] bg-cyan-500/10 text-cyan-700 dark:text-cyan-400 hover:bg-cyan-500/20 font-medium"
                    >
                      Bing
                    </a>
                  </div>
                  <Link
                    href={searchHref({ q: query })}
                    onClick={() => setIsFocused(false)}
                    className="flex items-center justify-center gap-1 rounded-md py-1 text-xs text-primary/90 transition-colors hover:bg-primary/5 hover:text-primary shrink-0"
                  >
                    查看全部结果
                    <ArrowRight className="h-3 w-3" aria-hidden />
                  </Link>
                </div>
              )}
            </CommandList>
          </Command>
          {activePreview && (
            <div
              data-testid="search-preview"
              role="dialog"
              aria-label={`速览：${activePreview.title}`}
              onClick={() => {
                const el = activeIndex >= 0 ? findOptionElement(activeIndex) : null
                if (el) el.click()
              }}
              className="absolute inset-x-3 bottom-11 z-30 cursor-pointer rounded-xl border border-border bg-popover p-3 shadow-2xl"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="min-w-0 flex-1 truncate text-sm font-semibold">{activePreview.title}</span>
                <button
                  type="button"
                  aria-label="关闭速览"
                  onClick={(ev) => {
                    ev.stopPropagation()
                    setPreviewOpen(false)
                  }}
                  className="shrink-0 rounded-full p-0.5 text-muted-foreground hover:bg-muted"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              {activePreview.description && (
                <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{activePreview.description}</p>
              )}
              {activePreview.url && (
                <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">{activePreview.url}</p>
              )}
              <p className="mt-2 text-[11px] text-muted-foreground">Enter 打开 · Esc 关闭速览</p>
            </div>
          )}
        <SearchPanelBottomBar onEnterCommand={enterCommandMode} />
        </div>
      )}
    </>
  )
}

