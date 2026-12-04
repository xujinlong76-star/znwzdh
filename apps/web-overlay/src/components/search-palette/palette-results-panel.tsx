'use client'

/**
 * SearchPalette 结果面板（2026-12-03 巨型组件拆分批一抽取）：
 * 有查询词时的结果列表——建议/快捷链接/DIY/场景/收藏/操作/工具/
 * 分面/关联/插件/专题/站点分组与零结果出口。纯展示组件，
 * 行为与原内联 JSX 逐字一致；富卡片保持动态导入（不进首屏包）。
 */
import { Fragment, type ReactNode, type RefObject } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import {
  ArrowRight,
  Clock,
  ExternalLink,
  GitFork,
  Layers,
  LayoutTemplate,
  Loader2,
  Moon,
  Radar,
  Sparkles,
  Star,
  Sun,
  Wrench,
  Zap,
} from 'lucide-react'
import { AlgorithmHudBadge } from '../algorithm-hud-badge'
import { SiteFavicon } from '@/components/site-favicon'
import { Button } from '@/registry/new-york/ui/button'
import { Command, CommandList } from '@/registry/new-york/ui/command'
import type { useToast } from '@/components/ui/use-toast'
import type { useFavorites } from '@/hooks/useFavorites'
import { detectDiscoveryIntent } from '@/lib/search-discovery-intent'
import { stripFeaturePrefix, useFeatureMask } from '@/lib/modular/feature-mask-store'
import type { useHomeDIY } from '@/lib/modular/use-home-diy'
import type { DiyPaletteActionItem } from '@/lib/modular/diy-palette-actions'
import { safeHref } from '@/lib/safe-url'
import { planSearchPanel } from '@/lib/search-panel'
import { relaxedPricingNotice, searchHref } from '@/lib/search-page'
import {
  CHANNEL_LABELS,
  DIY_ACTION_ICONS,
  Highlighted,
  NavDigitBadge,
  PALETTE_ACTION_ICONS,
  PALETTE_TOOL_ICONS,
  PaletteFooterHint,
  PaletteSyntaxHint,
  parseOmniCommand,
} from './palette-primitives'
import type { useDiscoveryModes } from './use-discovery-modes'
import type { usePaletteActions } from './use-palette-actions'
import type { usePaletteIntents } from './use-palette-intents'
import type { usePaletteKeyboard } from './use-palette-keyboard'
import type { useSearchFetch } from './use-search-fetch'
import { PaletteCommandGroups, PaletteFacetSections } from './palette-results-sections'


type Intents = ReturnType<typeof usePaletteIntents>
type Actions = ReturnType<typeof usePaletteActions>
type Keyboard = ReturnType<typeof usePaletteKeyboard>
type Fetch = ReturnType<typeof useSearchFetch>
type Modes = ReturnType<typeof useDiscoveryModes>

export interface PaletteResultsPanelProps {
  unifiedModeHeader: ReactNode
  pluginSectionNode: ReactNode
  resultsPanelRef: RefObject<HTMLDivElement | null>
  query: string
  panel: ReturnType<typeof planSearchPanel>
  omniCommand: ReturnType<typeof parseOmniCommand>
  searchIntentHint: ReturnType<typeof detectDiscoveryIntent>
  appendSyntaxOperator: (op: '#' | '@' | '-') => void
  favorites: ReturnType<typeof useFavorites>
  featureMask: ReturnType<typeof useFeatureMask>
  toast: ReturnType<typeof useToast>['toast']
  theme: string | undefined
  resolvedTheme: string | undefined
  unhideCategory: ReturnType<typeof useHomeDIY>['unhideCategory']
  switchToAiWithQuery: Modes['switchToAiWithQuery']
  switchToSimilarWithQuery: Modes['switchToSimilarWithQuery']
  setQuery: (q: string) => void
  setIsFocused: (v: boolean) => void
  prunedRecall: Intents['prunedRecall']
  speculativeResult: Intents['speculativeResult']
  comparisonMatrix: Intents['comparisonMatrix']
  architectureRecipe: Intents['architectureRecipe']
  aiComparisonMatrix: Intents['aiComparisonMatrix']
  aiComparisonLoading: Intents['aiComparisonLoading']
  aiRecipe: Intents['aiRecipe']
  aiRecipeLoading: Intents['aiRecipeLoading']
  actionIntentData: Intents['actionIntentData']
  actionIntentLoading: Intents['actionIntentLoading']
  triggerAiRecipe: Intents['triggerAiRecipe']
  wantedNote: Intents['wantedNote']
  runPanelAction: Intents['runPanelAction']
  suggestionGroups: Intents['suggestionGroups']
  applySuggestion: Intents['applySuggestion']
  openSite: Intents['openSite']
  linkTarget: Intents['linkTarget']
  matchedDiyActions: Actions['matchedDiyActions']
  handleDiyAction: Actions['handleDiyAction']
  matchedSceneActions: Actions['matchedSceneActions']
  handleSceneAction: Actions['handleSceneAction']
  matchedPaletteFavorites: Actions['matchedPaletteFavorites']
  openFavorite: Actions['openFavorite']
  matchedPaletteActions: Actions['matchedPaletteActions']
  handlePaletteAction: Actions['handlePaletteAction']
  matchedPaletteTools: Actions['matchedPaletteTools']
  handlePaletteTool: Actions['handlePaletteTool']
  matchedPaletteQuicklinks: Actions['matchedPaletteQuicklinks']
  openQuicklink: Actions['openQuicklink']
  quicklinkMatch: Actions['quicklinkMatch']
  activeIndex: Keyboard['activeIndex']
  showResults: Keyboard['showResults']
  pluginItems: Keyboard['pluginItems']
  rankedHits: Keyboard['rankedHits']
  displayHits: Keyboard['displayHits']
  relatedStartIndex: Keyboard['relatedStartIndex']
  exactSiteFirst: Keyboard['exactSiteFirst']
  navItems: Keyboard['navItems']
  navIndexById: Keyboard['navIndexById']
  correction: Fetch['correction']
  degraded: Fetch['degraded']
  didYouMean: Fetch['didYouMean']
  excludedTerms: Fetch['excludedTerms']
  fallbackHint: Fetch['fallbackHint']
  hasMore: Fetch['hasMore']
  inferredCategory: Fetch['inferredCategory']
  inferredFacets: Fetch['inferredFacets']
  inferredTag: Fetch['inferredTag']
  loadMore: Fetch['loadMore']
  loadingMore: Fetch['loadingMore']
  matchedCollections: Fetch['matchedCollections']
  moreFailed: Fetch['moreFailed']
  popular: Fetch['popular']
  queryExpansion: Fetch['queryExpansion']
  relationHits: Fetch['relationHits']
  relaxedFacets: Fetch['relaxedFacets']
  semanticAvailable: Fetch['semanticAvailable']
  suggestions: Fetch['suggestions']
  setNocorrectQuery: Fetch['setNocorrectQuery']
  setRetryToken: Fetch['setRetryToken']
}

export function PaletteResultsPanel(props: PaletteResultsPanelProps) {
  const {
    prunedRecall,
    speculativeResult,
    comparisonMatrix,
    architectureRecipe,
    aiComparisonMatrix,
    aiComparisonLoading,
    aiRecipe,
    aiRecipeLoading,
    actionIntentData,
    actionIntentLoading,
    triggerAiRecipe,
    wantedNote,
    runPanelAction,
    suggestionGroups,
    applySuggestion,
    openSite,
    linkTarget,
    matchedDiyActions,
    handleDiyAction,
    matchedSceneActions,
    handleSceneAction,
    matchedPaletteFavorites,
    openFavorite,
    matchedPaletteActions,
    handlePaletteAction,
    matchedPaletteTools,
    handlePaletteTool,
    matchedPaletteQuicklinks,
    openQuicklink,
    quicklinkMatch,
    activeIndex,
    showResults,
    pluginItems,
    rankedHits,
    displayHits,
    relatedStartIndex,
    exactSiteFirst,
    navItems,
    navIndexById,
    correction,
    degraded,
    didYouMean,
    excludedTerms,
    fallbackHint,
    hasMore,
    inferredCategory,
    inferredFacets,
    inferredTag,
    loadMore,
    loadingMore,
    matchedCollections,
    moreFailed,
    popular,
    queryExpansion,
    relationHits,
    relaxedFacets,
    semanticAvailable,
    suggestions,
    setNocorrectQuery,
    setRetryToken,
    unifiedModeHeader,
    pluginSectionNode,
    resultsPanelRef,
    query,
    panel,
    omniCommand,
    searchIntentHint,
    appendSyntaxOperator,
    favorites,
    featureMask,
    toast,
    theme,
    resolvedTheme,
    unhideCategory,
    switchToAiWithQuery,
    switchToSimilarWithQuery,
    setQuery,
    setIsFocused,
  } = props
  return (
    <div id="navhub-search-results-panel" ref={resultsPanelRef} className="fixed inset-x-3 top-[calc(3.75rem+max(env(safe-area-inset-top,0px),0px))] sm:absolute sm:inset-x-auto sm:top-full sm:left-0 sm:w-[min(660px,calc(100vw-2rem))] md:w-[min(680px,calc(100vw-19rem))] mt-0 sm:mt-2.5 bg-popover text-popover-foreground border border-border rounded-xl shadow-2xl ring-1 ring-black/5 dark:ring-white/10 z-50 max-h-[min(75vh,calc(100dvh-120px))] flex flex-col overflow-hidden animate-in fade-in-50 zoom-in-95 duration-150">
      {unifiedModeHeader}
      <PaletteSyntaxHint />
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
      <Command className="border-0 shadow-none flex-1 overflow-hidden" shouldFilter={false}>
        <CommandList className="max-h-[min(75vh,calc(100dvh-120px))] overflow-y-auto">
          {degraded && panel.mode !== 'outage' && (
            <div className="px-3 py-2 text-xs text-amber-700 dark:text-amber-400 border-b flex items-center justify-between gap-2">
              <span>
                {displayHits.length > 0
                  ? '检索服务暂时不可用，已降级；下面结果可能不完整。'
                  : '站点检索这次没能问成功，下面的结果不保证覆盖；插件结果不受影响。'}
              </span>
              <button
                className="underline underline-offset-2 hover:no-underline shrink-0"
                onClick={() => setRetryToken((n) => n + 1)}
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
          <PaletteCommandGroups
            actionIntentData={actionIntentData}
            actionIntentLoading={actionIntentLoading}
            activeIndex={activeIndex}
            aiComparisonLoading={aiComparisonLoading}
            aiComparisonMatrix={aiComparisonMatrix}
            aiRecipe={aiRecipe}
            aiRecipeLoading={aiRecipeLoading}
            applySuggestion={applySuggestion}
            architectureRecipe={architectureRecipe}
            comparisonMatrix={comparisonMatrix}
            handleDiyAction={handleDiyAction}
            handlePaletteAction={handlePaletteAction}
            handlePaletteTool={handlePaletteTool}
            handleSceneAction={handleSceneAction}
            matchedDiyActions={matchedDiyActions}
            matchedPaletteActions={matchedPaletteActions}
            matchedPaletteFavorites={matchedPaletteFavorites}
            matchedPaletteQuicklinks={matchedPaletteQuicklinks}
            matchedPaletteTools={matchedPaletteTools}
            matchedSceneActions={matchedSceneActions}
            navIndexById={navIndexById}
            navItems={navItems}
            openFavorite={openFavorite}
            openQuicklink={openQuicklink}
            query={query}
            resolvedTheme={resolvedTheme}
            setIsFocused={setIsFocused}
            speculativeResult={speculativeResult}
            suggestionGroups={suggestionGroups}
            theme={theme}
            triggerAiRecipe={triggerAiRecipe}
          />
          <PaletteFacetSections
            excludedTerms={excludedTerms}
            inferredCategory={inferredCategory}
            inferredFacets={inferredFacets}
            inferredTag={inferredTag}
            matchedCollections={matchedCollections}
            query={query}
            queryExpansion={queryExpansion}
            relationHits={relationHits}
            setIsFocused={setIsFocused}
          />
          {/* 精确命中站点时（如搜 gitlab/github），把站点结果排在插件包之前；否则插件包在前 */}
          {!exactSiteFirst ? pluginSectionNode : null}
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
                  className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-background px-2 py-0.5 hover:border-primary/50 hover:text-primary transition-colors cursor-pointer"
                  title="只按类目限定，例如 @开发工具"
                >
                  <kbd className="font-mono">@分类</kbd>
                  <span>限定类目</span>
                </button>
                <button
                  type="button"
                  onClick={() => appendSyntaxOperator('#')}
                  className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-background px-2 py-0.5 hover:border-primary/50 hover:text-primary transition-colors cursor-pointer"
                  title="在查询里用 #标签 限定范围"
                >
                  <kbd className="font-mono">#标签</kbd>
                  <span>限定范围</span>
                </button>
                <button
                  type="button"
                  onClick={() => appendSyntaxOperator('-')}
                  className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-background px-2 py-0.5 hover:border-primary/50 hover:text-primary transition-colors cursor-pointer"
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
                      setRetryToken((n) => n + 1)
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
                    onClick={() => openSite(hit)}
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
                    <span className="text-sm font-medium truncate">
                      <Highlighted text={site.title} query={query} />
                    </span>
                    {site.description && (
                      <span className="text-xs text-muted-foreground truncate">
                        <Highlighted text={site.description} query={query} />
                      </span>
                    )}
                    <div className="flex items-center gap-1 flex-wrap">
                      {(site.status === 'broken' || site.health?.ok === false) && (
                        <span
                          className="text-xs px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400 font-medium border border-amber-500/20 inline-flex items-center gap-1"
                          title="检测到站点当前可能无法直接访问，已就绪 Wayback 时光机自愈镜像"
                        >
                          <Clock className="w-2.5 h-2.5 text-amber-500" />
                          <span>快照自愈</span>
                        </span>
                      )}
                      {channels.map((c) => (
                        <span
                          key={c}
                          className="text-xs px-2 py-0.5 rounded bg-muted text-muted-foreground"
                          title={c === 'personal' ? '来自你近 30 天的点击与收藏偏好（可在「偏好设置」查看或清理画像）' : undefined}
                        >
                          {CHANNEL_LABELS[c] ?? c}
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
          {exactSiteFirst ? pluginSectionNode : null}
          {/* 键盘提示：能力存在但没人知道，等于不存在（桌面端才显示） */}
          {(displayHits.length > 0 || pluginItems.length > 0 || matchedPaletteFavorites.length > 0 || matchedPaletteActions.length > 0 || matchedPaletteTools.length > 0) && (
            <div className="hidden sm:flex sm:pointer-coarse:hidden items-center gap-3 border-t border-border/60 bg-muted/20 px-3 py-1.5 text-[10px] text-muted-foreground">
              <PaletteFooterHint />
            </div>
          )}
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
    </div>
  )
}
