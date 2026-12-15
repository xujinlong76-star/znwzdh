/**
 * 插件详情页的六个 tab 面板（preview / diff / impact / raw / history / reviews）。
 * 从 plugin-detail-view.tsx 拆出（第五批 A3.1）：JSX 与交互原样搬运，状态与
 * 处理器仍归壳，props 透传且标识符与壳内同名，保证行为零漂移。
 * 行为由 e2e/plugin-market.spec.ts 七例全链路锁定。
 */
'use client'

import { useMemo, useState } from 'react'

import { AlertTriangle, Boxes, ChevronDown, Copy, ExternalLink, Globe, LayoutGrid, Palette, Search, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { SiteFavicon } from '@/components/site-favicon'
import Link from 'next/link'
import { cn } from '@/lib/utils'
import { safeHref, safeWindowOpen } from '@/lib/safe-url'
import { PluginDiffView } from '@/components/plugins/plugin-diff-view'
import { PluginInstallTrendChart } from '@/components/plugins/plugin-install-trend'
import { PluginReviewSection } from '@/components/plugins/plugin-review-section'
import { PluginVersionTimeline } from '@/components/plugins/plugin-version-timeline'
import type { HubPluginItem } from '@/lib/navhub-api/plugins';
import { pluginKindLabel, PLUGIN_MANIFEST_FILE_SUFFIX } from '@/lib/plugins/plugin-manifest'
import { KIND_ICONS, KIND_TONES } from '@/lib/plugins/kind-meta'
import { themeTokenEntries } from '@/lib/plugins/theme-tokens'
import type { DetailTab } from './detail-shared'

/**
 * 引擎图标有两种合法形态：图片 URL（http(s)/站内绝对路径/data:image）或 emoji 短文本
 * （种子数据里的搜索引擎包全部用 emoji，见 packages/core 的清单契约：icon ≤8 字符、禁远程地址）。
 *
 * 历史 bug：直接把 emoji 塞进 `<img src>`，浏览器会按**当前路径**解析成相对地址，
 * 于是在 `/marketplace/code-and-package-search-pack` 上产生
 * `/marketplace/%F0%9F%94%8E` 之类的请求并 404（一次详情页 6 条）。
 */
function isImageIcon(value: string): boolean {
  const v = value.trim()
  return /^(https?:\/\/|\/|data:image\/|blob:)/i.test(v)
}

/**
 * P2-6：截图只渲染可信公网 https 地址。清单只校验 http/https 绝对地址，
 * 渲染层再拦一道：http（明文）、localhost、内网段（10/8、172.16/12、
 * 192.168/16）、回环（127/8、::1）、链路本地/元数据地址（169.254/16，
 * 含 169.254.169.254）一律不渲染——否则浏览器会向内网/元数据端点发请求，
 * 且多数作者截图在媒体代理白名单外会被 403 打破显示。
 */
export function isSafeScreenshotUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return false
  }
  if (url.protocol !== 'https:') return false
  const host = url.hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost') || host === 'metadata.google.internal') return false
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (v4) {
    const a = Number(v4[1])
    const b = Number(v4[2])
    if (a === 0 || a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return false
    return true
  }
  // 十六进制/八进制写法的 IP（如 0x7f.0.0.1）会绕过上面的十进制段判断，同样禁掉
  if (host.split('.').some((part) => /^0x/i.test(part) || /^0\d+$/.test(part))) return false
  const bare = host.replace(/^\[|\]$/g, '')
  // IPv4 映射 IPv6（如 ::ffff:192.168.1.1）：WHATWG URL 会把点分形规范化为
  // ::ffff:c0a8:101，既不命中十进制 v4 分支也不命中 ::1/fe80:/fc/fd 判断，
  // 须在 IPv6 分支显式拦下；::ffff: 前缀一次覆盖点分与十六进制两种形态。
  if (bare.includes(':') && (bare === '::1' || bare.startsWith('::ffff:') || bare.startsWith('fe80:') || bare.startsWith('fc') || bare.startsWith('fd'))) return false
  return true
}
import type { useCopyFeedback } from '@/hooks/use-copy-feedback'

 
interface DetailTabPanelsProps {
  activeTab: DetailTab
  plugin: HubPluginItem
  summary: any
  bundleTotals: any
  payload: any
  rawCopy: ReturnType<typeof useCopyFeedback>
  handleCopyRaw: () => void
  /** 回滚/安装后刷新详情（B-1：时间轴回滚成功后重取详情，刷新已装版本与升级提示） */
  onChanged?: () => void
}

/**
 * 插件详情页签面板：预览 / 清单 / 评价等按 activeTab 切换渲染。
 *
 * @param props 当前页签、插件、清单与复制/刷新回调
 */
export function DetailTabPanels(props: DetailTabPanelsProps) {
  const {
    activeTab,
    plugin,
    summary,
    bundleTotals,
    payload,
    rawCopy,
    handleCopyRaw,
    onChanged,
  } = props
  const [testSearchQuery, setTestSearchQuery] = useState('山羊胡')
  const [siteCategoryFilter, setSiteCategoryFilter] = useState<string>('all')
  const [siteSearchQuery, setSiteSearchQuery] = useState('')
  const [showAllSites, setShowAllSites] = useState(false)

  // P2-6：只渲染白名单通过的公网 https 截图（其余静默丢弃，不占位、不报错）
  const screenshots = (plugin.manifest?.screenshots ?? []).filter(isSafeScreenshotUrl)

  type SitePreviewRecord = {
    title?: string
    url: string
    category?: string
    description?: string
    tags?: string[]
  }
  const sitePackSites: SitePreviewRecord[] = useMemo(
    () => (plugin.kind === 'site-pack' && Array.isArray(payload?.sites) ? payload.sites : []),
    [plugin.kind, payload?.sites],
  )
  const siteCategoryGroups = useMemo(() => {
    const counts = new Map<string, number>()
    for (const s of sitePackSites) {
      const cat = (s.category || '未分类').trim()
      counts.set(cat, (counts.get(cat) ?? 0) + 1)
    }
    return Array.from(counts.entries()).map(([name, count]) => ({ name, count }))
  }, [sitePackSites])

  const filteredPackSites = useMemo(() => {
    const needle = siteSearchQuery.trim().toLowerCase()
    return sitePackSites.filter((s) => {
      if (siteCategoryFilter !== 'all' && (s.category || '未分类').trim() !== siteCategoryFilter) {
        return false
      }
      if (!needle) return true
      return (
        (s.title || '').toLowerCase().includes(needle) ||
        (s.url || '').toLowerCase().includes(needle) ||
        (s.description || '').toLowerCase().includes(needle) ||
        (s.category || '').toLowerCase().includes(needle)
      )
    })
  }, [sitePackSites, siteCategoryFilter, siteSearchQuery])

  const INITIAL_SITE_PREVIEW_COUNT = 24
  const isSiteFilterActive = siteCategoryFilter !== 'all' || siteSearchQuery.trim().length > 0
  const displayedPackSites =
    showAllSites || isSiteFilterActive
      ? filteredPackSites
      : filteredPackSites.slice(0, INITIAL_SITE_PREVIEW_COUNT)
  const hiddenSiteCount = Math.max(0, filteredPackSites.length - displayedPackSites.length)
  return (
    <>
          {activeTab === 'preview' && (
            <div
              role="tabpanel"
              id="plugin-tabpanel-preview"
              aria-labelledby="plugin-tab-preview"
              className="space-y-6"
            >
              {/* 截图/画廊（D 批）：作者在清单里填了真实截图才显示，未填不显示、
                  不造假图、不显示占位假图；点击在新标签页看原图。P2-6：只渲染白名单
                  通过的公网 https 截图，容器 aspect-video 定高 + 1280×720 尺寸属性，
                  不定比例截图用 object-contain，零 CLS；不走 next/image（优化器会以
                  本站身份抓取任意第三方地址）。 */}
              {screenshots.length > 0 && (
                  <div className="space-y-3">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <LayoutGrid className="w-4 h-4 text-primary" />
                      <span>截图预览 ({screenshots.length})</span>
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {screenshots.map((src: string, idx: number) => (
                        <a
                          key={`${src}-${idx}`}
                          href={safeHref(src)}
                          target="_blank"
                          rel="noreferrer noopener"
                          className="block aspect-video rounded-xl border border-border/70 bg-card/60 overflow-hidden hover:border-primary/40 transition-colors"
                        >
                          <img
                            src={src}
                            alt={`${plugin.name} 截图 ${idx + 1}`}
                            width={1280}
                            height={720}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-contain bg-muted/30"
                          />
                        </a>
                      ))}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      截图由作者提供，点击放大查看原图。
                    </p>
                  </div>
                )}
              {/* site-pack 网址包明细展示（支持类目快筛 + 包内搜索 + 24 站折叠，避免 200+ 站点把相似插件推至万像素外） */}
              {plugin.kind === 'site-pack' && sitePackSites.length > 0 && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <Globe className="w-4 h-4 text-sky-info-foreground" />
                      <span className="tabular-nums">包含站点列表 ({sitePackSites.length})</span>
                      <span className="text-xs font-normal text-muted-foreground tabular-nums">
                        · {siteCategoryGroups.length} 个类目
                      </span>
                    </h3>
                    <div className="relative w-full sm:w-64">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
                      <input
                        type="text"
                        aria-label="在包内搜索站点"
                        value={siteSearchQuery}
                        onChange={(e) => setSiteSearchQuery(e.target.value)}
                        placeholder="搜索包内站点名称、域名或简介…"
                        className="h-8 w-full rounded-xl border border-border-strong bg-background pl-8 pr-7 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                      />
                      {siteSearchQuery && (
                        <button
                          type="button"
                          aria-label="清空包内搜索"
                          onClick={() => setSiteSearchQuery('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 类目快筛胶囊 */}
                  {siteCategoryGroups.length > 1 && (
                    <div
                      role="tablist"
                      aria-label="按包内类目筛选站点"
                      className="flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:flex-wrap sm:overflow-visible"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={siteCategoryFilter === 'all'}
                        onClick={() => setSiteCategoryFilter('all')}
                        className={cn(
                          'shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer tabular-nums',
                          siteCategoryFilter === 'all'
                            ? 'bg-primary text-primary-foreground shadow-2xs'
                            : 'bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground',
                        )}
                      >
                        全部 ({sitePackSites.length})
                      </button>
                      {siteCategoryGroups.map((cat) => (
                        <button
                          key={cat.name}
                          type="button"
                          role="tab"
                          aria-selected={siteCategoryFilter === cat.name}
                          onClick={() => setSiteCategoryFilter(cat.name)}
                          className={cn(
                            'shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer tabular-nums',
                            siteCategoryFilter === cat.name
                              ? 'bg-primary text-primary-foreground shadow-2xs'
                              : 'bg-muted/70 text-muted-foreground hover:bg-muted hover:text-foreground',
                          )}
                        >
                          {cat.name} ({cat.count})
                        </button>
                      ))}
                    </div>
                  )}

                  {displayedPackSites.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-border py-10 text-center space-y-2">
                      <p className="text-xs text-muted-foreground">当前筛选条件下没有匹配站点</p>
                      <button
                        type="button"
                        onClick={() => {
                          setSiteCategoryFilter('all')
                          setSiteSearchQuery('')
                        }}
                        className="rounded-lg border border-border bg-background px-3 py-1 text-xs font-medium text-foreground hover:bg-muted"
                      >
                        重置类目与搜索
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                        {displayedPackSites.map((site, idx) => (
                          <div
                            key={`${site.url}-${idx}`}
                            className="rounded-xl border border-border/70 bg-card/60 p-3.5 space-y-2 hover:border-primary/35 transition-colors"
                          >
                            <div className="flex items-center justify-between gap-2 min-w-0">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border/60 bg-background p-0.5">
                                  <SiteFavicon
                                    title={site.title || site.url}
                                    url={site.url}
                                    className="h-4 w-4 rounded-xs object-contain"
                                  />
                                </span>
                                <span className="font-medium text-xs text-foreground truncate">
                                  {site.title}
                                </span>
                              </div>
                              {site.category && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground shrink-0">
                                  {site.category}
                                </span>
                              )}
                            </div>
                            <a
                              href={safeHref(site.url)}
                              target="_blank"
                              rel="noreferrer noopener"
                              className="text-[11px] text-sky-info-foreground hover:underline truncate block"
                            >
                              {site.url}
                            </a>
                            {site.description && (
                              <p className="text-[11px] text-muted-foreground line-clamp-2">
                                {site.description}
                              </p>
                            )}
                            {site.tags && site.tags.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {site.tags.slice(0, 3).map((t: string) => (
                                  <span
                                    key={t}
                                    className="text-[9px] px-1.5 py-0.5 rounded bg-muted/50 text-muted-foreground"
                                  >
                                    #{t}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>

                      {hiddenSiteCount > 0 && (
                        <div className="pt-2 text-center">
                          <button
                            type="button"
                            onClick={() => setShowAllSites(true)}
                            data-testid="detail-expand-all-sites"
                            className="inline-flex items-center gap-1.5 rounded-xl border border-border-strong bg-background px-4 py-2 text-xs font-medium text-foreground hover:bg-muted transition-colors cursor-pointer tabular-nums"
                          >
                            <ChevronDown className="w-3.5 h-3.5" />
                            <span>展开剩余 {hiddenSiteCount} 个站点（共 {filteredPackSites.length} 个）</span>
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* workspace-preset 看板预设明细展示与 Bento 沙箱 */}
              {plugin.kind === 'workspace-preset' && payload?.boards && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <LayoutGrid className="w-4 h-4 text-emerald-500" />
                      <span>预设看板结构与 Bento 空间预览 ({payload.boards.length})</span>
                    </h3>
                    <span className="text-xs text-muted-foreground">
                      基于 12 栅格真实布局比例
                    </span>
                  </div>
                  <div className="space-y-5">
                    {payload.boards.map((b: any, bIdx: number) => (
                      <div
                        key={bIdx}
                        className="rounded-2xl border border-border/70 bg-card/60 p-4 sm:p-5 space-y-3"
                      >
                        <div className="flex items-center justify-between">
                          <h4 className="font-semibold text-xs text-foreground">{b.name}</h4>
                          <span className="text-[11px] text-muted-foreground font-mono">
                            {b.widgets?.length ?? 0} 个小组件
                          </span>
                        </div>

                        {/* 交互式 Mini Bento 沙箱网格 */}
                        <div className="grid grid-cols-12 gap-2.5 p-3.5 rounded-xl bg-muted/20 border border-border/50">
                          {b.widgets?.map((w: any, wIdx: number) => {
                            const colSpan = Math.min(12, Math.max(1, w.colSpan ?? 4))
                            const colClass =
                              colSpan >= 12
                                ? 'col-span-12'
                                : colSpan >= 8
                                ? 'col-span-12 sm:col-span-8'
                                : colSpan >= 6
                                ? 'col-span-12 sm:col-span-6'
                                : colSpan >= 4
                                ? 'col-span-6 sm:col-span-4'
                                : 'col-span-6 sm:col-span-3'

                            return (
                              <div
                                key={wIdx}
                                className={cn(
                                  colClass,
                                  'rounded-xl border border-border/60 bg-background/80 p-3 text-xs space-y-2 shadow-2xs hover:border-emerald-500/50 transition-colors'
                                )}
                              >
                                <div className="flex items-center justify-between text-muted-foreground">
                                  <span className="font-semibold text-foreground truncate">
                                    {w.title || w.type}
                                  </span>
                                  <span className="font-mono text-[9px] px-1.5 py-0.5 rounded bg-muted">
                                    {w.type}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                                  <span className="px-1 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-mono">
                                    {colSpan} 列
                                  </span>
                                  <span>×</span>
                                  <span className="px-1 py-0.5 rounded bg-muted font-mono">
                                    {w.rowSpan ?? 1} 行
                                  </span>
                                </div>
                                <div className="h-6 rounded-md bg-muted/40 border border-border/30 flex items-center justify-center text-[10px] text-muted-foreground font-mono">
                                  Mini Bento Preview
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* theme 主题调色板展示 */}
              {plugin.kind === 'theme' && payload && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <Palette className="w-4 h-4 text-violet-500" />
                      <span>主题色板与变量定义</span>
                    </h3>
                    {payload.accent && (
                      <Badge variant="outline" className="text-xs">
                        强调色系: {payload.accent}
                      </Badge>
                    )}
                  </div>

                  {payload.tokens && Object.keys(payload.tokens).length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
                      {themeTokenEntries(payload.tokens).map(({ key: k, value, colorCss }) => (
                        <div
                          key={k}
                          className="rounded-xl border border-border/60 bg-card/60 p-3.5 space-y-2 flex items-center justify-between"
                        >
                          <div className="space-y-0.5">
                            <span className="font-mono text-xs text-foreground block">{k}</span>
                            <span className="font-mono text-[10px] text-muted-foreground block">
                              {colorCss ?? value}
                            </span>
                          </div>
                          {colorCss ? (
                            <div
                              className="w-8 h-8 rounded-lg border border-border/80 shadow-2xs shrink-0"
                              style={{ backgroundColor: colorCss }}
                            />
                          ) : k === '--radius' ? (
                            // 长度类变量不伪装成颜色：圆角变量就用圆角本身预览
                            <div
                              aria-hidden="true"
                              className="w-8 h-8 border border-border/80 bg-muted/60 shadow-2xs shrink-0"
                              style={{ borderRadius: value }}
                            />
                          ) : (
                            <div
                              aria-hidden="true"
                              className="w-8 h-8 rounded-lg border border-dashed border-border/80 bg-muted/40 shadow-2xs shrink-0"
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">未覆盖任何自定义色彩变量</p>
                  )}
                </div>
              )}

              {/* search-pack 搜索引擎配置展示 */}
              {plugin.kind === 'search-pack' && payload?.engines && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <Search className="w-4 h-4 text-sky-500" />
                      <span>包含的快捷搜索引擎 ({payload.engines.length})</span>
                    </h3>
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground hidden sm:inline">试用测试词:</span>
                      <input
                        type="text"
                        aria-label="试用搜索词"
                        value={testSearchQuery}
                        onChange={(e) => setTestSearchQuery(e.target.value)}
                        placeholder="输入搜索词测试跳转..."
                        className="h-7 px-2.5 rounded-lg border border-border/60 bg-background text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary w-40"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {payload.engines.map((eng: any) => (
                      <div
                        key={eng.prefix}
                        className="p-4 rounded-xl border border-border/70 bg-card/60 space-y-2 hover:border-border transition-all"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {eng.icon && (isImageIcon(eng.icon) ? (
                              <img
                                src={eng.icon}
                                alt={eng.name}
                                width={16}
                                height={16}
                                loading="lazy"
                                decoding="async"
                                className="w-4 h-4 rounded-xs shrink-0 object-contain"
                                onError={(e) => { (e.target as HTMLElement).style.display = 'none' }}
                              />
                            ) : (
                              <span
                                aria-hidden="true"
                                className="w-4 shrink-0 text-center text-sm leading-none"
                              >
                                {eng.icon}
                              </span>
                            ))}
                            <span className="text-sm font-semibold text-foreground truncate">
                              {eng.name}
                            </span>
                          </div>
                          <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-primary/10 text-primary shrink-0">
                            {eng.prefix}
                          </span>
                        </div>
                        {eng.description && (
                          <p className="text-xs text-muted-foreground line-clamp-1">
                            {eng.description}
                          </p>
                        )}
                        <div className="pt-2 border-t border-border/40 flex items-center justify-between gap-2 text-xs">
                          <code className="text-[11px] text-muted-foreground font-mono truncate max-w-[200px]">
                            {eng.searchUrl}
                          </code>
                          <button
                            type="button"
                            onClick={() => safeWindowOpen(eng.searchUrl.replace('{q}', encodeURIComponent(testSearchQuery || '山羊胡')))}
                            className="text-xs text-primary hover:underline flex items-center gap-1 shrink-0 font-medium"
                          >
                            测试直达 <ExternalLink className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* bundle 组合包成员清单 */}
              {plugin.kind === 'bundle' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                      <Boxes className="w-4 h-4 text-amber-500" />
                      <span>
                        组合包成员 ({summary?.bundleItemCount ?? plugin.bundleItems?.length ?? 0})
                      </span>
                    </h3>
                    <span className="text-xs text-muted-foreground">一次安装，按清单顺序复用市场安装管道</span>
                  </div>

                  {plugin.bundleReady === false && (
                    <div className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 flex items-start gap-2 text-xs text-destructive-text">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        部分成员当前不可用（下架/隔离/删除或类型变更），组合包已暂停安装；卸载仅解除组合关系，不会级联移除成员。
                      </span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {(plugin.bundleItems ?? []).map((item) => {
                      const MemberIcon = (KIND_ICONS as Record<string, typeof Boxes>)[item.kind] ?? Boxes
                      const memberTone = (KIND_TONES as Record<string, string>)[item.kind] ?? ''
                      const metric = item.summary
                        ? item.kind === 'site-pack'
                          ? `${item.summary.siteCount ?? 0} 个站点 · ${item.summary.categoryCount ?? 0} 个类目`
                          : item.kind === 'search-pack'
                            ? `${item.summary.engineCount ?? 0} 个搜索引擎`
                            : `${item.summary.themeTokenCount ?? 0} 项主题变量`
                        : null
                      const body = (
                        <>
                          <div className="flex items-center justify-between gap-2 min-w-0">
                            <div className="flex items-center gap-2 min-w-0">
                              {item.icon ? (
                                <span className="text-lg shrink-0">{item.icon}</span>
                              ) : (
                                <MemberIcon className="w-4 h-4 shrink-0 text-muted-foreground" />
                              )}
                              <span className="text-sm font-semibold text-foreground truncate">
                                {item.name ?? item.slug}
                              </span>
                            </div>
                            <Badge variant="outline" className={cn('text-[10px] shrink-0', memberTone)}>
                              {pluginKindLabel(item.kind as Parameters<typeof pluginKindLabel>[0])}
                            </Badge>
                          </div>
                          {item.available ? (
                            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                              <span className="truncate">{metric}</span>
                              <span className="font-mono shrink-0">v{item.version}</span>
                            </div>
                          ) : (
                            <p className="text-[11px] text-destructive-text flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              <span>{item.reason ?? '当前不可用'}</span>
                            </p>
                          )}
                        </>
                      )
                      return item.available ? (
                        <Link
                          key={item.slug}
                          href={`/marketplace/${encodeURIComponent(item.slug)}`}
                          className="p-4 rounded-xl border border-border/70 bg-card/60 space-y-2 hover:border-primary/40 hover:bg-card transition-all"
                        >
                          {body}
                        </Link>
                      ) : (
                        <div
                          key={item.slug}
                          className="p-4 rounded-xl border border-destructive/30 bg-destructive/5 space-y-2"
                        >
                          {body}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 选项卡：版本变更对比 */}
          {activeTab === 'diff' && (
            <div
              role="tabpanel"
              id="plugin-tabpanel-diff"
              aria-labelledby="plugin-tab-diff"
              className="rounded-3xl border border-border/80 glass-surface p-6 sm:p-8 space-y-4 shadow-xs"
            >
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-foreground">版本升级变动明细</h3>
                <p className="text-xs text-muted-foreground">
                  详细比对已安装版本与市场最新版本的站点、分类、小组件及主题样式调整。
                </p>
              </div>
              <PluginDiffView diff={plugin.upgradeDiff} />
            </div>
          )}

          {/* 选项卡 2：影响评估 */}
          {activeTab === 'impact' && (
            <div
              role="tabpanel"
              id="plugin-tabpanel-impact"
              aria-labelledby="plugin-tab-impact"
              className="rounded-2xl border border-border/70 bg-card/60 p-6 space-y-4"
            >
              <h3 className="text-sm font-semibold text-foreground">安装影响评估</h3>
              {plugin.kind === 'bundle' && bundleTotals ? (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                    <div className="p-4 rounded-xl bg-muted/40 border border-border/40">
                      <span className="text-xl font-bold text-foreground block font-mono">
                        {summary?.bundleItemCount ?? plugin.bundleItems?.length ?? 0}
                      </span>
                      <span className="text-xs text-muted-foreground">成员插件</span>
                    </div>
                    <div className="p-4 rounded-xl bg-muted/40 border border-border/40">
                      <span className="text-xl font-bold text-foreground block font-mono">
                        {bundleTotals.sites}
                      </span>
                      <span className="text-xs text-muted-foreground">新增站点（可用成员）</span>
                    </div>
                    <div className="p-4 rounded-xl bg-muted/40 border border-border/40">
                      <span className="text-xl font-bold text-foreground block font-mono">
                        {bundleTotals.engines}
                      </span>
                      <span className="text-xs text-muted-foreground">直达引擎（可用成员）</span>
                    </div>
                    <div className="p-4 rounded-xl bg-muted/40 border border-border/40">
                      <span className="text-xl font-bold text-foreground block font-mono">
                        {bundleTotals.tokens}
                      </span>
                      <span className="text-xs text-muted-foreground">主题变量（需手动启用）</span>
                    </div>
                  </div>
                  <p className="text-[11px] text-muted-foreground leading-relaxed">
                    组合包不包含可执行代码，也不做级联卸载：站点/搜索引擎按等价 URL 去重增量导入；主题类成员仅登记安装，
                    请在「已安装」页显式启用。
                  </p>
                </>
              ) : (
                (() => {
                  const boardCountVal =
                    summary?.boardCount ?? (plugin.kind === 'workspace-preset' ? (Array.isArray(payload?.boards) ? payload.boards.length : 0) : 0)
                  const tokenCountVal =
                    summary?.themeTokenCount ?? (plugin.kind === 'theme' ? Object.keys(payload?.tokens || {}).length : 0)
                  const engineCountVal =
                    summary?.engineCount ?? (plugin.kind === 'search-pack' ? (payload?.engines?.length || 0) : 0)
                  const allKpis = [
                    { key: 'sites', label: '新增站点', value: summary?.siteCount ?? 0, relevant: plugin.kind === 'site-pack' },
                    { key: 'categories', label: '新增分类', value: summary?.categoryCount ?? 0, relevant: plugin.kind === 'site-pack' },
                    { key: 'boards', label: '看板数量', value: boardCountVal, relevant: plugin.kind === 'workspace-preset' },
                    { key: 'tokens', label: '色彩变量', value: tokenCountVal, relevant: plugin.kind === 'theme' },
                    { key: 'engines', label: '直达引擎', value: engineCountVal, relevant: plugin.kind === 'search-pack' },
                  ]
                  // 仅展示与当前插件形态相关或非 0 的指标，避免在网址包下堆出 3 个空白「0」卡
                  const visibleKpis = allKpis.filter((k) => k.relevant || k.value > 0)
                  return (
                    <div
                      className={cn(
                        'grid gap-3 text-center',
                        visibleKpis.length <= 2 ? 'grid-cols-2 max-w-md' : 'grid-cols-2 sm:grid-cols-4',
                      )}
                    >
                      {visibleKpis.map((kpi) => (
                        <div key={kpi.key} className="p-4 rounded-xl bg-muted/40 border border-border/40">
                          <span className="text-xl font-bold text-foreground block font-mono tabular-nums">
                            {kpi.value}
                          </span>
                          <span className="text-xs text-muted-foreground">{kpi.label}</span>
                        </div>
                      ))}
                    </div>
                  )
                })()
              )}

              {summary?.enginePrefixes && summary.enginePrefixes.length > 0 && (
                <div className="pt-2 space-y-1.5">
                  <h4 className="text-xs font-medium text-foreground">包含的直达前缀：</h4>
                  <div className="flex flex-wrap gap-1.5">
                    {summary.enginePrefixes.map((p: string) => (
                      <span
                        key={p}
                        className="text-[11px] font-mono font-bold px-2 py-0.5 rounded-md bg-primary/10 text-primary"
                      >
                        {p}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {summary?.hosts && summary.hosts.length > 0 && (
                <div className="pt-2 space-y-1.5">
                  <h4 className="text-xs font-medium text-foreground">主要站点域名：</h4>
                  <div className="flex flex-wrap gap-1.5">
                    {summary.hosts.map((h: string) => (
                      <span
                        key={h}
                        className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-muted/60 text-muted-foreground"
                      >
                        {h}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* 单插件安装趋势（D 批）：真实安装记录按天聚合 */}
              <PluginInstallTrendChart slug={plugin.slug} />
            </div>
          )}

          {/* 选项卡 3：清单源码 */}
          {activeTab === 'raw' && (
            <div
              role="tabpanel"
              id="plugin-tabpanel-raw"
              aria-labelledby="plugin-tab-raw"
              className="relative rounded-2xl border border-border/70 bg-card/60 p-4 space-y-2"
            >
              <div className="flex items-center justify-between pb-2 border-b border-border/50">
                <span className="text-xs font-mono text-muted-foreground">
                  {plugin.slug}{PLUGIN_MANIFEST_FILE_SUFFIX}
                </span>
                <button
                  type="button"
                  onClick={handleCopyRaw}
                  aria-label={
                    rawCopy.copyFeedback.state === 'copied'
                      ? '插件 JSON 已复制'
                      : rawCopy.copyFeedback.state === 'failed'
                        ? '插件 JSON 复制失败'
                        : '复制插件 JSON'
                  }
                  title={
                    rawCopy.copyFeedback.state === 'failed'
                      ? `复制失败：${rawCopy.copyFeedback.reason}`
                      : '复制插件 JSON'
                  }
                  className="inline-flex items-center gap-1 text-xs px-2.5 py-1 rounded-md border border-border/60 hover:bg-muted text-foreground transition-colors"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>
                    {rawCopy.copyFeedback.state === 'copied'
                      ? '已复制'
                      : rawCopy.copyFeedback.state === 'failed'
                        ? '复制失败'
                        : '复制代码'}
                  </span>
                  <span role="status" className="sr-only">
                    {rawCopy.copyFeedback.reason ?? ''}
                  </span>
                </button>
              </div>
              <pre className="text-xs font-mono text-foreground/90 overflow-x-auto p-2 leading-relaxed max-h-[500px]">
                {JSON.stringify(plugin.manifest, null, 2)}
              </pre>
            </div>
          )}

          {/* 选项卡 4：版本演进时间轴 */}
          {activeTab === 'history' && (
            <div role="tabpanel" id="plugin-tabpanel-history" aria-labelledby="plugin-tab-history">
              <PluginVersionTimeline slug={plugin.slug} currentVersion={plugin.version} installedVersion={plugin.installedVersion} onChanged={onChanged} />
            </div>
          )}

          {/* 选项卡 5：真实用户评价 */}
          {activeTab === 'reviews' && (
            <div role="tabpanel" id="plugin-tabpanel-reviews" aria-labelledby="plugin-tab-reviews">
            <PluginReviewSection
              slug={plugin.slug}
              isInstalled={Boolean(plugin.installed)}
              installedVersion={plugin.installedVersion}
              isOwner={Boolean(plugin.isOwner)}
              initialReviews={
                plugin.reviewStats
                  ? {
                      slug: plugin.slug,
                      stats: plugin.reviewStats,
                      myReview: plugin.myReview ?? null,
                      items: [],
                      total: plugin.reviewStats.reviewCount,
                      limit: 20,
                      offset: 0,
                    }
                  : null
              }
            />
            </div>
          )}
    </>
  )
}
