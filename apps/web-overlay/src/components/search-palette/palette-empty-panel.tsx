'use client'

/**
 * SearchPalette 空面板（2026-12-03 巨型组件拆分批一抽取）：
 * 未输入查询词时的建议面板——AI 找站快启、最近搜索、收藏快捷入口、
 * 常用操作与 DIY 排版预设。纯展示组件，行为与原内联 JSX 逐字一致。
 */
import type { ReactNode } from 'react'
import Link from 'next/link'
import {
  ArrowRight,
  Clock,
  GitCompare,
  Layers,
  LayoutTemplate,
  Moon,
  PencilLine,
  Radar,
  RotateCcw,
  Share2,
  Sparkles,
  Star,
  Sun,
  Upload,
  X,
  Zap,
} from 'lucide-react'
import { AI_FALLBACK_SCENES } from '@/components/search/search-palette-ai-tab'
import { SIMILAR_QUICK_SEEDS } from '@/components/search/search-palette-similar-tab'
import { SiteFavicon } from '@/components/site-favicon'
import type { useFavorites } from '@/hooks/useFavorites'
import { BUILTIN_DIY_PRESETS } from '@/lib/modular/diy-presets'
import type { DiyPaletteActionId } from '@/lib/modular/diy-palette-actions'
import { reportClick } from '@/lib/navhub-api'
import { recordOfflineVisit } from '@/lib/offline-recent'
import type { PaletteActionEntry, PaletteFavoriteLike } from '@/lib/palette-actions'
import type { QuicklinkEntry } from '@/lib/quicklinks'
import type { RecentSearchItem } from '@/lib/recent-search'
import { safeHref } from '@/lib/safe-url'
import { PALETTE_ACTION_ICONS, PaletteSyntaxHint } from './palette-primitives'
import type { useDiscoveryModes } from './use-discovery-modes'
import type { useRecentSearches } from './use-recent-searches'

export interface PaletteEmptyPanelProps {
  unifiedModeHeader: ReactNode
  recent: RecentSearchItem[]
  handleDeleteRecent: (item: RecentSearchItem) => void
  handleClearRecent: () => void
  emptyPanelFavorites: ReturnType<typeof useFavorites>['items']
  openFavorite: (fav: PaletteFavoriteLike) => void
  quicklinkBySiteId: Map<string, QuicklinkEntry>
  query: string
  setQuery: (q: string) => void
  setIsFocused: (v: boolean) => void
  switchToAiWithQuery: (q: string, sceneId?: string) => void
  switchToSimilarWithQuery: (q: string) => void
  identity: string
  emptyPanelActions: PaletteActionEntry[]
  handlePaletteAction: (action: PaletteActionEntry) => void
  resolvedTheme: string | undefined
  handleDiyAction: (actionId: DiyPaletteActionId, presetId?: string) => void
  selectDiscoveryTab: ReturnType<typeof useDiscoveryModes>['selectDiscoveryTab']
  isEditingLayout: boolean
  orderedRecentVisits: ReturnType<typeof useRecentSearches>['orderedRecentVisits']
  recentDegraded: boolean
  confirmClearRecent: boolean
}

export function PaletteEmptyPanel(props: PaletteEmptyPanelProps) {
  const {
    unifiedModeHeader,
    recent,
    handleDeleteRecent,
    handleClearRecent,
    emptyPanelFavorites,
    openFavorite,
    quicklinkBySiteId,
    query,
    setQuery,
    setIsFocused,
    switchToAiWithQuery,
    switchToSimilarWithQuery,
    identity,
    emptyPanelActions,
    handlePaletteAction,
    resolvedTheme,
    handleDiyAction,
    selectDiscoveryTab,
    isEditingLayout,
    orderedRecentVisits,
    recentDegraded,
    confirmClearRecent,
  } = props
  return (
    <div id="navhub-search-suggest-panel" className="fixed inset-x-3 top-[calc(3.75rem+max(env(safe-area-inset-top,0px),0px))] sm:absolute sm:inset-x-auto sm:top-full sm:left-0 sm:w-[min(660px,calc(100vw-2rem))] md:w-[min(680px,calc(100vw-19rem))] mt-0 sm:mt-2.5 bg-popover text-popover-foreground border border-border rounded-xl shadow-2xl ring-1 ring-black/5 dark:ring-white/10 z-50 max-h-[min(75vh,calc(100dvh-120px))] overflow-y-auto divide-y divide-border/60 animate-in fade-in-50 zoom-in-95 duration-150">
      {unifiedModeHeader}
      <PaletteSyntaxHint />
      {/* 融合快启条：在默认空面板顶部一键直达 AI 场景找站或热门站点找相似 */}
      <div className="p-2.5 bg-gradient-to-r from-primary/6 via-transparent to-sky-500/6 space-y-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-violet-700 dark:text-violet-300 shrink-0">
            <Sparkles className="h-3 w-3" />
            <span>AI 找站：</span>
          </span>
          {AI_FALLBACK_SCENES.slice(0, 4).map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => switchToAiWithQuery(s.query, s.id)}
              className="inline-flex h-6 items-center rounded-full border border-border/70 bg-background px-2 text-[11px] font-medium text-foreground hover:border-primary/50 hover:text-primary transition-colors cursor-pointer"
            >
              {s.title}
            </button>
          ))}
          <button
            type="button"
            onClick={() => selectDiscoveryTab('ai')}
            className="inline-flex h-6 items-center rounded-full px-1.5 text-[11px] font-medium text-primary hover:underline cursor-pointer"
          >
            全部 24 场景 →
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 shrink-0">
            <Radar className="h-3 w-3" />
            <span>找相似：</span>
          </span>
          {SIMILAR_QUICK_SEEDS.slice(0, 5).map((seed) => (
            <button
              key={seed.q}
              type="button"
              onClick={() => switchToSimilarWithQuery(seed.q)}
              className="inline-flex h-6 items-center rounded-full border border-border/70 bg-background px-2 text-[11px] font-medium text-foreground hover:border-primary/50 hover:text-primary transition-colors cursor-pointer"
            >
              {seed.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => selectDiscoveryTab('similar')}
            className="inline-flex h-6 items-center rounded-full px-1.5 text-[11px] font-medium text-primary hover:underline cursor-pointer"
          >
            查任意网址 →
          </button>
        </div>
      </div>
      {/* DIY 排版快捷操作（8c）：空查询时直接展示全部操作；有查询词时改走匹配行 */}
      <div className="p-2.5">
        <div className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5 mb-2 px-1">
          <LayoutTemplate className="h-3 w-3 text-violet-500" />
          <span>DIY 排版快捷操作</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => void handleDiyAction('edit')}
            className="flex items-center gap-2 p-2 rounded-lg border border-border/50 bg-background/60 hover:bg-accent/50 hover:border-primary/30 transition-all text-xs font-medium text-left cursor-pointer"
          >
            <PencilLine className="h-3.5 w-3.5 text-violet-500 shrink-0" />
            <span className="flex-1 truncate">{isEditingLayout ? '退出编辑模式' : '进入编辑模式'}</span>
            <kbd className="px-1 py-0.5 rounded border border-border/50 bg-muted/60 font-mono text-[10px] text-muted-foreground shrink-0">
              {isEditingLayout ? 'Esc' : 'Ctrl/⌘+E'}
            </kbd>
          </button>
          <button
            type="button"
            onClick={() => void handleDiyAction('share')}
            className="flex items-center gap-2 p-2 rounded-lg border border-border/50 bg-background/60 hover:bg-accent/50 hover:border-primary/30 transition-all text-xs font-medium text-left cursor-pointer"
          >
            <Share2 className="h-3.5 w-3.5 text-violet-500 shrink-0" />
            <span className="flex-1 truncate">分享当前排版</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDiyAction('import')}
            className="flex items-center gap-2 p-2 rounded-lg border border-border/50 bg-background/60 hover:bg-accent/50 hover:border-primary/30 transition-all text-xs font-medium text-left cursor-pointer"
          >
            <Upload className="h-3.5 w-3.5 text-violet-500 shrink-0" />
            <span className="flex-1 truncate">导入排版配置</span>
          </button>
          <button
            type="button"
            onClick={() => void handleDiyAction('reset')}
            className="flex items-center gap-2 p-2 rounded-lg border border-border/50 bg-background/60 hover:bg-accent/50 hover:border-primary/30 transition-all text-xs font-medium text-left cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5 text-violet-500 shrink-0" />
            <span className="flex-1 truncate">重置排版为默认</span>
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5 mt-2">
          {BUILTIN_DIY_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => void handleDiyAction('preset', preset.id)}
              className="px-2 py-1 rounded-full bg-violet-500/10 text-violet-700 dark:text-violet-400 hover:bg-violet-500/20 border border-violet-500/20 transition-colors text-xs cursor-pointer"
              title={preset.description}
            >
              {preset.name}
            </button>
          ))}
        </div>
      </div>

      {/* 快捷操作（P1 #8）：空查询时直接展示全部四项，点一下就执行（主题 / 长辈 / 密度即时生效，添加站点开弹窗） */}
      <div className="p-2.5">
        <div className="text-[11px] font-semibold text-muted-foreground flex items-center gap-1.5 mb-2 px-1">
          <Zap className="h-3 w-3 text-amber-500" />
          <span>快捷操作</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {emptyPanelActions.map((action) => {
            const Icon = action.id === 'theme' ? (resolvedTheme === 'dark' ? Sun : Moon) : PALETTE_ACTION_ICONS[action.id]
            return (
              <button
                key={action.id}
                type="button"
                onClick={() => handlePaletteAction(action)}
                title={action.description}
                className="flex items-center gap-2 p-2 rounded-lg border border-border/50 bg-background/60 hover:bg-accent/50 hover:border-primary/30 transition-all text-xs font-medium text-left cursor-pointer"
              >
                <Icon className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                <span className="flex-1 truncate">{action.label}</span>
              </button>
            )
          })}
        </div>
      </div>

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

      <div className="p-3 bg-card">
        <div className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5 mb-2">
          <Sparkles className="h-3 w-3 text-pinned" />
          下一代认知推测与架构探索（点击立即体验）
        </div>

        <div className="space-y-2">
          <div>
            <div className="text-xs text-muted-foreground mb-1 flex items-center gap-1">
              <GitCompare className="h-2.5 w-2.5 text-info" /> 竞品选型多维判胜矩阵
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
              <Layers className="h-2.5 w-2.5 text-category" /> Graph-RAG 技术栈蓝图配方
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

          <div>
            <div className="text-xs text-muted-foreground mb-1 flex items-center gap-1">
              <Zap className="h-2.5 w-2.5 text-success" /> 0-RTT 端侧推测执行
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[
                { label: '2^10 * 8 (计算器)', q: '2^10 * 8' },
                { label: '/^[a-z0-9]+$/i (正则)', q: '/^[a-z0-9_-]+$/i' },
                { label: '^1.2.0 vs 1.4.0 (版本)', q: 'semver: ^1.2.0 vs 1.4.0' },
                { label: '418 / 502 (状态码)', q: '418' },
                { label: '#3b82f6 (色彩空间)', q: '#3b82f6' },
                { label: 'now (时间戳)', q: 'now' },
                { label: '@b64 Hello (编解码)', q: '@b64 Hello' },
              ].map((chip) => (
                <button
                  key={chip.q}
                  onClick={() => setQuery(chip.q)}
                  className="px-2 py-0.5 rounded text-xs bg-success/10 text-success-foreground hover:bg-success/20 border border-success/25 transition-colors font-mono"
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
