'use client'

/**
 * SpotlightModal 呈现层子组件（2026-12-07 双面板合体收尾从壳中抽出）：
 * 头部、指令列表、AI 面板、空态区、零结果区、检索内容、底栏与按需弹窗。
 * 全部状态与回调经 SpotlightController 传入，JSX 与抽出前逐行一致。
 */

import { Fragment } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import { detectDiscoveryIntent, resolveSimilarModeInput } from '@/lib/search-discovery-intent'
import {
  Search,
  Sparkles,
  Terminal,
  ArrowRight,
  ArrowUp,
  ExternalLink,
  History,
  Copy,
  Check,
  Clock,
  Layers,
  Store,
  X,
  AlertTriangle,
  Zap,
  LayoutGrid,
  Bot,
  MessageCircleQuestion,
  Settings,
  ShieldCheck,
  Palette,
  Download,
  Loader2,
  HeartPulse,
  Code2,
  KeyRound,
  Fingerprint,
  Hash,
  Link2,
  FileJson,
  Compass,
  Radio,
  BookOpen,
  Video,
  Flame,
  Star,
  Tag,
  PlusCircle,
  Radar,
} from 'lucide-react'
import { Input } from '@/registry/new-york/ui/input'
import { Button } from '@/registry/new-york/ui/button'
import { Badge } from '@/components/ui/badge'
import { toast } from 'sonner'
import { WantedActions } from '@/components/search/wanted-actions'
import { searchHref } from '@/lib/search-page'
import { submitPrefillHref } from '@/lib/submit-prefill'
import { safeHref } from '@/lib/safe-url'
import { OmnibarIntentCards } from '@/components/search/omnibar-extensions'
import { SpotlightResults } from '@/components/search/spotlight-results'
import { SiteFavicon } from '@/components/site-favicon'
import { recordOfflineVisit } from '@/lib/offline-recent'
import { reportClick } from '@/lib/navhub-api/search'
import { openCopilot } from '@/lib/ai-entry'
import type { SpotlightController } from '@/hooks/use-spotlight-controller'

// 这些是 Spotlight 的「按需面板」，只在对应快捷键/指令被激活时才需要。
// 静态 import 会把它们全部塞进全局首屏 chunk（Spotlight 挂在 Providers 上），
// 2026-10-19 实测因此从 637 KB 涨到 909 KB（_not-found 基线）。改为 dynamic + 条件渲染，
// 未打开时连 chunk 都不加载。
const GeekMicroTools = dynamic(
  () => import('@/components/tools/geek-micro-tools').then((m) => m.GeekMicroTools),
  { ssr: false }
)
const SiteHealthAuditModal = dynamic(
  () => import('@/components/ai/site-health-audit-modal').then((m) => m.SiteHealthAuditModal),
  { ssr: false }
)
const KnowledgeStarMapModal = dynamic(
  () => import('@/components/graph/knowledge-star-map-modal').then((m) => m.KnowledgeStarMapModal),
  { ssr: false }
)
const SiteArchiveReaderModal = dynamic(
  () => import('@/components/reader/site-archive-reader-modal').then((m) => m.SiteArchiveReaderModal),
  { ssr: false }
)
const P2PAirDropModal = dynamic(
  () => import('@/components/p2p/p2p-airdrop-modal').then((m) => m.P2PAirDropModal),
  { ssr: false }
)

export function SpotlightHeader({ c }: { c: SpotlightController }) {
  const { query, setQuery, setSelectedIndex, inputRef, isCommandMode, isAiMode, activeOptionId, hasListbox, listboxId } = c
  return (
    <>
        {/* 顶部搜索框区域 */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-border/60 bg-muted/20">
          <div className="flex items-center justify-center w-7 h-7 rounded-lg bg-primary/10 text-primary shrink-0">
            {isCommandMode ? (
              <Terminal className="w-4 h-4 text-amber-500" />
            ) : isAiMode ? (
              <Sparkles className="w-4 h-4 text-purple-500 animate-pulse" />
            ) : (
              <Search className="w-4 h-4" />
            )}
          </div>

          <div className="relative flex-1 flex items-center">
            <Input
              ref={inputRef}
              aria-label="全局超级搜索与系统指令"
              role="combobox"
              aria-expanded={hasListbox}
              aria-controls={hasListbox ? listboxId : undefined}
              aria-autocomplete="list"
              aria-activedescendant={activeOptionId}
              placeholder={
                isCommandMode
                  ? '输入指令（如 canvas, copilot, theme, backup...）'
                  : isAiMode
                  ? '输入任何问题，回车直达 AI 深度问答...'
                  : '搜索站点、精选视频、插件，输入 > 执行快捷指令，输入 ? 询问 AI...'
              }
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setSelectedIndex(0)
              }}
              className="h-9 border-0 bg-transparent shadow-none focus-visible:ring-0 text-base sm:text-sm px-0 placeholder:text-muted-foreground"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="text-muted-foreground hover:text-foreground p-1 rounded-md"
                aria-label="清空输入"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isCommandMode && (
              <Badge variant="outline" className="text-xs bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/30">
                指令模式
              </Badge>
            )}
            {isAiMode && (
              <Badge variant="outline" className="text-xs bg-purple-500/10 text-purple-700 dark:text-purple-400 border-purple-500/30">
                AI Copilot
              </Badge>
            )}
            <kbd className="hidden sm:inline-flex sm:pointer-coarse:hidden h-5 items-center gap-1 rounded border border-border/80 bg-muted px-1.5 font-mono text-[10px] text-muted-foreground">
              ESC
            </kbd>
          </div>
        </div>
    </>
  )
}

export function SpotlightCommandList({ c }: { c: SpotlightController }) {
  const { query, setQuery, selectedIndex, isCommandMode, isGeekToolActive, filteredCommands, optionIdOf } = c
  return (
    <>
          {/* A. 指令模式 */}
          {isCommandMode && (
            isGeekToolActive ? (
              <GeekMicroTools query={query} onSelectSample={(sample) => setQuery(sample)} />
            ) : (
              <div role="listbox" id="spotlight-cmd-listbox" aria-label="系统快捷指令" className="space-y-1">
                <div role="presentation" className="px-3 py-1.5 text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
                  <Zap className="w-3.5 h-3.5 text-amber-500" />
                  <span>系统控制台快捷指令 & 极客微工具</span>
                </div>
                {filteredCommands.length === 0 ? (
                  <div className="py-8 text-center text-xs text-muted-foreground">
                    未匹配到相关指令，可尝试输入 <span className="font-mono text-primary">&gt; canvas</span> 或 <span className="font-mono text-primary">&gt; b64</span>
                  </div>
                ) : (
                  filteredCommands.map((cmd, idx) => {
                    const Icon = cmd.icon
                    const isSelected = idx === selectedIndex
                    return (
                      <div
                        key={cmd.id}
                        onClick={() => cmd.handler()}
                        id={optionIdOf(idx)}
                        role="option"
                        aria-selected={isSelected}
                        className={`flex items-center justify-between px-3 py-2.5 rounded-xl cursor-pointer transition-colors ${
                          isSelected ? 'bg-primary/10 text-primary' : 'hover:bg-muted/50 text-foreground'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div className={`p-2 rounded-lg ${isSelected ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'}`}>
                            <Icon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-medium truncate">{cmd.title}</div>
                            <div className="text-[11px] text-muted-foreground truncate">{cmd.description}</div>
                          </div>
                        </div>
                        <Badge variant="secondary" className="text-[10px] shrink-0 font-normal">
                          {cmd.category}
                        </Badge>
                      </div>
                    )
                  })
                )}
              </div>
            )
          )}

    </>
  )
}

export function SpotlightAiPanel({ c }: { c: SpotlightController }) {
  const { setQuery, isAiMode, cleanAiPrompt, handleSelectCurrent } = c
  return (
    <>
          {/* B. AI 问答模式 */}
          {isAiMode && (
            <div className="p-4 space-y-4">
              <div className="p-4 rounded-xl border border-purple-500/20 bg-purple-500/5 space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-purple-700 dark:text-purple-300">
                  <Sparkles className="w-4 h-4 text-purple-500" />
                  <span>AI 生产力问答</span>
                </div>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  {cleanAiPrompt
                    ? `准备深入分析问题：“${cleanAiPrompt}”`
                    : '随时向 AI Copilot 提问，支持网页对比、技术选型分析与智能书签归整。'}
                </p>
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] text-muted-foreground">按回车 (Enter) 呼出抽屉继续推理</span>
                  <Button
                    size="sm"
                    className="h-7 text-xs gap-1.5 bg-purple-600 hover:bg-purple-700 text-white"
                    onClick={handleSelectCurrent}
                  >
                    <span>向 AI 发问</span>
                    <ArrowRight className="w-3 h-3" />
                  </Button>
                </div>
              </div>

              {/* 推荐问题场景 */}
              <div className="space-y-1.5">
                <div className="text-xs text-muted-foreground px-1 font-medium">推荐提问情景：</div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    '帮我把未分类的网址按技术栈分类',
                    '对比 Supabase、Firebase 与 PocketBase 优劣',
                    '推荐 5 个好用的 Next.js 动画动效库',
                  ].map((tip, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setQuery(`? ${tip}`)}
                      className="text-xs px-2.5 py-1 rounded-full bg-muted/60 hover:bg-muted text-muted-foreground hover:text-foreground border border-border/50 transition-colors text-left"
                    >
                      {tip}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

    </>
  )
}

export function SpotlightEmptyState({ c }: { c: SpotlightController }) {
  const { router, setOpen, identity, query, setQuery, recentQueries, recentVisits, confirmClearRecent, setHealthAuditOpen, setStarMapOpen, setAirdropOpen, modKey, handleDeleteRecent, handleClearRecent } = c
  return (
    <>
              {/* 空输入时展示：历史搜索与快速建议 */}
              {!query.trim() && (
                <div className="p-3 space-y-4">
                  {/* 常用与最近访问站点 */}
                  {recentVisits.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-muted-foreground flex items-center justify-between">
                        <span className="flex items-center gap-1.5">
                          <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-500" />
                          <span>常用与最近常去</span>
                        </span>
                        <span className="text-[10px] font-mono text-muted-foreground">一键秒开</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {recentVisits.map((visit) => (
                          <a
                            key={visit.id}
                            href={safeHref(visit.href)}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => {
                              recordOfflineVisit(visit)
                              reportClick(visit.id, identity)
                              setOpen(false)
                            }}
                            className="flex items-center justify-between p-2.5 rounded-xl border border-border/60 bg-muted/20 hover:bg-muted/50 hover:border-primary/40 text-left transition-all group"
                          >
                            <div className="flex items-center gap-2.5 min-w-0 pr-2">
                              <div className="w-6 h-6 rounded-lg bg-background/80 border border-border/50 flex items-center justify-center shrink-0">
                                <SiteFavicon
                                  title={visit.title}
                                  url={visit.href}
                                  icon={visit.icon}
                                  className="w-4 h-4 object-contain rounded"
                                />
                              </div>
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-foreground group-hover:text-primary transition-colors truncate">
                                  {visit.title}
                                </div>
                                <div className="text-[10px] text-muted-foreground font-mono truncate">
                                  {(() => {
                                    try {
                                      return new URL(visit.href).hostname.replace(/^www\./, '')
                                    } catch {
                                      return visit.href
                                    }
                                  })()}
                                </div>
                              </div>
                            </div>
                            <ExternalLink className="w-3.5 h-3.5 text-muted-foreground group-hover:text-foreground shrink-0 opacity-60 group-hover:opacity-100 transition-opacity" />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}

                  {recentQueries.length > 0 && (
                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5" />
                        <span>最近搜索</span>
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
                              ? 'ml-auto text-[11px] font-medium text-destructive-text hover:underline'
                              : 'ml-auto text-[11px] font-normal text-muted-foreground hover:text-foreground hover:underline'
                          }
                        >
                          {confirmClearRecent ? '确认清空' : '清空'}
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {/* R3：chip 是 span 容器，回填区与 × 并列——<button> 里
                            不能再嵌 <button>；× 命中区 32px，触屏 44px */}
                        {recentQueries.map((item) => (
                          <span
                            key={item.id}
                            className="inline-flex items-center rounded-md bg-muted/60 hover:bg-muted transition-colors"
                          >
                            <button
                              type="button"
                              onClick={() => setQuery(item.query)}
                              className="text-xs px-2.5 py-1 text-muted-foreground hover:text-foreground transition-colors"
                            >
                              {item.query}
                            </button>
                            <button
                              type="button"
                              aria-label={`删除最近搜索“${item.query}”`}
                              title="删除这条最近搜索"
                              onClick={(e) => {
                                e.stopPropagation()
                                void handleDeleteRecent(item)
                              }}
                              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:h-11 pointer-coarse:w-11"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden />
                            </button>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
                      <Zap className="w-3.5 h-3.5 text-amber-500" />
                      <span>功能速览</span>
                    </div>
                    <div className="grid grid-cols-1 min-[340px]:grid-cols-2 sm:grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false)
                          router.push('/custom')
                        }}
                        className="p-2.5 rounded-xl border border-border/60 bg-muted/20 hover:bg-muted/50 text-left flex items-center gap-2.5 transition-colors"
                      >
                        <LayoutGrid className="w-4 h-4 text-primary" />
                        <div>
                          <div className="text-xs font-medium">工作台画布</div>
                          <div className="text-[10px] text-muted-foreground">12 栅格看板</div>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false)
                          openCopilot({ source: 'spotlight' })
                        }}
                        className="p-2.5 rounded-xl border border-border/60 bg-muted/20 hover:bg-muted/50 text-left flex items-center gap-2.5 transition-colors"
                      >
                        <Bot className="w-4 h-4 text-purple-500" />
                        <div>
                          <div className="text-xs font-medium">AI Web Copilot</div>
                          <div className="text-[10px] text-muted-foreground">{modKey}+J 助手</div>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false)
                          router.push('/marketplace')
                        }}
                        className="p-2.5 rounded-xl border border-border/60 bg-muted/20 hover:bg-muted/50 text-left flex items-center gap-2.5 transition-colors"
                      >
                        <Store className="w-4 h-4 text-rose-500" />
                        <div>
                          <div className="text-xs font-medium">插件应用市场</div>
                          <div className="text-[10px] text-muted-foreground">生态组件源</div>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false)
                          setStarMapOpen(true)
                        }}
                        className="p-2.5 rounded-xl border border-border/60 bg-muted/20 hover:bg-muted/50 text-left flex items-center gap-2.5 transition-colors"
                      >
                        <Compass className="w-4 h-4 text-indigo-500" />
                        <div>
                          <div className="text-xs font-medium">知识拓扑星图</div>
                          <div className="text-[10px] text-muted-foreground">2D 拓扑演进</div>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false)
                          setAirdropOpen(true)
                        }}
                        className="p-2.5 rounded-xl border border-border/60 bg-muted/20 hover:bg-muted/50 text-left flex items-center gap-2.5 transition-colors"
                      >
                        <Radio className="w-4 h-4 text-cyan-500" />
                        <div>
                          <div className="text-xs font-medium">NavDrop 快传</div>
                          <div className="text-[10px] text-muted-foreground">同浏览器直连</div>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false)
                          setHealthAuditOpen(true)
                        }}
                        className="p-2.5 rounded-xl border border-border/60 bg-muted/20 hover:bg-muted/50 text-left flex items-center gap-2.5 transition-colors"
                      >
                        <HeartPulse className="w-4 h-4 text-emerald-500" />
                        <div>
                          <div className="text-xs font-medium">站点自治巡检</div>
                          <div className="text-[10px] text-muted-foreground">健康度自愈</div>
                        </div>
                      </button>
                    </div>
                  </div>
                </div>
              )}
    </>
  )
}

export function SpotlightZeroResults({ c }: { c: SpotlightController }) {
  const { setOpen, omni, query, setQuery, loading, pluginHits, suggestions, sitesUnavailable, pluginUnavailable, setSelectedIndex, setNocorrectQuery, didYouMean, correction, inputRef, handleApplySuggestion, displayHits } = c
  return (
    <>
              {/* 零结果提示：「没搜到」和「没搜成」是两句话，不能混着说。
                  空态只按站点计（displayHits）：插件是独立通道，插件命中不能掩盖
                  "没有找到相关站点"；插件结果在独立区块展示，文案按有无插件结果分流，
                  避免"没有匹配的站点或插件"在插件命中时说错话。 */}
              {!loading && query.trim() && displayHits.length === 0 && (
                <div className="py-12 text-center space-y-2">
                  {sitesUnavailable ? (
                    <>
                      <div className="text-xs text-amber-700 dark:text-amber-400 flex items-center justify-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        <span>站点检索请求失败，暂时无法确认有没有匹配结果</span>
                      </div>
                      <div>
                        <button
                          type="button"
                          onClick={() => omni.retry()}
                          className="text-[11px] px-2.5 py-1 rounded-lg border border-border text-muted-foreground hover:bg-muted/60 transition-colors"
                        >
                          重试
                        </button>
                      </div>
                    </>
                  ) : pluginUnavailable ? (
                    <>
                      <div className="text-xs text-amber-700 dark:text-amber-400 flex items-center justify-center gap-1.5">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        <span>站点没有匹配；插件检索通道本次不可用，无法确认插件市场有没有相关结果</span>
                      </div>
                      <div>
                        <button
                          type="button"
                          onClick={() => omni.retry()}
                          className="text-[11px] px-2.5 py-1 rounded-lg border border-border text-muted-foreground hover:bg-muted/60 transition-colors"
                        >
                          重试
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      {/* 2026-11-20 搜索假空态修复（William 点名）：真空态文案固定为
                          "没有找到相关站点"，并明示 0 条结果；弱语义填充不再冒充结果。
                          两个出口：换关键词（清空并聚焦输入框）、去 AI 找站（查询词自动发过去）。 */}
                      <div className="text-sm text-foreground font-medium">
                        没有找到相关站点
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {pluginHits && pluginHits.items.length > 0 ? (
                          <>
                            0 条站点结果。下方是插件市场的相关结果。
                          </>
                        ) : (
                          <>
                            0 条结果。没有与 “<span className="text-foreground font-medium">{query}</span>” 匹配的站点或插件
                          </>
                        )}
                      </div>
                      <div className="pt-2 flex items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setQuery('')
                            setSelectedIndex(0)
                            inputRef.current?.focus()
                          }}
                          className="text-[11px] px-2.5 py-1 rounded-lg border border-border text-muted-foreground hover:bg-muted/60 transition-colors"
                        >
                          换关键词
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const q = query.trim()
                            if (!q) return
                            setOpen(false)
                            openCopilot({ query: q, source: 'spotlight' })
                          }}
                          className="text-[11px] px-2.5 py-1 rounded-lg bg-primary text-primary-foreground hover:opacity-90 transition-opacity"
                        >
                          去 AI 找站
                        </button>
                      </div>
                      {correction ? (
                        <div className="pt-1">
                          <div
                            role="status"
                            className="inline-flex flex-wrap items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/10 border border-primary/20 text-xs text-foreground"
                          >
                            <span>已替你纠正为：</span>
                            <button
                              type="button"
                              className="font-bold underline text-primary hover:text-primary/80 cursor-pointer"
                              onClick={() => handleApplySuggestion(correction.corrected)}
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
                        </div>
                      ) : didYouMean ? (
                        <div className="pt-1">
                          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary/10 border border-primary/20 text-xs text-foreground">
                            <span className="text-primary font-medium flex items-center gap-1">
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>您是不是想搜：</span>
                            </span>
                            <button
                              type="button"
                              className="font-bold underline text-primary hover:text-primary/80 cursor-pointer"
                              onClick={() => handleApplySuggestion(didYouMean)}
                            >
                              {didYouMean}
                            </button>
                            <span>？</span>
                          </div>
                        </div>
                      ) : null}
                      {/* 纠正后隐藏通用建议 chips（协调人决定 1：纠正后仍零结果
                          只留明确出口，不叠泛推荐）；未纠正时照常显示 */}
                      {!correction && suggestions.length > 0 && (
                        <div className="pt-1 max-w-md mx-auto">
                          <div className="text-[11px] text-muted-foreground mb-1.5">相关搜索推荐：</div>
                          <div className="flex flex-wrap justify-center gap-1.5">
                            {suggestions.map((s) => (
                              <button
                                key={s}
                                type="button"
                                className="text-xs px-2.5 py-1 rounded-full bg-primary/10 text-primary hover:bg-primary/20 transition-colors cursor-pointer"
                                onClick={() => handleApplySuggestion(s)}
                              >
                                {s}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                      {/* A11：零结果不是死胡同——问 AI 找站（查询词自动发过去）、
                          投稿收录（查询词预填进表单）；与 /search 页、首页搜索
                          面板同一对出口、同一份预填规则（lib/submit-prefill） */}
                      <div className="pt-1 flex flex-wrap items-center justify-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setOpen(false)
                            openCopilot({ query: query.trim(), source: 'spotlight' })
                          }}
                          className="text-xs px-3 py-1.5 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 transition-colors cursor-pointer inline-flex items-center gap-1"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          让 AI 帮我找「{query.trim().length > 24 ? `${query.trim().slice(0, 24)}…` : query.trim()}」
                        </button>
                        <Link
                          href={submitPrefillHref(query.trim())}
                          onClick={() => setOpen(false)}
                          className="text-xs px-3 py-1.5 rounded-lg border border-border bg-card text-foreground hover:bg-accent transition-colors inline-flex items-center gap-1"
                        >
                          投稿收录这个站
                        </Link>
                      </div>
                      {/* 容错纠错两出口：存为待找 / 新建收藏（与 /search 页、
                          首页搜索面板同一对出口；新建收藏优先用纠正后的词
                          做标题）。放在 AI 找站 / 投稿收录之后、提示之前 */}
                      <div className="pt-1 max-w-md mx-auto text-left">
                        <WantedActions query={query} correctedQuery={correction?.corrected ?? null} />
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        提示：输入 <span className="font-mono text-primary">&gt;</span> 可执行系统控制指令，或输入 <span className="font-mono text-primary">?</span> 呼出 AI 助手
                      </div>
                    </>
                  )}
                  {query.trim() && (
                    <div className="pt-2 flex flex-col items-center gap-2">
                      <div className="text-[11px] text-muted-foreground flex items-center gap-1">
                        <ExternalLink className="h-3 w-3 text-primary" />
                        <span>一键全网聚合搜索「{query.trim()}」：</span>
                      </div>
                      <div className="flex flex-wrap items-center justify-center gap-2">
                        <a
                          href={safeHref(`https://www.google.com/search?q=${encodeURIComponent(query.trim())}`)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setOpen(false)}
                          className="text-xs px-2.5 py-1 rounded-lg bg-blue-500/10 text-blue-700 dark:text-blue-400 hover:bg-blue-500/20 border border-blue-500/20 transition-colors inline-flex items-center gap-1"
                        >
                          <span className="font-semibold">Google</span>
                        </a>
                        <a
                          href={safeHref(`https://github.com/search?q=${encodeURIComponent(query.trim())}`)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setOpen(false)}
                          className="text-xs px-2.5 py-1 rounded-lg bg-neutral-500/10 text-neutral-800 dark:text-neutral-200 hover:bg-neutral-500/20 border border-neutral-500/20 transition-colors inline-flex items-center gap-1"
                        >
                          <span className="font-semibold">GitHub</span>
                        </a>
                        <a
                          href={safeHref(`https://www.baidu.com/s?wd=${encodeURIComponent(query.trim())}`)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setOpen(false)}
                          className="text-xs px-2.5 py-1 rounded-lg bg-rose-500/10 text-rose-700 dark:text-rose-400 hover:bg-rose-500/20 border border-rose-500/20 transition-colors inline-flex items-center gap-1"
                        >
                          <span className="font-semibold">百度</span>
                        </a>
                        <a
                          href={safeHref(`https://www.bing.com/search?q=${encodeURIComponent(query.trim())}`)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => setOpen(false)}
                          className="text-xs px-2.5 py-1 rounded-lg bg-cyan-500/10 text-cyan-700 dark:text-cyan-400 hover:bg-cyan-500/20 border border-cyan-500/20 transition-colors inline-flex items-center gap-1"
                        >
                          <span className="font-semibold">Bing</span>
                        </a>
                      </div>
                    </div>
                  )}
                </div>
              )}
              {/* 站点通道挂了但插件有结果：说清「下面不完整」，不要让用户以为整站就这些 */}
              {!loading && sitesUnavailable && displayHits.length === 0 && !!pluginHits && pluginHits.items.length > 0 && (
                <div className="px-3 py-2 text-[11px] text-amber-700 dark:text-amber-400">
                  站点检索通道暂时不可用，以下只有插件结果。
                </div>
              )}
    </>
  )
}

export function SpotlightSearchContent({ c }: { c: SpotlightController }) {
  const { router, setOpen, omni, query, setQuery, loading, pluginHits, videoHits, totalVideoCount, sitesUnavailable, semanticUnavailable, pluginUnavailable, pluginSemanticFallback, selectedIndex, setNocorrectQuery, rankedHits, didYouMean, correction, copiedId, setArchiveSite, setArchiveReaderOpen, preferences, matchedTools, inputRef, openSite, externalSearchHref, externalSearchName, isCommandMode, isAiMode, quicklinkMatch, quicklinkActive, quicklinkOffset, handleApplySuggestion, handleCopy, openQuicklink, displayHits, hiddenProxyHits, isCnDirectOnly, setNetworkMode, relatedStartIndex, optionIdOf } = c
  return (
    <>
          {/* C. 默认混合检索模式 */}
          {!isCommandMode && !isAiMode && (
            <>
              {/* 快捷链接：命令命中时置顶一行（mono 前缀 chip + 在哪搜 + 回车直达），占导航位 0 */}
              {quicklinkActive && quicklinkMatch.kind === 'hit' && quicklinkMatch.url && (
                <div role="listbox" id="spotlight-quicklink-listbox" aria-label="快捷链接" className="space-y-1">
                  <div
                    onClick={() => openQuicklink()}
                    id={optionIdOf(0)}
                    role="option"
                    aria-selected={selectedIndex === 0}
                    className={`group flex items-center justify-between p-2.5 rounded-xl cursor-pointer transition-colors ${
                      selectedIndex === 0 ? 'bg-primary/10 text-primary' : 'hover:bg-muted/40 text-foreground'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <span className="px-2 py-0.5 rounded text-xs font-mono font-bold bg-primary text-primary-foreground shrink-0">
                        !{quicklinkMatch.entry.quickPrefix}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold truncate group-hover:text-primary transition-colors">
                          在 {quicklinkMatch.entry.title} 搜索：{quicklinkMatch.arg ? `"${quicklinkMatch.arg}"` : '(全部)'}
                        </div>
                        <div className="text-[11px] text-muted-foreground truncate leading-relaxed">
                          {quicklinkMatch.entry.href}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0 ml-2">
                      <span className="text-[11px] text-muted-foreground">回车直达</span>
                      <ExternalLink className="w-3.5 h-3.5 text-muted-foreground group-hover:text-primary transition-colors" />
                    </div>
                  </div>
                </div>
              )}

              {loading && (
                <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="w-4 h-4 animate-spin text-primary" />
                  <span>正在执行 RRF 多通道混合召回...</span>
                </div>
              )}

              <SpotlightEmptyState c={c} />

              {/* 语义未就绪必须外显：用户有权知道结果是关键词召回而不是语义召回 */}
              {!loading && query.trim() && !sitesUnavailable && semanticUnavailable && (
                <div className="px-3 py-1.5 text-[11px] text-muted-foreground">
                  语义检索未就绪（未配置本地模型），当前为关键词 / 拼音 / 全文混合召回。
                </div>
              )}

              {/* 智能拼写纠错 / 意图猜测建议：有自动纠正时只显示纠正横幅 */}
              {correction ? (
                <div
                  role="status"
                  className="mx-3 my-2 px-3 py-2 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-between text-xs"
                >
                  <div className="flex items-center gap-1.5 text-foreground flex-wrap">
                    <span className="text-primary font-medium flex items-center gap-1">
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>已替你纠正为：</span>
                    </span>
                    <button
                      type="button"
                      className="font-bold underline text-primary hover:text-primary/80 cursor-pointer text-left"
                      onClick={() => handleApplySuggestion(correction.corrected)}
                    >
                      {correction.corrected}
                    </button>
                    <span>不是这个？</span>
                    <button
                      type="button"
                      className="font-medium underline underline-offset-2 text-primary hover:no-underline cursor-pointer text-left"
                      onClick={() => {
                        setNocorrectQuery(correction.original)
                        omni.retry()
                      }}
                    >
                      搜原来的「{correction.original}」
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => omni.dismissCorrection()}
                    aria-label="关闭纠正提示"
                    className="text-muted-foreground hover:text-foreground p-1 rounded-md cursor-pointer ml-2"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : didYouMean && query.trim().toLowerCase() !== didYouMean.toLowerCase() ? (
                <div className="mx-3 my-2 px-3 py-2 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-between text-xs">
                  <div className="flex items-center gap-1.5 text-foreground flex-wrap">
                    <span className="text-primary font-medium flex items-center gap-1">
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>您是不是想搜：</span>
                    </span>
                    <button
                      type="button"
                      className="font-bold underline text-primary hover:text-primary/80 cursor-pointer text-left"
                      onClick={() => handleApplySuggestion(didYouMean)}
                    >
                      {didYouMean}
                    </button>
                    <span>？</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => omni.dismissCorrection()}
                    aria-label="关闭建议"
                    className="text-muted-foreground hover:text-foreground p-1 rounded-md cursor-pointer ml-2"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : null}

              {/* P0-C：平替意图/粘贴域名时首行直出 1 键找国内直连平替（1214 live delta） */}
              {(() => {
                if (!query.trim() || isCommandMode || isAiMode) return null
                const simInfo = resolveSimilarModeInput(query)
                const isSimIntent = simInfo.similarMode || detectDiscoveryIntent(query) === 'similar'
                if (!isSimIntent) return null
                const targetQuery = simInfo.similarMode ? simInfo.query : query.trim()
                return (
                  <button
                    type="button"
                    data-testid="spotlight-similar-intent-banner"
                    onClick={() => {
                      setOpen(false)
                      router.push(`/similar?q=${encodeURIComponent(targetQuery)}`)
                    }}
                    className="mb-2 flex w-full items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2.5 text-left text-xs hover:bg-primary/10 transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Radar className="h-4 w-4 text-primary shrink-0" />
                      <span className="truncate font-medium text-foreground">
                        查找「{targetQuery}」的国内直连 / 开源免费平替
                      </span>
                    </span>
                    <span className="inline-flex items-center gap-1 shrink-0 font-medium text-primary">
                      <span>立即对比</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </span>
                  </button>
                )
              })()}

              {/* 直连模式防死胡同自救：搜到被隐藏的海外名站秒推平替（1214 live delta） */}
              {isCnDirectOnly && hiddenProxyHits.length > 0 && !isCommandMode && !isAiMode && (
                <div
                  data-testid="spotlight-proxy-hidden-rescue"
                  className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-success/30 bg-success/10 px-3 py-2 text-xs"
                >
                  <span className="text-foreground min-w-0">
                    「<strong>{hiddenProxyHits[0]?.site?.title || query.trim()}</strong>」
                    {hiddenProxyHits.length > 1 ? `等 ${hiddenProxyHits.length} 个站点` : ''}
                    需海外网络，当前「仅国内直连」模式已隐藏
                  </span>
                  <span className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        const target = hiddenProxyHits[0]?.site?.title || query.trim()
                        setOpen(false)
                        router.push(`/similar?q=${encodeURIComponent(target)}`)
                      }}
                      className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90 cursor-pointer"
                    >
                      <span>查看国内直连平替</span>
                      <ArrowRight className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setNetworkMode('all')}
                      className="rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:border-primary/40 cursor-pointer"
                    >
                      显示全部站点
                    </button>
                  </span>
                </div>
              )}

              {/* 意图扩展卡片（投机/对比/架构/实操/极速工具，与内联面板同源注册表） */}
              {!isCommandMode && !isAiMode && (
                <OmnibarIntentCards
                  query={query}
                  speculativeEnabled={preferences.speculativeZeroRttEnabled}
                  tools={matchedTools}
                  onToolSelect={(tool) => {
                    setQuery(tool.sampleQuery)
                    inputRef.current?.focus()
                  }}
                />
              )}

              <SpotlightResults
                displayHits={displayHits}
                relatedStartIndex={relatedStartIndex}
                relatedCount={rankedHits.related.length}
                videoHits={videoHits}
                totalVideoCount={totalVideoCount}
                pluginHits={pluginHits}
                pluginSemanticFallback={pluginSemanticFallback}
                selectedIndex={selectedIndex}
                quicklinkOffset={quicklinkOffset}
                copiedId={copiedId}
                query={query}
                optionIdOf={optionIdOf}
                openSite={openSite}
                handleCopy={handleCopy}
                onHealed={(id, url) => omni.patchHit(id, { url, status: 'active' })}
                onHealToast={(kind, title, description) => {
                  if (kind === 'success') toast.success(title)
                  else if (kind === 'error') toast.error(title, { description })
                  else toast.info(title)
                }}
                onArchive={(site) => {
                  setArchiveSite(site)
                  setArchiveReaderOpen(true)
                }}
                onNavigate={(href) => router.push(href)}
                onClose={() => setOpen(false)}
              />

              <SpotlightZeroResults c={c} />
              {/* 插件通道挂了但站点有结果：不能让「插件市场没有匹配」冒充事实 */}
              {!loading && pluginUnavailable && displayHits.length > 0 && (
                <div className="px-3 py-2 text-[11px] text-amber-700 dark:text-amber-400 border-t border-border/40">
                  插件检索通道暂时不可用，以下只有站点结果。
                </div>
              )}
              {/* 当有检索结果时，在列表底部也常驻提供全网聚合搜索入口 */}
              {query.trim() && displayHits.length > 0 && (
                <div className="pt-2.5 pb-1 px-2 border-t border-border/40 mt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-muted-foreground">
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <ExternalLink className="h-3 w-3 text-primary shrink-0" />
                    <span>全网聚合搜索「{query.trim()}」：</span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <a
                      href={safeHref(`https://www.google.com/search?q=${encodeURIComponent(query.trim())}`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setOpen(false)}
                      className="px-2 py-0.5 rounded text-[11px] bg-blue-500/10 text-blue-700 dark:text-blue-400 hover:bg-blue-500/20 border border-blue-500/20 transition-colors font-medium"
                    >
                      Google
                    </a>
                    <a
                      href={safeHref(`https://github.com/search?q=${encodeURIComponent(query.trim())}`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setOpen(false)}
                      className="px-2 py-0.5 rounded text-[11px] bg-neutral-500/10 text-neutral-800 dark:text-neutral-200 hover:bg-neutral-500/20 border border-neutral-500/20 transition-colors font-medium"
                    >
                      GitHub
                    </a>
                    <a
                      href={safeHref(`https://www.baidu.com/s?wd=${encodeURIComponent(query.trim())}`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setOpen(false)}
                      className="px-2 py-0.5 rounded text-[11px] bg-rose-500/10 text-rose-700 dark:text-rose-400 hover:bg-rose-500/20 border border-rose-500/20 transition-colors font-medium"
                    >
                      百度
                    </a>
                    <a
                      href={safeHref(`https://www.bing.com/search?q=${encodeURIComponent(query.trim())}`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => setOpen(false)}
                      className="px-2 py-0.5 rounded text-[11px] bg-cyan-500/10 text-cyan-700 dark:text-cyan-400 hover:bg-cyan-500/20 border border-cyan-500/20 transition-colors font-medium"
                    >
                      Bing
                    </a>
                  </div>
                </div>
              )}
              {/* 站外出口：默认搜索引擎是用户显式选的外部引擎时，一键跳出去搜当前词。
                  externalSearchUrl 在 internal / 空查询时返回 null，所以这一行只在
                  「有查询词且配了外部引擎」时出现；零结果时同样出现（聚合块只在有结果时出现）。 */}
              {externalSearchHref && externalSearchName && (
                <div className="pt-2.5 pb-1 px-2 border-t border-border/40 mt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-muted-foreground">
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <ExternalLink className="h-3 w-3 text-primary shrink-0" />
                    <span>站内没有想要的？去站外搜「{query.trim()}」：</span>
                  </div>
                  <a
                    href={safeHref(externalSearchHref)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setOpen(false)}
                    aria-label={`在 ${externalSearchName} 中搜索「${query.trim()}」`}
                    className="px-2 py-1 rounded text-[11px] bg-primary/10 text-primary hover:bg-primary/20 border border-primary/20 transition-colors font-medium"
                  >
                    在 {externalSearchName} 中搜索
                  </a>
                </div>
              )}
            </>
          )}
    </>
  )
}

export function SpotlightFooter({ c }: { c: SpotlightController }) {
  return (
    <>
        {/* 底部快捷键指南栏：↑↓ 与 ↵ 是硬件键，触屏按不到；而 > 与 ? 是打得出来的
            输入前缀，软键盘上有，所以只摘掉前两项，后缀提示留给触屏用户。 */}
        <div className="px-4 py-2.5 border-t border-border/50 bg-muted/30 text-[11px] text-muted-foreground flex items-center justify-between">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1 pointer-coarse:hidden">
              <kbd className="rounded border bg-background px-1 py-0.5 text-[10px]">↑↓</kbd>
              <span>选择</span>
            </span>
            <span className="flex items-center gap-1 pointer-coarse:hidden">
              <kbd className="rounded border bg-background px-1 py-0.5 text-[10px]">↵</kbd>
              <span>执行/打开</span>
            </span>
            <span className="hidden sm:flex items-center gap-1">
              <kbd className="rounded border bg-background px-1 py-0.5 text-[10px]">&gt;</kbd>
              <span>指令模式</span>
            </span>
            <span className="hidden sm:flex items-center gap-1">
              <kbd className="rounded border bg-background px-1 py-0.5 text-[10px]">?</kbd>
              <span>AI 问答</span>
            </span>
          </div>

          <div className="hidden min-[420px]:block text-[10px] text-muted-foreground font-mono truncate">
            RRF Multi-Channel Fusion
          </div>
        </div>
    </>
  )
}

export function SpotlightOnDemandModals({ c }: { c: SpotlightController }) {
  const { open, healthAuditOpen, setHealthAuditOpen, starMapOpen, setStarMapOpen, airdropOpen, setAirdropOpen, archiveSite, archiveReaderOpen, setArchiveReaderOpen } = c
  return (
    <>
      {/* 站点健康自治巡检与无感自愈中枢 */}
      {healthAuditOpen && (
        <SiteHealthAuditModal open={healthAuditOpen} onClose={() => setHealthAuditOpen(false)} />
      )}

      {/* 知识星图与拓扑演进中枢 */}
      {starMapOpen && <KnowledgeStarMapModal open={starMapOpen} onOpenChange={setStarMapOpen} />}

      {/* 离线快照纯净阅读器 */}
      {archiveReaderOpen && (
        <SiteArchiveReaderModal
          site={archiveSite}
          open={archiveReaderOpen}
          onOpenChange={setArchiveReaderOpen}
        />
      )}

      {/* NavDrop 跨标签页快传（BroadcastChannel，仅同一浏览器） */}
      {airdropOpen && <P2PAirDropModal open={airdropOpen} onOpenChange={setAirdropOpen} />}
    </>
  )
}

