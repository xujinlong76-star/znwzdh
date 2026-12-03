'use client'

/**
 * SearchPalette —— 接入中枢混合检索引擎的命令面板。
 *
 * 与上游 search-bar 的区别：上游只在客户端对 navigation.json 做 includes() 过滤，
 * 拼音 / 语义 / BM25 / 个性化全部闲置。本组件把同一个 ⌘K 面板接到
 * /api/search 上，四路召回 + RRF 融合的结果直接可用。
 *
 * 工程要点：
 *  - 防抖 200ms + AbortController 取消在途请求（快打字不抖动、不竞态）
 *  - 结果带通道徽标（exact/fts/pinyin/semantic/personal）与语义可用性提示
 *  - 中枢不可用时明示降级，而不是假装"没有结果"
 *  - 空查询展示最近搜索（服务端历史，匿名 anonId 也可用）
 */

import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import dynamic from 'next/dynamic'
import { planSearchPanel } from '@/lib/search-panel'
import { openCopilot } from '@/lib/ai-entry'
import { detectDiscoveryIntent } from '@/lib/search-discovery-intent'
import { SearchPaletteAiTab } from '@/components/search/search-palette-ai-tab'
import { SearchPaletteSimilarTab } from '@/components/search/search-palette-similar-tab'
import { getIdentity } from '@/lib/identity'
import { useFavorites } from '@/hooks/useFavorites'
import { useToast } from '@/components/ui/use-toast'
import type { SiteConfig } from '@/types/site'
import { useUserPreferences } from '@/lib/user-preferences'
import { getModifierKey } from '@/lib/platform'
import { useFeatureMask } from '@/lib/modular/feature-mask-store'
import { useHomeDIY } from '@/lib/modular/use-home-diy'
import { useDensity } from '@/components/density-provider'
import { useTheme } from 'next-themes'



/** 添加自定义站点弹窗（P1 #8）：与 navigation-content 同款懒加载，Radix Dialog 不进首屏 */
const AddSiteDialog = dynamic(
  () => import('@/components/add-site-dialog').then((m) => m.AddSiteDialog),
  { ssr: false }
)
import { parseOmniCommand } from './search-palette/palette-primitives'
export { NavDigitBadge, PaletteFooterHint, PaletteSyntaxHint, parseOmniCommand } from './search-palette/palette-primitives'
import { useDiscoveryModes } from './search-palette/use-discovery-modes'
import { useSearchFetch } from './search-palette/use-search-fetch'
import { useRecentSearches } from './search-palette/use-recent-searches'
import { usePaletteActions } from './search-palette/use-palette-actions'
import { usePaletteIntents } from './search-palette/use-palette-intents'
import { usePaletteKeyboard } from './search-palette/use-palette-keyboard'
import { PaletteEmptyPanel } from './search-palette/palette-empty-panel'
import { PaletteResultsPanel } from './search-palette/palette-results-panel'
import { PaletteInputRow, PaletteModeHeader, PalettePluginSection } from './search-palette/palette-chrome'


interface SearchPaletteProps {
  siteConfig?: SiteConfig
  /** 类目筛选（侧栏点击类目时带入） */
  categoryId?: string
  placeholder?: string
  /** 按需挂载后自动聚焦，承接轻量搜索入口的点击与 / 快捷键。 */
  autoFocus?: boolean
  /** 快捷键在 chunk 到达前发出的 AI / 相似模式意图。 */
  initialDiscoveryMode?: 'ai' | 'similar'
  /** 三合一搜索窗「大窗工作台 / VS 深度横评」回调，由首页顶栏透传打开 AiFinderDialog */
  onOpenDiscoveryDialog?: (mode?: 'ai' | 'similar', initialQuery?: string) => void
}


export function SearchPalette({ siteConfig, categoryId, placeholder = '搜索导航…（中文 / 拼音 / 语义）（按 / 快速搜索）', autoFocus = false, initialDiscoveryMode, onOpenDiscoveryDialog }: SearchPaletteProps) {
  const [query, setQuery] = useState('')
  const [isFocused, setIsFocused] = useState(false)
  /** 知识图谱对标与实体关联方案命中 */
  const [modKey, setModKey] = useState<string>('⌘')
  useEffect(() => {
    setModKey(getModifierKey())
  }, [])
  const searchRef = useRef<HTMLDivElement>(null)
  const resultsPanelRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const {
    aiMode,
    similarMode,
    aiAutoRun,
    similarSubmitReq,
    setSimilarSubmitReq,
    similarKeyNavRef,
    activeDiscoveryTab,
    effectivePlaceholder,
    selectDiscoveryTab,
    toggleAiMode,
    toggleSimilarMode,
    switchToSimilarWithQuery,
    switchToAiWithQuery,
    applyModeFromInput,
  } = useDiscoveryModes({ initialDiscoveryMode, placeholder, setQuery, setIsFocused, inputRef })
  useEffect(() => {
    if (!autoFocus) return
    setIsFocused(true)
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [autoFocus])
  const identity = useMemo(() => getIdentity(), [])
  const favorites = useFavorites()
  const { toast } = useToast()
  const preferences = useUserPreferences()
  const featureMask = useFeatureMask()
  const {
    hits,
    pluginHits,
    pluginLoading,
    pluginFailed,
    pluginSemanticFallback,
    allCollections,
    matchedCollections,
    loading,
    degraded,
    semanticAvailable,
    hasMore,
    loadingMore,
    moreFailed,
    suggestions,
    popular,
    fallbackHint,
    relaxedFacets,
    relationHits,
    inferredFacets,
    inferredTag,
    inferredCategory,
    excludedTerms,
    didYouMean,
    correction,
    nocorrectQuery,
    setNocorrectQuery,
    queryExpansion,
    retryToken,
    setRetryToken,
    abortRef,
    moreAbortRef,
    debounceRef,
    isComposingRef,
    skipDebounceRef,
    pinyinReady,
    loadMore,
  } = useSearchFetch({ query, categoryId, identity, isFocused, favoritesItemsLength: favorites.items.length })
  const {
    recent,
    recentVisits,
    recentDegraded,
    confirmClearRecent,
    handleDeleteRecent,
    handleClearRecent,
    mruNormBySiteId,
    orderedRecentVisits,
  } = useRecentSearches({ identity, isFocused, query, toast })
  const {
    unhideCategory,
    isEditingLayout,
    toggleEditingLayout,
    applyDIYPreset,
    exportPresetToUrlHash,
    stageImportForConfirm,
    resetDIYConfig,
    customCategories,
    addSiteToCustomCategory,
  } = useHomeDIY()
  /** 卡片密度住在用户偏好里（不在 DIY 配置里）：预设应用时当回调传给 applyDIYPreset */
  const { setDensity, cycleDensity, densityLabel } = useDensity()
  /** 主题切换（P1 #8）：与 ModeToggle 同一个 next-themes，不另起状态 */
  const { theme, resolvedTheme, setTheme } = useTheme()
  const {
    elderOn,
    addSiteOpen,
    setAddSiteOpen,
    addSiteTitle,
    setAddSiteTitle,
    addSiteHref,
    setAddSiteHref,
    addSiteDesc,
    setAddSiteDesc,
    addSiteTargetCatId,
    setAddSiteTargetCatId,
    addSiteSuggestion,
    diyImportInputRef,
    handleDiyAction,
    handleDiyImportFile,
    handlePaletteAction,
    handlePaletteTool,
    openFavorite,
    openQuicklink,
    handleAddCustomSiteSubmit,
    matchedDiyActions,
    matchedSceneActions,
    handleSceneAction,
    matchedPaletteActions,
    matchedPaletteTools,
    quicklinkBySiteId,
    quicklinkMatch,
    matchedPaletteQuicklinks,
    matchedPaletteFavorites,
    emptyPanelActions,
    emptyPanelFavorites,
  } = usePaletteActions({
    query,
    identity,
    favorites,
    toast,
    setQuery,
    setIsFocused,
    inputRef,
    hits,
    mruNormBySiteId,
    pinyinReady,
    diy: {
      isEditingLayout,
      toggleEditingLayout,
      applyDIYPreset,
      exportPresetToUrlHash,
      stageImportForConfirm,
      resetDIYConfig,
      customCategories,
      addSiteToCustomCategory,
    },
    density: { setDensity, cycleDensity, densityLabel },
    themeState: { theme, resolvedTheme, setTheme },
  })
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
    createOpen,
    setCreateOpen,
    createForm,
    setCreateForm,
    runPanelAction,
    handleCreateFavoriteSubmit,
    suggestionGroups,
    applySuggestion,
    openSite,
    linkTarget,
  } = usePaletteIntents({
    query,
    identity,
    favorites,
    toast,
    featureMask,
    hits,
    speculativeZeroRttEnabled: preferences.speculativeZeroRttEnabled,
    correction,
    recent,
    allCollections,
    suggestions,
    siteLinkTarget: siteConfig?.navigation?.linkTarget,
    setQuery,
    setIsFocused,
    setRetryToken,
    inputRef,
  })
  const {
    activeIndex,
    showResults,
    pluginItems,
    rankedHits,
    displayHits,
    relatedStartIndex,
    exactSiteFirst,
    navItems,
    navIndexById,
    onSearchKeyDown,
  } = usePaletteKeyboard({
    query,
    isFocused,
    hits,
    pluginHits,
    suggestionGroups,
    matchedPaletteQuicklinks,
    matchedDiyActions,
    matchedSceneActions,
    matchedPaletteFavorites,
    matchedPaletteActions,
    matchedPaletteTools,
    aiMode,
    similarMode,
    similarKeyNavRef,
    setSimilarSubmitReq,
    quicklinkMatch,
    openQuicklink,
    toast,
    setIsFocused,
    inputRef,
    resultsPanelRef,
  })






  /* 点击外部关闭 */
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) setIsFocused(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  /* 呼出键归 SpotlightModal 一处处理（它是超级控制台唯一的入口，没有别的按钮能开它）。
     原来这里也挂一个 keydown 抢焦点：同一次 ⌘K 既开弹窗又聚焦内联框，
     第二个按键还会把刚开的弹窗 toggle 掉 —— 用户看到的是快捷键失灵。
     内联面板只保留「在自己有焦点时 Esc 收起」。 */
  useEffect(() => {
    if (!isFocused) return
    const onKey = (e: KeyboardEvent) => {
      const isEsc = e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27
      if (!isEsc) return
      const activeEl = document.activeElement
      const inSearch = Boolean(activeEl && searchRef.current?.contains(activeEl))
      const hasOpenModal = Boolean(document.querySelector('[role="dialog"][data-state="open"]'))
      // 只有「焦点在搜索容器内」或「没有其它模态弹窗且未落入其它表单控件」时响应 Esc，
      // 既解决点击面板 Tab/按钮后 Esc 失效，又不劫持其它模态框的 Esc。
      if (hasOpenModal) return
      if (!inSearch && activeEl && activeEl !== document.body && activeEl !== document.documentElement) return
      e.preventDefault()
      e.stopPropagation()
      setIsFocused(false)
      inputRef.current?.blur()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true })
  }, [isFocused])























  const panel = planSearchPanel({
    loading: loading || pluginLoading,
    degraded,
    // 展示口径：只计站点（displayHits）。插件是独立通道——插件命中不能掩盖"没有找到相关站点"，
    // 否则无意义词因插件按单字弱匹配（如"站"）命中而永远看不到站点空态。
    // 插件结果仍在独立区块展示；站点空态只回答"有没有找到站点"。
    hitCount: displayHits.length,
    query,
    hasWidgetResult: Boolean(
      speculativeResult ||
      comparisonMatrix ||
      architectureRecipe ||
      relationHits.length > 0 ||
      didYouMean ||
      inferredTag ||
      inferredCategory ||
      excludedTerms.length > 0 ||
      Object.keys(inferredFacets).length > 0
    ),
    searchEngine: preferences.defaultSearchEngine,
  })

  const omniCommand = useMemo(() => parseOmniCommand(query), [query])
  const searchIntentHint = useMemo(
    () => (activeDiscoveryTab === 'search' ? detectDiscoveryIntent(query) : null),
    [activeDiscoveryTab, query],
  )

  /**
   * 零结果引导里三个语法芯片的统一行为：把算子骨架追加到现有查询词末尾并聚焦输入框，
   * 用户接着打标签/类目/排除词即可。不直接替换查询词——那不是用户想要的，
   * 无提示地清掉他已经打过的词更糟。
   */
  const appendSyntaxOperator = (op: '#' | '@' | '-') => {
    setQuery((prev) => {
      const base = prev.trimEnd()
      return base ? `${base} ${op}` : op
    })
    inputRef.current?.focus()
  }

  const unifiedModeHeader = (
    <PaletteModeHeader
      activeDiscoveryTab={activeDiscoveryTab}
      selectDiscoveryTab={selectDiscoveryTab}
      query={query}
      inputRef={inputRef}
      onOpenDiscoveryDialog={onOpenDiscoveryDialog}
      setIsFocused={setIsFocused}
    />
  )

  const pluginSectionNode = (
    <PalettePluginSection
      pluginItems={pluginItems}
      pluginLoading={pluginLoading}
      pluginFailed={pluginFailed}
      pluginSemanticFallback={pluginSemanticFallback}
      navIndexById={navIndexById}
      activeIndex={activeIndex}
      query={query}
      setRetryToken={setRetryToken}
      setIsFocused={setIsFocused}
    />
  )

  return (
    <div
      ref={searchRef}
      className="relative w-full max-w-2xl min-w-0 mx-auto"
      onKeyDown={(e) => {
        if (!isFocused) return
        if (e.key !== 'Escape' && e.key !== 'Esc' && e.code !== 'Escape' && e.keyCode !== 27) return
        if (document.querySelector('[role="dialog"][data-state="open"]')) return
        e.preventDefault()
        e.stopPropagation()
        setIsFocused(false)
        inputRef.current?.blur()
      }}
    >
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
      <PaletteInputRow
        aiMode={aiMode}
        similarMode={similarMode}
        effectivePlaceholder={effectivePlaceholder}
        inputRef={inputRef}
        isFocused={isFocused}
        showResults={showResults}
        activeIndex={activeIndex}
        navItems={navItems}
        onSearchKeyDown={onSearchKeyDown}
        query={query}
        setQuery={setQuery}
        setIsFocused={setIsFocused}
        applyModeFromInput={applyModeFromInput}
        loading={loading}
        toggleAiMode={toggleAiMode}
        toggleSimilarMode={toggleSimilarMode}
        modKey={modKey}
        spotlightShortcut={preferences.spotlightShortcut}
        isComposingRef={isComposingRef}
        debounceRef={debounceRef}
        abortRef={abortRef}
        moreAbortRef={moreAbortRef}
        skipDebounceRef={skipDebounceRef}
      />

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
              : displayHits.length > 0 || pluginItems.length > 0 || matchedPaletteFavorites.length > 0 || matchedPaletteActions.length > 0 || matchedPaletteTools.length > 0
                ? `找到 ${displayHits.length + pluginItems.length + matchedPaletteFavorites.length + matchedPaletteActions.length + matchedPaletteTools.length} 条结果`
                : '没有找到匹配结果'
            : ''}
      </p>

      {isFocused && (aiMode || similarMode) && (
        <div
          id={aiMode ? 'navhub-search-ai-panel' : 'navhub-search-similar-panel'}
          className="fixed inset-x-3 top-[calc(3.75rem+max(env(safe-area-inset-top,0px),0px))] sm:absolute sm:inset-x-auto sm:top-full sm:left-0 sm:w-[min(660px,calc(100vw-2rem))] md:w-[min(700px,calc(100vw-19rem))] mt-0 sm:mt-2.5 bg-popover text-popover-foreground border border-border rounded-xl shadow-2xl ring-1 ring-black/5 dark:ring-white/10 z-50 max-h-[min(78vh,calc(100dvh-110px))] flex flex-col overflow-hidden animate-in fade-in-50 zoom-in-95 duration-150"
        >
          {unifiedModeHeader}
          <div className="min-h-0 flex-1 overflow-y-auto">
            {aiMode ? (
              <SearchPaletteAiTab
                query={query}
                onQueryChange={setQuery}
                autoRun={aiAutoRun}
                onSwitchToSimilar={switchToSimilarWithQuery}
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
        </div>
      )}

      {isFocused && !aiMode && !similarMode && !query.trim() && (
        <PaletteEmptyPanel
          unifiedModeHeader={unifiedModeHeader}
          recent={recent}
          handleDeleteRecent={handleDeleteRecent}
          handleClearRecent={handleClearRecent}
          emptyPanelFavorites={emptyPanelFavorites}
          openFavorite={openFavorite}
          quicklinkBySiteId={quicklinkBySiteId}
          query={query}
          setQuery={setQuery}
          setIsFocused={setIsFocused}
          switchToAiWithQuery={switchToAiWithQuery}
          switchToSimilarWithQuery={switchToSimilarWithQuery}
          identity={identity}
          emptyPanelActions={emptyPanelActions}
          handlePaletteAction={handlePaletteAction}
          resolvedTheme={resolvedTheme}
          handleDiyAction={handleDiyAction}
          selectDiscoveryTab={selectDiscoveryTab}
          isEditingLayout={isEditingLayout}
          orderedRecentVisits={orderedRecentVisits}
          recentDegraded={recentDegraded}
          confirmClearRecent={confirmClearRecent}
        />
      )}

      {showResults && !aiMode && !similarMode && (
        <PaletteResultsPanel
          prunedRecall={prunedRecall}
          speculativeResult={speculativeResult}
          comparisonMatrix={comparisonMatrix}
          architectureRecipe={architectureRecipe}
          aiComparisonMatrix={aiComparisonMatrix}
          aiComparisonLoading={aiComparisonLoading}
          aiRecipe={aiRecipe}
          aiRecipeLoading={aiRecipeLoading}
          actionIntentData={actionIntentData}
          actionIntentLoading={actionIntentLoading}
          triggerAiRecipe={triggerAiRecipe}
          wantedNote={wantedNote}
          runPanelAction={runPanelAction}
          suggestionGroups={suggestionGroups}
          applySuggestion={applySuggestion}
          openSite={openSite}
          linkTarget={linkTarget}
          matchedDiyActions={matchedDiyActions}
          handleDiyAction={handleDiyAction}
          matchedSceneActions={matchedSceneActions}
          handleSceneAction={handleSceneAction}
          matchedPaletteFavorites={matchedPaletteFavorites}
          openFavorite={openFavorite}
          matchedPaletteActions={matchedPaletteActions}
          handlePaletteAction={handlePaletteAction}
          matchedPaletteTools={matchedPaletteTools}
          handlePaletteTool={handlePaletteTool}
          matchedPaletteQuicklinks={matchedPaletteQuicklinks}
          openQuicklink={openQuicklink}
          quicklinkMatch={quicklinkMatch}
          activeIndex={activeIndex}
          showResults={showResults}
          pluginItems={pluginItems}
          rankedHits={rankedHits}
          displayHits={displayHits}
          relatedStartIndex={relatedStartIndex}
          exactSiteFirst={exactSiteFirst}
          navItems={navItems}
          navIndexById={navIndexById}
          correction={correction}
          degraded={degraded}
          didYouMean={didYouMean}
          excludedTerms={excludedTerms}
          fallbackHint={fallbackHint}
          hasMore={hasMore}
          inferredCategory={inferredCategory}
          inferredFacets={inferredFacets}
          inferredTag={inferredTag}
          loadMore={loadMore}
          loadingMore={loadingMore}
          matchedCollections={matchedCollections}
          moreFailed={moreFailed}
          popular={popular}
          queryExpansion={queryExpansion}
          relationHits={relationHits}
          relaxedFacets={relaxedFacets}
          semanticAvailable={semanticAvailable}
          suggestions={suggestions}
          setNocorrectQuery={setNocorrectQuery}
          setRetryToken={setRetryToken}
          unifiedModeHeader={unifiedModeHeader}
          pluginSectionNode={pluginSectionNode}
          resultsPanelRef={resultsPanelRef}
          query={query}
          panel={panel}
          omniCommand={omniCommand}
          searchIntentHint={searchIntentHint}
          appendSyntaxOperator={appendSyntaxOperator}
          favorites={favorites}
          featureMask={featureMask}
          toast={toast}
          theme={theme}
          resolvedTheme={resolvedTheme}
          unhideCategory={unhideCategory}
          switchToAiWithQuery={switchToAiWithQuery}
          switchToSimilarWithQuery={switchToSimilarWithQuery}
          setQuery={setQuery}
          setIsFocused={setIsFocused}
        />
      )}
    </div>
  )
}
