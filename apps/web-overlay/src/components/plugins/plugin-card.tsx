'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type HubPluginItem, starPlugin, unstarPlugin, installPlugin, uninstallPlugin } from '@/lib/navhub-api/plugins';
import { createPluginShortLink, trackPluginEvent } from '@/lib/navhub-api/governance';
import { pluginKindLabel, resolvePluginDescription } from '@/lib/plugins/plugin-manifest'
import { auditLevelToneClasses } from '@/lib/plugins/audit-report-view'
import { resolveInstallAction, shouldOpenManageOnInstalledTap } from '@/lib/plugins/install-state'
import { isTouchDevice } from '@/lib/platform'
import { formatPackDate } from '@/lib/link-pack'
import { cardTitle } from '@/lib/plugins/display-title'
import { Badge } from '@/components/ui/badge'
import { SiteFavicon } from '@/components/site-favicon'
import { getPluginDomainTheme } from '@/lib/plugins/plugin-domain-theme'
import { usePluginManifestPrefetch } from '@/lib/plugins/use-plugin-manifest'
import dynamic from 'next/dynamic'

const PluginAuditModal = dynamic(
  () => import('./plugin-audit-modal').then((m) => m.PluginAuditModal),
  { ssr: false }
)
import { copyText } from '@/lib/clipboard'
import {
  LayoutGrid,
  Palette,
  Search,
  Boxes,
  Star,
  Download,
  Eye,
  Check,
  ArrowUpCircle,
  ExternalLink,
  Layers,
  Share2,
  Loader2,
  ShieldCheck,
  RotateCcw,
} from 'lucide-react'
import { toast } from 'sonner'
import { failureDescription, failureToastOptions } from '@/lib/failure-guidance'
import { pushPluginUndo } from '@/lib/plugin-undo'
import { cn } from '@/lib/utils'

const WIDGET_TYPE_LABELS: Record<string, string> = {
  'quick-search': '快捷搜索',
  'clock-pomodoro': '时钟番茄钟',
  'weather-clock': '天气时钟',
  'trending-radar': '热点雷达',
  'system-metrics': '系统指标',
  'rss-feed': 'RSS 订阅',
  'favorites-dock': '收藏速览坞',
  'custom-category': '自定义分类',
  'markdown-notes': 'Markdown 笔记',
  'quick-tools': '效率小工具',
  'declarative-widget': '声明式组件',
  'live-api': '实时接口',
  'iframe-embed': '网页嵌入',
  'github-heatmap': 'GitHub 热力图',
  'speculative-terminal': '快捷终端',
  'hyperbolic-radar': '关联雷达',
}

interface PluginCardProps {
  plugin: HubPluginItem
  identity?: string
  onStatusChange?: (updated: HubPluginItem) => void
  onOpenInstallModal?: (plugin: HubPluginItem, mode: 'install' | 'uninstall' | 'upgrade') => void
  /** 点击「预览」打开右侧清单速览抽屉（传了该回调即启用 150ms 悬浮静默预取） */
  onQuickPreview?: (plugin: HubPluginItem) => void
}

/**
 * P2-1 开发者认证徽章，对标 Chrome Web Store「Established Publisher」。
 *
 * 认证规则（产品口径，写死在这里、只展示不推断）：
 * 1. 身份验证通过——作者身份已由中枢核实；
 * 2. 无违规记录——作者名下插件无违规/下架类不良记录。
 * 两条同时满足才算认证，缺一不可。
 *
 * 字段来源与诚实边界：`authorVerified` 由中枢/人工认证流程写入，随插件条目
 * 下发；站内没有自助认证入口，前端只按字段展示，绝不自行推断、绝不自授。
 * 字段缺失（undefined）与 false 一律按「未认证」处理，不显示徽章。
 * 文案沿用详情页既有说法「认证作者」（plugin-detail-view.tsx 的
 * auditReport.verifiedAuthor 处），不另造新词。
 */
export function AuthorVerifiedBadge({ className }: { className?: string }) {
  return (
    <Badge
      variant="outline"
      data-testid="author-verified-badge"
      title="已认证开发者：身份已验证，且无违规记录。认证由站方核实后授予，站内无自助认证入口。"
      className={cn(
        'inline-flex items-center gap-1 text-[10px] text-emerald-700 dark:text-emerald-400 bg-emerald-500/10 border-emerald-500/30',
        className
      )}
    >
      <ShieldCheck className="w-3 h-3" />
      认证作者
    </Badge>
  )
}

/**
 * 插件卡片：展示插件信息，支持安装 / 升级 / 卸载、星标与分享。
 * @param plugin 插件数据
 * @param identity 当前用户身份（用于星标与安装态）
 * @param onStatusChange 安装状态变化后的回调
 * @param onOpenInstallModal 打开安装弹窗的回调
 * @returns 一张插件卡片
 */
export function PluginCard({
  plugin,
  identity,
  onStatusChange,
  onOpenInstallModal,
  onQuickPreview,
}: PluginCardProps) {
  const router = useRouter()
  const domainTheme = getPluginDomainTheme(plugin)
  const DomainIcon = domainTheme.icon
  const { prefetchHandlers } = usePluginManifestPrefetch(plugin.slug, {
    disabled: !onQuickPreview,
  })
  const [starred, setStarred] = useState(Boolean(plugin.starred))
  const [starCount, setStarCount] = useState(plugin.starCount || 0)
  const [starLoading, setStarLoading] = useState(false)
  const [installed, setInstalled] = useState(Boolean(plugin.installed))
  const [installing, setInstalling] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [auditModalOpen, setAuditModalOpen] = useState(false)
  // R2A-6：徽章颜色与文案按真实风险等级渲染（共享映射），只算一次
  const aiAuditTone = plugin.aiAudit ? auditLevelToneClasses(plugin.aiAudit.level) : null

  // D1 更新链路：本地升级成功后不等父级刷新即切换为「已安装」
  const [upgradedTo, setUpgradedTo] = useState<string | null>(null)

  // 父级数据刷新后 prop 会变（如弹窗安装成功后列表重取），本地态必须跟上：
  // 同一 key 的卡片实例不会因 prop 变化重建，useState 只取初值，装完按钮会
  // 一直停在「安装」上，用户可能重复点安装。星标/星数同理（父级重取后回落）。
  // 乐观更新不受影响：本地先改、随后 onStatusChange 补丁回来的 prop 是同一值。
  useEffect(() => {
    setInstalled(Boolean(plugin.installed))
  }, [plugin.installed])
  useEffect(() => {
    // 在途切换时不同步 prop：切换前发出的 board load() 若在切换后 resolve，
    // 旧 starred 经这里写回会把刚切换的状态翻回去；切换结束（starLoading
    // 翻 false）时 effect 重跑，再按最新 prop 同步，不丢跨端改动。
    if (starLoading) return
    setStarred(Boolean(plugin.starred))
    setStarCount(plugin.starCount || 0)
  }, [plugin.starred, plugin.starCount, starLoading])
  const needsUpdate =
    installed &&
    upgradedTo !== plugin.version &&
    resolveInstallAction(plugin.installedVersion, plugin.version) === 'update'

  // P3-4：卡片展示更新日期（取运行时 updatedAt，统一用 formatPackDate 输出 YYYY-MM-DD，与详情头一致；
  // formatPackDate 本身不判空，卡片先守卫 updatedAt 为有限数，无效 / 缺失时 label 为 null，不渲染、不编造日期）。
  const updatedAtLabel =
    typeof plugin.updatedAt === 'number' && Number.isFinite(plugin.updatedAt)
      ? formatPackDate(plugin.updatedAt)
      : null

  /** 星标切换（抽出供失败重试复用；handleStarToggle 只负责卡片点击事件）。 */
  const toggleStar = async () => {
    if (starLoading) return
    setStarLoading(true)

    const prevStarred = starred
    const prevCount = starCount
    const nextStarred = !starred
    setStarred(nextStarred)
    setStarCount(nextStarred ? prevCount + 1 : Math.max(0, prevCount - 1))

    try {
      // 成功路径以回包为准重申 starred/starCount：只补 starCount、不重申
      // starred，会让详情页同款竞态在卡片复现；onStatusChange 同样传回包值，
      // 不用本地推算的 nextStarred/prevCount±1。
      const res = nextStarred
        ? await starPlugin(plugin.slug, identity)
        : await unstarPlugin(plugin.slug, identity)
      setStarred(res.starred)
      setStarCount(res.starCount)
      onStatusChange?.({
        ...plugin,
        starred: res.starred,
        starCount: res.starCount,
      })
    } catch (err) {
      setStarred(prevStarred)
      setStarCount(prevCount)
      toast.error('星标更新失败', failureToastOptions(err, () => void toggleStar()))
    } finally {
      setStarLoading(false)
    }
  }

  // 点星标：阻止卡片跳转，只切换星标态
  const handleStarToggle = async (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    await toggleStar()
  }

  const targetMode: 'install' | 'uninstall' | 'upgrade' = needsUpdate
    ? 'upgrade'
    : installed
      ? 'uninstall'
      : 'install'

  // 点主操作按钮：触屏上「已安装」先进已安装管理页，鼠标点按保持原样（弹卸载确认）
  const handleAction = async (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()

    // P3-6：触屏无 hover，「已安装」点按不直接弹卸载确认——先进已安装管家
    // （/marketplace/installed，复用现有管理页），在那里再选卸载。
    // 鼠标点按保持原样（走下方卸载确认弹窗）；安装 / 更新动作不受影响。
    if (shouldOpenManageOnInstalledTap(targetMode, isTouchDevice())) {
      router.push('/marketplace/installed')
      return
    }

    // 有确认弹窗时统一走弹窗，并精确传递当前动作语义（升级 / 卸载 / 安装），
    // 彻底解决已安装状态下重复弹出安装确认框的交互 BUG
    if (onOpenInstallModal) {
      onOpenInstallModal(plugin, targetMode)
      return
    }

    if (installing) return
    setInstalling(true)
    try {
      if (targetMode === 'uninstall') {
        const res = await uninstallPlugin(plugin.slug, identity, true)
        setInstalled(false)
        setUpgradedTo(null)
        // 批 F B5：卡片直卸（无安装弹窗兜底的回退路径）同样接撤销条：撤销 =
        // 重装直卸前的已装版本，并把卡片本地态（已安装/计数）恢复回来。
        pushPluginUndo({
          kind: 'plugin.uninstall',
          label: `已卸载「${plugin.name}」`,
          undo: async () => {
            try {
              const installedRes = await installPlugin(plugin.slug, identity, {
                version: plugin.installedVersion ?? undefined,
              })
              if (!installedRes.ok) {
                return { ok: false, message: `撤销失败：请在市场重新安装「${plugin.name}」` }
              }
              setInstalled(true)
              setUpgradedTo(null)
              onStatusChange?.({
                ...plugin,
                installed: true,
                installedVersion: plugin.installedVersion,
                installCount: (plugin.installCount ?? 0) + 1,
              })
              return { ok: true }
            } catch (err) {
              return { ok: false, message: `撤销失败：${failureDescription(err)}` }
            }
          },
        })
        toast.success(`已卸载「${plugin.name}」`, {
          description: res.sitesRemoved > 0 ? `已清理 ${res.sitesRemoved} 个关联站点` : undefined,
        })
        onStatusChange?.({
          ...plugin,
          installed: false,
          installedVersion: undefined,
          installCount: Math.max(0, (plugin.installCount ?? 1) - 1),
        })
        return
      }

      const res = await installPlugin(plugin.slug, identity)
      const wasUpdate = needsUpdate
      setInstalled(true)
      if (wasUpdate) setUpgradedTo(plugin.version)
      toast.success(
        wasUpdate
          ? `已更新到 v${plugin.version}！`
          : res.alreadyInstalled
            ? '插件已处于安装状态'
            : '插件安装成功！'
      )
      onStatusChange?.({
        ...plugin,
        installed: true,
        installedVersion: plugin.version,
        installCount: res.plugin?.installCount ?? plugin.installCount + (res.alreadyInstalled ? 0 : 1),
      })
    } catch (err) {
      toast.error(targetMode === 'uninstall' ? '卸载失败' : '安装失败', {
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setInstalling(false)
    }
  }

  // 分享插件：优先站内短链，失败回退完整安装深链，分享不因后端故障中断
  const handleShare = async (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (sharing) return
    setSharing(true)
    trackPluginEvent('plugin_share', plugin.slug)

    // 与详情页同口径：优先站内短链，失败回退完整安装深链，分享不因后端故障中断
    let path = `/marketplace/${encodeURIComponent(plugin.slug)}?install=1`
    try {
      const short = await createPluginShortLink(plugin.slug, { install: true })
      if (short.path) path = short.path
    } catch {
      // 保留长链兜底
    }

    const link = `${window.location.origin}${path}`
    const result = await copyText(link)
    if (result.ok) {
      toast.success('分享链接已复制', { description: '打开即可进入安装确认' })
    } else {
      toast.error('复制失败', { description: result.reason })
    }
    setSharing(false)
  }

  /** 与图标同色系：头部小瓷砖的渐变底座，网址包按 5 大垂类上色破除千卡一面 */
  const kindTileClass = () => {
    switch (plugin.kind) {
      case 'site-pack':
        return domainTheme.iconBoxClass
      case 'workspace-preset':
        return 'bg-emerald-500/10 border-emerald-500/30'
      case 'theme':
        return 'bg-violet-500/10 border-violet-500/30'
      case 'search-pack':
        return 'bg-sky-500/10 border-sky-500/30'
      case 'bundle':
        return 'bg-amber-500/10 border-amber-500/30'
      default:
        return 'bg-muted/60 border-border/40'
    }
  }

  // 按插件类型渲染种类图标（网址包采用垂类专属图标隐喻）
  const renderKindIcon = () => {
    switch (plugin.kind) {
      case 'site-pack':
        return <DomainIcon className="w-4 h-4" />
      case 'workspace-preset':
        return <LayoutGrid className="w-4 h-4 text-emerald-500" />
      case 'theme':
        return <Palette className="w-4 h-4 text-violet-500" />
      case 'search-pack':
        return <Search className="w-4 h-4 text-sky-500" />
      case 'bundle':
        return <Boxes className="w-4 h-4 text-amber-500" />
      default:
        return <Layers className="w-4 h-4 text-muted-foreground" />
    }
  }

  const summary = plugin.summary
  // 渲染插件摘要指标（网址包展示代表站点 Favicon 头像堆叠 + 规模统计，去除重复小地球图标）
  const renderSummaryMetrics = () => {
    if (!summary) return null
    if (plugin.kind === 'site-pack') {
      const hosts: string[] = Array.isArray(summary.hosts)
        ? summary.hosts.filter((h: unknown): h is string => typeof h === 'string' && h.length > 0).slice(0, 5)
        : []
      const siteCount = Number(summary.siteCount ?? 0)
      const categoryCount = Number(summary.categoryCount ?? 0)
      const remaining = Math.max(0, siteCount - hosts.length)

      return (
        <div className="flex w-full items-center justify-between gap-2">
          {hosts.length > 0 ? (
            <div className="flex items-center min-w-0">
              <div className="flex -space-x-1.5">
                {hosts.map((host) => {
                  const cleanHost = host.replace(/^www\./, '')
                  return (
                    <span
                      key={host}
                      title={cleanHost}
                      className="relative flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-background ring-2 ring-card shadow-2xs"
                    >
                      <SiteFavicon
                        title={cleanHost}
                        url={`https://${host}`}
                        className="h-4 w-4 rounded-sm object-contain"
                      />
                    </span>
                  )
                })}
              </div>
              {remaining > 0 && (
                <span className="ml-2 inline-flex items-center rounded-full border border-border/70 bg-background px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground tabular-nums">
                  +{remaining}
                </span>
              )}
            </div>
          ) : null}
          <span className="shrink-0 text-[11px] font-medium text-muted-foreground tabular-nums">
            {siteCount} 站点 · {categoryCount} 类目
          </span>
        </div>
      )
    }
    if (plugin.kind === 'workspace-preset') {
      return (
        <div className="flex flex-col gap-1.5 min-w-0">
          <span className="text-[11px] text-muted-foreground flex items-center gap-1.5 tabular-nums">
            <LayoutGrid className="w-3 h-3 text-emerald-500/70 shrink-0" />
            <span>{summary.boardCount ?? 0} 个看板</span>
            <span>·</span>
            <span>{summary.widgetCount ?? 0} 个组件</span>
          </span>
          {Array.isArray(summary.widgetTypes) && summary.widgetTypes.length > 0 && (
            <div className="flex items-center gap-1 flex-nowrap overflow-hidden">
              {summary.widgetTypes.slice(0, 3).map((wType: string) => (
                <span
                  key={wType}
                  title={wType}
                  className="shrink-0 px-1.5 py-0.5 rounded text-[10px] bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20"
                >
                  {WIDGET_TYPE_LABELS[wType] ?? wType}
                </span>
              ))}
              {summary.widgetTypes.length > 3 && (
                <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">+{summary.widgetTypes.length - 3}</span>
              )}
            </div>
          )}
        </div>
      )
    }
    if (plugin.kind === 'theme') {
      const ACCENT_LABELS: Record<string, string> = {
        violet: '紫罗兰',
        emerald: '极光青 / 墨绿',
        amber: '琥珀暖橙',
        rose: '霓虹粉紫 / 胭脂粉',
        ocean: '海面蓝',
        sky: '天空蓝 / 冰蓝',
        'system-blue': '活力系统天蓝',
        latte: '拿铁暖棕',
      }
      const displayAccent = summary.accent ? ((Object.hasOwn(ACCENT_LABELS, summary.accent) ? ACCENT_LABELS[summary.accent] : undefined) || summary.accent) : '调色板主题'
      return (
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] text-muted-foreground flex items-center gap-1.5">
            <Palette className="w-3 h-3 text-violet-500/70" />
            <span>{summary.accent ? `强调色: ${displayAccent}` : '调色板主题'}</span>
            <span>·</span>
            <span>{summary.themeTokenCount ?? 0} 项变量</span>
          </span>
          {Array.isArray(summary.palettePreview) && summary.palettePreview.length > 0 && (
            <div className="flex items-center gap-1.5 py-0.5" title="主题 5 色调色板实时预览">
              {summary.palettePreview.slice(0, 5).map((color: string, idx: number) => (
                <span
                  key={idx}
                  data-theme-swatch={color}
                  aria-hidden="true"
                  className="w-3.5 h-3.5 rounded-full border border-black/15 dark:border-white/20 shadow-2xs shrink-0 transition-transform hover:scale-110"
                  style={{ backgroundColor: `hsl(${color})` }}
                />
              ))}
              <span className="text-[10px] text-muted-foreground font-mono ml-0.5">色板预览</span>
            </div>
          )}
        </div>
      )
    }
    if (plugin.kind === 'search-pack') {
      return (
        <div className="flex flex-col gap-1.5 min-w-0">
          <span className="text-[11px] text-muted-foreground flex items-center gap-1.5 tabular-nums">
            <Search className="w-3 h-3 text-sky-500/70 shrink-0" />
            <span>{summary.engineCount ?? 0} 个搜索引擎</span>
          </span>
          {Array.isArray(summary.enginePrefixes) && summary.enginePrefixes.length > 0 && (
            <div className="flex items-center gap-1 flex-nowrap overflow-hidden">
              <span className="text-[10px] text-muted-foreground shrink-0">指令:</span>
              {summary.enginePrefixes.slice(0, 3).map((prefix: string) => (
                <kbd
                  key={prefix}
                  className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono bg-muted/80 text-foreground border border-border/80 shadow-2xs"
                >
                  {prefix.startsWith('!') ? prefix : `!${prefix}`}
                </kbd>
              ))}
              {summary.enginePrefixes.length > 3 && (
                <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">+{summary.enginePrefixes.length - 3}</span>
              )}
            </div>
          )}
        </div>
      )
    }
    if (plugin.kind === 'bundle') {
      const kinds: string[] = Array.isArray(summary.bundleKinds) ? summary.bundleKinds : []
      const kindLabels: Record<string, string> = {
        'site-pack': '网址包',
        'search-pack': '搜索包',
        theme: '主题',
      }
      return (
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] text-muted-foreground flex items-center gap-1.5">
            <Boxes className="w-3 h-3 text-amber-500/70" />
            <span>{summary.bundleItemCount ?? 0} 个成员</span>
            {kinds.length > 0 && (
              <>
                <span>·</span>
                <span>{kinds.map((k) => (Object.hasOwn(kindLabels, k) ? kindLabels[k] : undefined) ?? k).join(' + ')}</span>
              </>
            )}
          </span>
          {kinds.length > 0 && (
            <div className="flex items-center gap-1 flex-wrap">
              {kinds.map((k) => (
                <span
                  key={k}
                  className="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20"
                >
                  {(Object.hasOwn(kindLabels, k) ? kindLabels[k] : undefined) ?? k}
                </span>
              ))}
            </div>
          )}
        </div>
      )
    }
    return null
  }

  return (
    <div
      {...prefetchHandlers}
      className={cn(
        'nav-card-glow group relative flex h-full flex-col justify-between rounded-2xl border border-border/70 bg-card/85 backdrop-blur-xs p-4 sm:p-5 shadow-2xs transition-all duration-200 hover:bg-card hover:-translate-y-0.5',
        domainTheme.cardHoverClass,
        plugin.featured && 'border-pinned/45'
      )}
    >
      <div className="space-y-3">
        {/* 头部：垂类图标瓷砖、类型标签与版本 */}
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className={cn('p-2 rounded-xl border flex items-center justify-center transition-transform duration-200 group-hover:scale-105', kindTileClass())}>
              {renderKindIcon()}
            </span>
            <Badge
              variant="outline"
              className={cn(
                'text-[11px] font-medium px-2 py-0.5 border-border/60',
                plugin.kind === 'site-pack' && domainTheme.badgeClass,
                plugin.kind === 'workspace-preset' && 'text-emerald-700 dark:text-emerald-400 bg-emerald-500/5',
                plugin.kind === 'theme' && 'text-violet-600 dark:text-violet-400 bg-violet-500/5',
                plugin.kind === 'search-pack' && 'text-sky-700 dark:text-sky-400 bg-sky-500/5',
                plugin.kind === 'bundle' && 'text-amber-700 dark:text-amber-400 bg-amber-500/5'
              )}
            >
              {pluginKindLabel(plugin.kind)}
            </Badge>
            {plugin.featured && (
              <Badge variant="outline" className={cn('text-[10px] border', domainTheme.badgeClass)}>
                官方严选
              </Badge>
            )}
            {plugin.source === 'import' && (
              <Badge variant="outline" className="text-[10px] text-amber-700 dark:text-amber-400 bg-amber-500/5 border-amber-500/20">
                本地导入
              </Badge>
            )}
            {plugin.aiAudit && (
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  setAuditModalOpen(true)
                }}
                className="cursor-pointer inline-flex items-center"
              >
                <Badge
                  variant="outline"
                  // R2A-6：徽章颜色与文案按真实风险等级渲染（共享映射），高风险不再顶着翠绿写「AI 严审 · 42 分」
                  className={cn(
                    'text-[10px] border inline-flex items-center gap-1 font-mono transition-colors',
                    aiAuditTone?.chip,
                  )}
                  title="点击查看 AI 智能四维审查认证详情报告"
                >
                  <ShieldCheck className={cn('w-3 h-3', aiAuditTone?.icon)} />
                  <span>
                    {aiAuditTone?.label} · {plugin.aiAudit.score}分
                  </span>
                </Badge>
              </button>
            )}
          </div>
          <span className="text-[11px] font-mono text-muted-foreground">v{plugin.version}</span>
        </div>

        {/* 插件标题与描述（单行截断保证同排严格等高，完整全称见 title / aria-label） */}
        <div className="space-y-1.5 min-w-0">
          <Link
            href={`/marketplace/${encodeURIComponent(plugin.slug)}`}
            title={plugin.name}
            aria-label={plugin.name}
            className="group/title flex max-w-full min-w-0 items-center gap-1.5 font-semibold text-foreground hover:text-primary active:opacity-70 transition-colors text-[15px]"
          >
            <span className="min-w-0 truncate">{cardTitle(plugin.name)}</span>
            <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-40 sm:opacity-0 -translate-x-1 transition-all group-hover/title:opacity-100 group-hover/title:translate-x-0" />
          </Link>
          <p className="text-[13px] text-muted-foreground line-clamp-2 leading-relaxed min-h-[38px] break-words">
            {/* 描述里的统计数字用 summary 派生值覆盖：卡片上文案与徽章必须同源（SSOT） */}
            {resolvePluginDescription(plugin.description || '', summary) || '暂无描述'}
          </p>
        </div>

        {/* P2-1：作者行——卡片此前不展示作者，认证徽章无处可挂；作者名链向
            作者页（有 ownerKey 才链，无则纯文本）。徽章只在 authorVerified
            严格为 true 时出现，未认证/字段缺失不占位、不留「未认证」文案。
            U-408：作者行不能是 <p>——徽章根节点是 <div>（Badge），HTML 解析器
            遇到 <p> 内的 <div> 会提前闭合 <p>，SSR 与客户端树不一致致整树
            水合失败（48 处作者行全中、首击被吞）。作者行是元数据行（标签 +
            作者链接 + 徽章），不是正文段落，改 <div> 语义无损；flex 类名
            原样保留，布局不变。Badge 本身不动（全站 76 文件 / 236 处用量）。 */}
        {plugin.author && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>作者：</span>
            {plugin.ownerKey ? (
              <Link
                href={`/marketplace/author/${encodeURIComponent(plugin.ownerKey)}`}
                className="font-medium text-foreground hover:text-primary hover:underline"
              >
                {plugin.author}
              </Link>
            ) : (
              <span className="font-medium text-foreground">{plugin.author}</span>
            )}
            {plugin.authorVerified === true && <AuthorVerifiedBadge />}
          </div>
        )}

        {/* 指标摘要（网址包全宽承载 Favicon 堆叠条，保证精致节奏） */}
        <div className="pt-0.5">
          {summary ? (
            <div
              className={cn(
                'rounded-xl border border-border/50 bg-muted/45 px-2.5 py-2 text-[11px] text-muted-foreground',
                plugin.kind === 'site-pack' ? 'flex w-full items-center' : 'inline-flex max-w-full items-center gap-1.5',
              )}
            >
              {renderSummaryMetrics()}
            </div>
          ) : null}
        </div>

        {/* 标签列表：最多展示 3 个，超出折叠为 +N，保障整排卡片严格等高 */}
        {plugin.tags && plugin.tags.length > 0 && (
          <div className="flex flex-wrap gap-1 pt-0.5">
            {plugin.tags.slice(0, 3).map((tag) => (
              <span
                key={tag}
                className="text-[10px] px-1.5 py-0.5 rounded-md bg-muted/60 text-muted-foreground border border-border/40"
              >
                #{tag}
              </span>
            ))}
            {plugin.tags.length > 3 && (
              <span className="text-[10px] text-muted-foreground self-center tabular-nums">
                +{plugin.tags.length - 3}
              </span>
            )}
          </div>
        )}
      </div>

      {/* 底部操作与统计栏（冷启动 <5 隐藏刺眼的 0 星标 / 0 安装，保持清爽质感） */}
      <div className="mt-4 pt-3 border-t border-border/50 flex flex-wrap items-center justify-between gap-x-2.5 gap-y-2 text-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={handleStarToggle}
            disabled={starLoading}
            aria-label={starred ? '取消星标' : '点亮星标'}
            aria-pressed={starred}
            className={cn(
              'inline-flex items-center gap-1 px-2 py-1 min-h-[30px] rounded-lg transition-colors border',
              starred
                ? 'bg-pinned/10 text-pinned-foreground border-pinned/35'
                : 'text-muted-foreground hover:text-foreground border-transparent hover:bg-muted/60'
            )}
            title={starred ? '取消星标' : '点亮星标'}
          >
            {starLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Star className={cn('w-3.5 h-3.5', starred && 'fill-current text-pinned')} />
            )}
            {(starred || starCount >= 5) && (
              <span className="font-mono text-[11px] tabular-nums">{starCount}</span>
            )}
          </button>

          {/* P1-6：星标 ≠ 收藏——已星标时在按钮旁写明找回入口，星标不在 /favorites */}
          {starred && (
            <Link
              href="/marketplace?starred=1"
              data-testid="star-recovery-hint"
              className="text-[11px] text-primary hover:underline whitespace-nowrap"
              title="只看你已星标的插件"
            >
              插件中心可找回
            </Link>
          )}

          {(plugin.installCount || 0) >= 5 && (
            <span className="text-muted-foreground flex items-center gap-1 font-mono text-[11px] tabular-nums">
              <Download className="w-3.5 h-3.5 text-muted-foreground" />
              {plugin.installCount}
            </span>
          )}
          {/* P3-4：卡片展示更新日期（运行时 updatedAt；无效时不渲染） */}
          {updatedAtLabel && (
            <span
              data-testid="plugin-updated-at"
              title={`更新于 ${updatedAtLabel}`}
              className="text-muted-foreground font-mono text-[11px] whitespace-nowrap tabular-nums"
            >
              更新于 {updatedAtLabel}
            </span>
          )}
          {(plugin.reviewCount ?? 0) > 0 && (
            <span className="text-muted-foreground flex items-center gap-1 font-mono text-[11px] tabular-nums" title={`${plugin.reviewCount} 条评价`}>
              <Star className="w-3.5 h-3.5 fill-pinned text-pinned" />
              {(plugin.ratingAvg ?? 0).toFixed(1)}
            </span>
          )}
        </div>

        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleShare}
            disabled={sharing}
            aria-label="复制安装分享链接"
            title="复制带安装引导的分享链接"
            className="inline-flex items-center justify-center w-7 h-7 shrink-0 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors disabled:opacity-60"
          >
            {sharing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Share2 className="w-3.5 h-3.5" />}
          </button>
          {onQuickPreview ? (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                onQuickPreview(plugin)
              }}
              data-testid="plugin-quick-preview-btn"
              className="h-8 px-2.5 inline-flex items-center gap-1 text-xs whitespace-nowrap rounded-lg border border-border/70 bg-background text-muted-foreground hover:text-foreground hover:bg-muted/60 font-medium transition-colors cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5 opacity-75" />
              <span>预览</span>
            </button>
          ) : (
            <Link
              href={`/marketplace/${encodeURIComponent(plugin.slug)}`}
              className="h-8 px-2.5 inline-flex items-center text-xs whitespace-nowrap text-muted-foreground hover:text-foreground font-medium rounded-lg hover:bg-muted/60 transition-colors"
            >
              详情
            </Link>
          )}
          <button
            type="button"
            onClick={handleAction}
            disabled={installing}
            title={needsUpdate ? `更新到 v${plugin.version}` : installed ? '已安装（点击管理或卸载）' : '安装插件'}
            aria-label={needsUpdate ? `更新到 v${plugin.version}` : installed ? `已安装「${plugin.name}」，点击管理或卸载` : `安装「${plugin.name}」`}
            className={cn(
              'inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium rounded-lg whitespace-nowrap transition-all duration-200 cursor-pointer',
              needsUpdate
                ? 'bg-pinned/15 text-pinned-foreground border border-pinned/40 hover:bg-pinned/25'
                : installed
                  ? 'group/btn bg-success/10 text-success-foreground border border-success/30 hover:bg-destructive/15 hover:text-destructive-text hover:border-destructive/30'
                  : cn(
                      'border border-border/80 bg-muted/70 text-foreground active:scale-95',
                      domainTheme.installHoverClass,
                    )
            )}
          >
            {needsUpdate ? (
              <>
                <ArrowUpCircle className="w-3 h-3" />
                <span>{installing ? '更新中…' : `更新到 v${plugin.version}`}</span>
              </>
            ) : installed ? (
              <>
                <Check className="w-3 h-3 group-hover/btn:hidden" />
                <RotateCcw className="w-3 h-3 hidden group-hover/btn:inline-block" />
                <span className="group-hover/btn:hidden">已安装</span>
                <span className="hidden group-hover/btn:inline">管理 / 卸载</span>
              </>
            ) : (
              <>
                <Download className="w-3 h-3" />
                <span>{installing ? '安装中…' : '安装'}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* AI 严审安全认证模态框 */}
      {auditModalOpen && (
        <PluginAuditModal
          open={auditModalOpen}
          onOpenChange={setAuditModalOpen}
          plugin={plugin}
        />
      )}
    </div>
  )
}
