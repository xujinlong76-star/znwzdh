'use client'

/**
 * SearchPalette 结果面板分区（2026-12-03 巨型组件拆分批一抽取）：
 * 命令分组（建议/快捷链接/DIY/场景/收藏/操作/工具）与
 * 分面/关联/专题区。纯展示，行为与原内联 JSX 逐字一致。
 */
import { Fragment } from 'react'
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
import { SiteFavicon } from '@/components/site-favicon'
import { Button } from '@/registry/new-york/ui/button'
import type { DiyPaletteActionItem } from '@/lib/modular/diy-palette-actions'
import { stripFeaturePrefix } from '@/lib/modular/feature-mask-store'
import { safeHref } from '@/lib/safe-url'
import { searchHref } from '@/lib/search-page'
import {
  CHANNEL_LABELS,
  DIY_ACTION_ICONS,
  Highlighted,
  NavDigitBadge,
  PALETTE_ACTION_ICONS,
  PALETTE_TOOL_ICONS,
} from './palette-primitives'
import type { PaletteResultsPanelProps } from './palette-results-panel'

const SpeculativeIntentCard = dynamic(
  () => import('@/components/speculative-intent-card').then((m) => m.SpeculativeIntentCard),
  { ssr: false }
)
const TechComparisonCard = dynamic(
  () => import('@/components/tech-comparison-card').then((m) => m.TechComparisonCard),
  { ssr: false }
)
const ArchitectureRecipeCard = dynamic(
  () => import('@/components/architecture-recipe-card').then((m) => m.ArchitectureRecipeCard),
  { ssr: false }
)
const ActionIntentCard = dynamic(
  () => import('@/components/action-intent-card').then((m) => m.ActionIntentCard),
  { ssr: false }
)

export function PaletteCommandGroups(props: Pick<PaletteResultsPanelProps, 'actionIntentData' | 'actionIntentLoading' | 'activeIndex' | 'aiComparisonLoading' | 'aiComparisonMatrix' | 'aiRecipe' | 'aiRecipeLoading' | 'applySuggestion' | 'architectureRecipe' | 'comparisonMatrix' | 'handleDiyAction' | 'handlePaletteAction' | 'handlePaletteTool' | 'handleSceneAction' | 'matchedDiyActions' | 'matchedPaletteActions' | 'matchedPaletteFavorites' | 'matchedPaletteQuicklinks' | 'matchedPaletteTools' | 'matchedSceneActions' | 'navIndexById' | 'navItems' | 'openFavorite' | 'openQuicklink' | 'query' | 'resolvedTheme' | 'setIsFocused' | 'speculativeResult' | 'suggestionGroups' | 'theme' | 'triggerAiRecipe'>) {
  const {
    actionIntentData,
    actionIntentLoading,
    activeIndex,
    aiComparisonLoading,
    aiComparisonMatrix,
    aiRecipe,
    aiRecipeLoading,
    applySuggestion,
    architectureRecipe,
    comparisonMatrix,
    handleDiyAction,
    handlePaletteAction,
    handlePaletteTool,
    handleSceneAction,
    matchedDiyActions,
    matchedPaletteActions,
    matchedPaletteFavorites,
    matchedPaletteQuicklinks,
    matchedPaletteTools,
    matchedSceneActions,
    navIndexById,
    navItems,
    openFavorite,
    openQuicklink,
    query,
    resolvedTheme,
    setIsFocused,
    speculativeResult,
    suggestionGroups,
    theme,
    triggerAiRecipe,
  } = props
  return (
    <>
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
                onClick={() => setIsFocused(false)}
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
    {/* 极速工具（P1 #8）：19 个零 RTT 工具，回车把示例填回输入框，0-RTT 卡片当场算出结果 */}
    {matchedPaletteTools.length > 0 && (
      <div className="border-b border-border/60">
        <div className="px-3.5 py-2 flex items-center gap-1.5 bg-emerald-500/5">
          <Wrench className="h-3.5 w-3.5 text-emerald-500" />
          <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">极速工具 · 0-RTT</span>
        </div>
        <div className="p-1.5 space-y-0.5">
          {matchedPaletteTools.map((tool) => {
            const idx = navIndexById.get(`tool-${tool.id}`) ?? -1
            const Icon = PALETTE_TOOL_ICONS[tool.id] ?? Wrench
            return (
              <div
                key={tool.id}
                role="option"
                id={`navhub-search-opt-${idx}`}
                data-nav-index={idx}
                data-nav-item="tool"
                aria-selected={idx === activeIndex}
                onClick={() => handlePaletteTool(tool)}
                className={`w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors cursor-pointer ${
                  idx === activeIndex ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                }`}
              >
                <NavDigitBadge index={idx} />
                <span className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/15 flex items-center justify-center shrink-0">
                  <Icon className="h-4 w-4 text-emerald-500" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium truncate">{tool.label}</span>
                  <span className="block text-xs text-muted-foreground line-clamp-1 mt-0.5">
                    {tool.description}
                  </span>
                </span>
                <code
                  className="max-w-[38%] truncate rounded border border-border/50 bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground shrink-0"
                  title={tool.sampleQuery}
                >
                  {tool.sampleQuery}
                </code>
              </div>
            )
          })}
        </div>
      </div>
    )}
    {actionIntentData && (
      <div className="p-2 border-b">
        <ActionIntentCard data={actionIntentData} />
      </div>
    )}
    {actionIntentLoading && !actionIntentData && (
      <div className="px-3 py-2 border-b bg-amber-500/5 flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        <span>正在分析实操意图并匹配王牌工具与 3 步解决方案...</span>
      </div>
    )}
    {speculativeResult && (
      <div className="p-2 border-b">
        <SpeculativeIntentCard result={speculativeResult} />
      </div>
    )}
    {(comparisonMatrix || aiComparisonMatrix) && (
      <div className="p-2 border-b">
        <TechComparisonCard matrix={(comparisonMatrix || aiComparisonMatrix)!} />
      </div>
    )}
    {aiComparisonLoading && !comparisonMatrix && !aiComparisonMatrix && (
      <div className="px-3 py-2.5 border-b bg-primary/5 flex items-center gap-2 text-xs text-primary">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        <span>正在调取 AI 实时生成并排选型对比矩阵...</span>
      </div>
    )}
    {(architectureRecipe || aiRecipe) && (
      <div className="p-2 border-b">
        <ArchitectureRecipeCard recipe={(architectureRecipe || aiRecipe)!} />
      </div>
    )}
    {!architectureRecipe && !aiRecipe && query.trim().length >= 2 && !speculativeResult && !comparisonMatrix && !aiComparisonMatrix && (
      <div className="px-3 py-2 border-b bg-gradient-to-r from-primary/10 via-primary/5 to-transparent flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground flex items-center gap-1.5 truncate">
          <Sparkles className="w-3.5 h-3.5 text-primary shrink-0" />
          <span className="truncate">搜场景不求人：基于馆藏定制「<strong className="text-foreground">{query.trim()}</strong>」全流程工具链</span>
        </span>
        <Button
          size="sm"
          variant="outline"
          className="h-6.5 px-2.5 text-[11px] gap-1 border-primary/30 text-primary hover:bg-primary/10 shrink-0"
          disabled={aiRecipeLoading}
          onClick={triggerAiRecipe}
        >
          {aiRecipeLoading ? (
            <>
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>AI 编排中...</span>
            </>
          ) : (
            <>
              <Layers className="w-3 h-3" />
              <span>✨ AI 生成场景工作流</span>
            </>
          )}
        </Button>
      </div>
    )}
    </>
  )
}

export function PaletteFacetSections(props: Pick<PaletteResultsPanelProps, 'excludedTerms' | 'inferredCategory' | 'inferredFacets' | 'inferredTag' | 'matchedCollections' | 'query' | 'queryExpansion' | 'relationHits' | 'setIsFocused'>) {
  const {
    excludedTerms,
    inferredCategory,
    inferredFacets,
    inferredTag,
    matchedCollections,
    query,
    queryExpansion,
    relationHits,
    setIsFocused,
  } = props
  return (
    <>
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
                    <a href={safeHref(rel.sourceSite.url)} target="_blank" rel="noopener noreferrer">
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
                {col.description && (
                  <div className="text-[10px] text-muted-foreground truncate">{col.description}</div>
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

    </>
  )
}
