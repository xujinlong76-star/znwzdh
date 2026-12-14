'use client'

/**
 * ⌘K 面板结果列表（站点/视频/插件三段）：从 spotlight-modal 抽出的
 * 纯呈现子组件，状态与动作全部由壳经 props 注入。行 id 编号与
 * selectedIndex 的扁平定义一致（quicklink 行占位时整体后移）。
 */

import { Fragment } from 'react'
import { AlertTriangle, ArrowRight, BookOpen, Check, Copy, ExternalLink, Layers, Sparkles, Store, Video } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { SiteFavicon } from '@/components/site-favicon'
import { AlgorithmHudBadge } from '../algorithm-hud-badge'
import { WaybackHealAction } from '@/components/search/omnibar-extensions'
import { formatDuration } from '@/lib/video-format'
import { VIDEO_PLATFORM_REGISTRY } from '@/lib/video-platform-registry'
import { safeHref, safeWindowOpen } from '@/lib/safe-url'
import { searchHref } from '@/lib/search-page'
import type { HubPluginSearchResponse } from '@/lib/navhub-api/plugins'
import type { HubSearchHit } from '@/lib/navhub-api/types'
import type { NavigationSubItem } from '@/types/navigation'

const CHANNEL_BADGES: Record<string, { label: string; className: string }> = {
  exact: { label: '精确', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30' },
  fts: { label: '全文', className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' },
  pinyin: { label: '拼音', className: 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30' },
  semantic: { label: '语义', className: 'bg-purple-500/10 text-purple-700 dark:text-purple-300 border-purple-500/30' },
  personal: { label: '个性化', className: 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/30' },
  ctr: { label: '点击偏好', className: 'bg-sky-info/10 text-sky-info-foreground border-sky-info/30' },
}

export interface SpotlightResultsProps {
  displayHits: HubSearchHit[]
  relatedStartIndex: number
  relatedCount: number
  videoHits: NavigationSubItem[]
  totalVideoCount: number
  pluginHits: HubPluginSearchResponse | null
  pluginSemanticFallback: boolean
  selectedIndex: number
  quicklinkOffset: number
  copiedId: string | null
  query: string
  optionIdOf: (index: number) => string
  openSite: (site: { id: string; title?: string | null; url: string; iconKey?: string | null }, hit?: HubSearchHit, position?: number) => void
  handleCopy: (url: string, id: string, e: React.MouseEvent) => void
  onHealed: (siteId: string, recoveryUrl: string) => void
  onHealToast: (kind: 'success' | 'info' | 'error', title: string, description?: string) => void
  onArchive: (site: { id: string; title: string; url: string; description?: string | null }) => void
  onNavigate: (href: string) => void
  onClose: () => void
}

export function SpotlightResults({
  displayHits,
  relatedStartIndex,
  relatedCount,
  videoHits,
  totalVideoCount,
  pluginHits,
  pluginSemanticFallback,
  selectedIndex,
  quicklinkOffset,
  copiedId,
  query,
  optionIdOf,
  openSite,
  handleCopy,
  onHealed,
  onHealToast,
  onArchive,
  onNavigate,
  onClose,
}: SpotlightResultsProps) {
  return (
    <>
{/* 站点检索结果列表 (RRF 混合召回) */}
{displayHits.length > 0 && (
  <div role="listbox" id="spotlight-site-listbox" aria-label={`站点检索结果，共 ${displayHits.length} 条`} className="space-y-1">
    <div role="presentation" className="px-3 py-1 text-xs font-semibold text-muted-foreground flex items-center justify-between">
      <span className="flex items-center gap-1.5">
        <Layers className="w-3.5 h-3.5" />
        <span>导航站点（RRF 混合多通道排序）</span>
      </span>
      <span className="flex items-center gap-2">
        <span className="text-[11px] font-mono text-muted-foreground">{displayHits.length} 条命中</span>
        <button
          type="button"
          onClick={() => {
            onClose()
            onNavigate(searchHref({ q: query }))
          }}
          className="text-[11px] text-primary hover:underline"
        >
          查看全部
        </button>
      </span>
    </div>

    {/* 展示列表是重排后的 displayHits（失效站点已剔除、精确名称置顶、
        无强匹配时为空→走真空态）。语义联想组（related）单独标注"相关推荐"。 */}
    {displayHits.map((hit, idx) => {
      const isSelected = idx + quicklinkOffset === selectedIndex
      const site = hit.site
      if (!site) return null
      // “可能死链”只认 status === 'broken'（与 /search 结果页同口径）：
      // health.ok=false 不等于死链——WAF/风控拦截站（BOT_BLOCKED）与
      // 从未巡检站的 ok 都为 false（NULL 折叠），按 ok 标会把活站与未测站
      // 都打成“可能死链”。真死链由批量巡检连续失败后置 status=broken。
      const isBroken = site.status === 'broken'
      const channels = Object.keys(hit.contributions)

      return (
        <Fragment key={hit.siteId}>
          {idx === relatedStartIndex && relatedCount > 0 && (
            <div role="presentation" className="px-3 pt-2 pb-1 text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-violet-500" />
              <span>相关推荐</span>
            </div>
          )}
        <div
          onClick={() => {
            openSite(site, hit, idx + 1)
            onClose()
          }}
          id={optionIdOf(idx + quicklinkOffset)}
          role="option"
          aria-selected={isSelected}
          className={`group flex items-center justify-between p-2.5 rounded-xl cursor-pointer transition-colors ${
            isSelected ? 'bg-primary/10 text-primary' : 'hover:bg-muted/40 text-foreground'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-8 h-8 rounded-lg bg-muted/60 border border-border/60 flex items-center justify-center shrink-0 overflow-hidden">
              <SiteFavicon title={site.title} url={site.url} icon={site.iconKey ?? undefined} className="w-5 h-5 object-contain" />
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold truncate group-hover:text-primary transition-colors">
                  {site.title}
                </span>
                {isBroken && (
                  <Badge variant="destructive" className="text-[10px] py-0 px-1.5 h-4 flex items-center gap-1">
                    <AlertTriangle className="w-2.5 h-2.5" />
                    <span>可能死链</span>
                  </Badge>
                )}
              </div>
              <div className="text-[11px] text-muted-foreground truncate leading-relaxed">
                {site.description || site.url}
              </div>
            </div>
          </div>

          {/* 右侧：RRF 通道徽标与快捷自愈动作 */}
          <div className="flex items-center gap-1.5 shrink-0 ml-2">
            <div className="hidden sm:flex items-center gap-1">
              {channels.map((ch) => {
                const meta = CHANNEL_BADGES[ch]
                if (!meta) return null
                return (
                  <span
                    key={ch}
                    title={ch === 'personal' ? '来自你近 30 天的点击与收藏偏好（可在「偏好设置」查看或清理画像）' : undefined}
                    className={`text-[10px] px-1.5 py-0.2 rounded-full border font-medium ${meta.className}`}
                  >
                    {meta.label}
                  </span>
                )
              })}
            <AlgorithmHudBadge contributions={hit.contributions} />
            </div>

            {/* 死链一键自愈按钮 */}
            {isBroken && (
              <WaybackHealAction
                siteId={site.id}
                onHealed={onHealed}
                onToast={onHealToast}
              />
            )}

            <button
              type="button"
              className="p-1.5 -m-0.5 rounded-md text-muted-foreground hover:text-foreground focus-visible:opacity-100 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity"
              title="离线纯净阅读快照"
              aria-label={`离线纯净阅读 ${site.title}`}
              onClick={(e) => {
                e.stopPropagation()
                onArchive(site)
              }}
            >
              <BookOpen className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              className="p-1.5 -m-0.5 rounded-md text-muted-foreground hover:text-foreground focus-visible:opacity-100 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity"
              title="复制网址"
              aria-label={`复制网址 ${site.url}`}
              onClick={(e) => handleCopy(site.url, site.id, e)}
            >
              {copiedId === site.id ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
            </button>

            <ExternalLink className="w-3.5 h-3.5 text-muted-foreground group-hover:text-primary transition-colors" />
          </div>
        </div>
        </Fragment>
      )
    })}
  </div>
)}

{/* 精选技术视频召回 */}
{videoHits.length > 0 && (
  <div role="listbox" id="spotlight-video-listbox" aria-label={`视频检索结果，共 ${videoHits.length} 条`} className="pt-2 border-t border-border/40 space-y-1">
    <div className="px-3 py-1 text-xs font-semibold text-muted-foreground flex items-center justify-between">
      <span className="flex items-center gap-1.5">
        <Video className="w-3.5 h-3.5 text-blue-500" />
        <span>精选技术视频 (Video Hub)</span>
      </span>
      <span className="flex items-center gap-2">
        <span className="text-[11px] font-mono text-muted-foreground">{totalVideoCount} 条命中</span>
        <button
          type="button"
          onClick={() => {
            onClose()
            onNavigate(`/videos?q=${encodeURIComponent(query)}`)
          }}
          className="text-[11px] text-primary hover:underline"
        >
          查看全部视频
        </button>
      </span>
    </div>

    {videoHits.map((video, idx) => {
      const itemIndex = quicklinkOffset + displayHits.length + idx
      const isSelected = itemIndex === selectedIndex
      const platform = video.videoConfig?.type
      const author = video.videoConfig?.author
      const duration = video.videoConfig?.durationSec ? formatDuration(video.videoConfig.durationSec) : null

      return (
        <div
          key={video.id || idx}
          onClick={() => {
            onClose()
            if (video.href) safeWindowOpen(video.href)
          }}
          id={optionIdOf(itemIndex)}
          role="option"
          aria-selected={isSelected}
          aria-label={`技术视频：${video.title}${author ? `，UP主：${author}` : ''}${duration ? `，时长：${duration}` : ''}`}
          className={`group flex items-center justify-between p-2.5 rounded-xl cursor-pointer transition-colors ${
            isSelected ? 'bg-primary/10 text-primary' : 'hover:bg-muted/40 text-foreground'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-12 h-8 rounded-md bg-muted/80 border border-border/60 flex items-center justify-center shrink-0 overflow-hidden relative">
              {video.icon || video.mediaProxyIconUrl ? (
                // 优先用服务端预签的代理封面：B 站直链会被 ORB/403 拦截
                //（2026-11-20 实测：搜 Python 时 4 张 hdslb 封面 2×ORB + 2×403）。
                // /api/videos 搜索路径已下发 mediaProxyIconUrl；无代理地址时回落直链。
                <img
                  src={video.mediaProxyIconUrl || (video.icon?.startsWith('//') ? `https:${video.icon}` : video.icon)}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <Video className="w-4 h-4 text-primary" />
              )}
              {duration && (
                <span className="absolute bottom-0.5 right-0.5 text-[8px] font-mono px-0.5 rounded bg-black/80 text-white leading-tight">
                  {duration}
                </span>
              )}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold truncate group-hover:text-primary transition-colors">
                  {video.title}
                </span>
                {platform && (
                  <Badge variant="outline" className="text-[9px] h-3.5 px-1 shrink-0 font-normal">
                    {(Object.hasOwn(VIDEO_PLATFORM_REGISTRY, platform) ? VIDEO_PLATFORM_REGISTRY[platform]?.shortName : undefined) ?? platform}
                  </Badge>
                )}
              </div>
              <div className="text-[11px] text-muted-foreground truncate leading-relaxed">
                {author ? `UP主: ${author}` : ''} {video.description || ''}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 ml-2">
            <ExternalLink className="w-3.5 h-3.5 text-muted-foreground group-hover:text-primary transition-colors" />
          </div>
        </div>
      )
    })}
  </div>
)}

{/* 插件市场并行召回 */}
{pluginHits && pluginHits.items.length > 0 && (
  <div role="listbox" id="spotlight-plugin-listbox" aria-label={`插件检索结果，共 ${pluginHits.items.length} 条`} className="pt-2 border-t border-border/40 space-y-1">
    <div className="px-3 py-1 text-xs font-semibold text-muted-foreground flex items-center justify-between">
      <span className="flex items-center gap-1.5">
        <Store className="w-3.5 h-3.5 text-rose-500" />
        <span>插件市场组件 (Plugins)</span>
        {pluginSemanticFallback && (
          <span className="text-[10px] font-normal text-muted-foreground">语义未就绪 · 关键词匹配</span>
        )}
      </span>
      <button
        type="button"
        onClick={() => {
          onClose()
          onNavigate(`/marketplace?q=${encodeURIComponent(query)}`)
        }}
        className="text-[11px] text-primary hover:underline"
      >
        查看全部
      </button>
    </div>

    {pluginHits.items.map((plugin, idx) => {
      const itemIndex = quicklinkOffset + displayHits.length + videoHits.length + idx
      const isSelected = itemIndex === selectedIndex
      return (
        <div
          key={plugin.slug}
          onClick={() => {
            onClose()
            onNavigate(`/marketplace/${encodeURIComponent(plugin.slug)}`)
          }}
          id={optionIdOf(itemIndex)}
          role="option"
          aria-selected={isSelected}
          className={`flex items-center justify-between p-2.5 rounded-xl cursor-pointer transition-colors ${
            isSelected ? 'bg-primary/10 text-primary' : 'hover:bg-muted/40 text-foreground'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-rose-500/10 text-rose-700 dark:text-rose-400 flex items-center justify-center shrink-0">
              <Store className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-semibold truncate">{plugin.name}</div>
              <div className="text-[11px] text-muted-foreground truncate">{plugin.description}</div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <Badge variant="outline" className="text-[10px] bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/20">
              {plugin.kind}
            </Badge>
            <ArrowRight className="w-3.5 h-3.5 text-muted-foreground" />
          </div>
        </div>
      )
    })}
  </div>
)}

    </>
  )
}
