'use client'

/**
 * SpotlightModal (Omnibar Pro) —— 全局超级搜索与命令控制台
 * 
 * 核心特性：
 * 1. 全局 Cmd+K / Ctrl+K 瞬时唤起（支持全站任意路由）；
 * 2. 多重交互模式：
 *    - 普通输入：四路召回 + RRF (Reciprocal Rank Fusion) 混合检索 + 插件市场跨模态并行召回；
 *    - `>` 前缀：系统快捷指令控制台（一键换肤、工作台直达、AI 抽屉唤起、数据快照导出等）；
 *    - `?` 或 `ai ` 前缀：直达 AI 问答与书签整理（具体模型以中枢回报为准）；
 * 3. 死链时间机器（Wayback Machine）快照一键自愈。
 */

import { useState, useEffect, useRef, useCallback, useMemo, Fragment } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import dynamic from 'next/dynamic'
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
import type { NavigationSubItem } from '@/types/navigation'
import { formatDuration } from '@/lib/video-format'
import { preferredScrollBehavior } from '@/lib/motion'
import { Input } from '@/registry/new-york/ui/input'
import { Button } from '@/registry/new-york/ui/button'
import { Badge } from '@/components/ui/badge'
import { useOverlayBehavior } from '@/components/ui/overlay'
import { SiteFavicon } from '@/components/site-favicon'
import {
  useExternalLinkTarget,
  useSpotlightShortcutMode,
  useUserPreference,
  spotlightModalHotkeyMatches,
  topSearchHotkeyMatches,
} from '@/lib/user-preferences'
import { externalSearchEngineName, externalSearchUrl } from '@/lib/user-settings'
import { toast } from 'sonner'
import {
  searchSites,
  searchPlugins,
  reportClick,
  reportImpressions,
  fetchSearchHistoryPage,
  deleteSearchHistoryItem,
  clearCloudSearchHistory,
  healSiteWayback,
  type HubSearchHit,
  type HubSearchResult,
  type HubPluginSearchResponse,
} from '@/lib/navhub-api'
import {
  clearSearchHistorySnapshot,
  removeRecentSearchItem,
  toRecentSearchItems,
  type RecentSearchItem,
} from '@/lib/recent-search'
import { getIdentity } from '@/lib/identity'
import { openCopilot } from '@/lib/ai-entry'
import { submitPrefillHref } from '@/lib/submit-prefill'
import { WantedActions } from '@/components/search/wanted-actions'
import { searchChannelStatus } from '@/lib/search-degrade'
import { searchHref } from '@/lib/search-page'
import { rankSearchHits } from '@/lib/search-rerank'
import { detectDiscoveryIntent, resolveSimilarModeInput } from '@/lib/search-discovery-intent'
import { isProxyRequiredSite, useNetworkMode } from '@/lib/network-mode'
import { getModifierKey } from '@/lib/platform'
import { isSafeHttpUrl, safeHref, safeWindowOpen } from '@/lib/safe-url'
import { recordOfflineVisit, readOfflineVisits, type RecentVisit } from '@/lib/offline-recent'
import { copyFailureToast, copyText } from '@/lib/clipboard'
import { AlgorithmHudBadge } from '../algorithm-hud-badge'
import { useFavorites } from '@/hooks/useFavorites'
import {
  matchQuicklinkCommand,
  quicklinkFromFavorite,
  type QuicklinkEntry,
} from '@/lib/quicklinks'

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

const CHANNEL_BADGES: Record<string, { label: string; className: string }> = {
  exact: { label: '精确', className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30' },
  fts: { label: '全文', className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' },
  pinyin: { label: '拼音', className: 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30' },
  semantic: { label: '语义', className: 'bg-purple-500/10 text-purple-700 dark:text-purple-300 border-purple-500/30' },
  personal: { label: '个性化', className: 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/30' },
  ctr: { label: '点击偏好', className: 'bg-sky-info/10 text-sky-info-foreground border-sky-info/30' },
}

interface CommandAction {
  id: string
  title: string
  description: string
  icon: typeof Zap
  category: string
  handler: () => void
}

/**
 * 超级搜索弹窗（超级控制台）：全局搜索与系统指令入口；Ctrl/⌘+K 聚焦顶栏搜索框，Ctrl/⌘+Shift+K 或 / 呼出。
 * @param initialOpen 初始是否打开
 * @param siteLinkTarget 站点链接打开方式
 * @returns 超级搜索弹窗
 */
export function SpotlightModal({
  initialOpen = false,
  siteLinkTarget,
}: {
  initialOpen?: boolean
  siteLinkTarget?: string | null
} = {}) {
  const router = useRouter()
  const [open, setOpen] = useState(initialOpen)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [hits, setHits] = useState<HubSearchHit[]>([])
  const [didYouMean, setDidYouMean] = useState<string | null>(null)
  /** 自动查询纠正（有值时替掉 didYouMean 块，两者二选一） */
  const [correction, setCorrection] = useState<HubSearchResult['correction'] | null>(null)
  /** 「不是这个？搜原来的」回退：记下要以 nocorrect 重查的原查询词 */
  const [nocorrectQuery, setNocorrectQuery] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<string[]>([])
  const [pluginHits, setPluginHits] = useState<HubPluginSearchResponse | null>(null)
  const [videoHits, setVideoHits] = useState<NavigationSubItem[]>([])
  const [totalVideoCount, setTotalVideoCount] = useState<number>(0)
  const [recentQueries, setRecentQueries] = useState<RecentSearchItem[]>([])
  const [recentVisits, setRecentVisits] = useState<RecentVisit[]>([])
  /** 清空最近搜索的两步确认是否已 armed（同 /me/history「清空全部」→「确认清空全部」） */
  const [confirmClearRecent, setConfirmClearRecent] = useState(false)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [healingId, setHealingId] = useState<string | null>(null)
  const [healthAuditOpen, setHealthAuditOpen] = useState(false)
  const [starMapOpen, setStarMapOpen] = useState(false)
  const [airdropOpen, setAirdropOpen] = useState(false)
  const [archiveSite, setArchiveSite] = useState<{ id: string; title: string; url: string; description?: string | null } | null>(null)
  const [archiveReaderOpen, setArchiveReaderOpen] = useState(false)
  const [modKey, setModKey] = useState<string>('⌘')
  const shortcutMode = useSpotlightShortcutMode()
  const searchEngine = useUserPreference('defaultSearchEngine')
  /** 站点召回通道是否失败（区别于「真的没有结果」） */
  const [sitesUnavailable, setSitesUnavailable] = useState(false)
  /** 站点语义未就绪：当前召回是关键词 / 拼音 / 全文混合 */
  const [semanticUnavailable, setSemanticUnavailable] = useState(false)
  /** 插件召回通道请求失败（与「插件市场没有匹配」区分） */
  const [pluginUnavailable, setPluginUnavailable] = useState(false)
  /** 插件语义未就绪：结果是关键词回退给出的 */
  const [pluginSemanticFallback, setPluginSemanticFallback] = useState(false)
  /** 重试令牌：只给「再问一次同一个词」用，不改查询文本 */
  const [searchNonce, setSearchNonce] = useState(0)
  useEffect(() => {
    setModKey(getModifierKey())
  }, [])

  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const identity = useMemo(() => getIdentity(), [])
  const favorites = useFavorites()

  /**
   * 浮层行为走公共原语：Esc、点遮罩、锁背景滚动、焦点圈养与还原、role=dialog。
   * 以前这里只有一条 window 上的 Esc 监听：背景照样滚、Tab 能一路走出面板落到正文，
   * 读屏软件也根本不认为这是一个对话框。
   */
  const { containerProps, scrimProps } = useOverlayBehavior({
    open,
    onClose: () => setOpen(false),
    ariaLabel: '全局超级搜索与系统指令控制台',
    initialFocusRef: inputRef,
  })

  /**
   * 打开站点的方式同样听用户中心的「新标签页打开站点」偏好，
   * 站点默认值由根布局把后台「链接打开方式」透传进来。
   * 超级控制台是全站入口最全的地方，以前这里写死 `_blank`：
   * 用户在全局设置里关掉新标签页，只影响首页卡片，从这里打开照样弹新窗口；
   * 管理员把站点默认改成 `_self` 也管不到这里。
   */
  const linkTarget = useExternalLinkTarget(siteLinkTarget)
  const openSite = useCallback(
    (
      site: { id: string; title?: string | null; url: string; iconKey?: string | null },
      hit?: HubSearchHit,
      position?: number,
    ) => {
      const url = safeHref(site.url, '')
      // 先过安全闸再上报：给一个根本打不开的脏 URL 记一次点击，会污染热度信号
      if (!url || !isSafeHttpUrl(url)) return
      const channel = hit
        ? Object.entries(hit.contributions ?? {}).sort((a, b) => b[1].value - a[1].value)[0]?.[0]
        : undefined
      // position 与曝光同口径（展示名次）：CTR 先验的位置偏差校正靠它
      reportClick(site.id, identity, { query, channel, position })
      // 与首页卡片、内联搜索共用同一份离线「最近访问」：从 ⌘K 打开的站点
      // 断网后也要能在本地列表里找到，否则超级控制台这条路径就漏了快照。
      recordOfflineVisit({
        id: site.id,
        title: site.title ?? site.url,
        href: url,
        icon: site.iconKey ?? null,
      })
      if (linkTarget === '_self') window.location.href = url
      else window.open(url, '_blank', 'noopener,noreferrer')
    },
    [identity, linkTarget, query],
  )

  /** 站外出口：只有用户在「默认搜索引擎」里显式选了外部引擎才出现 */
  const externalSearchHref = externalSearchUrl(searchEngine, query)
  const externalSearchName = externalSearchEngineName(searchEngine)

  // 1. 全局快捷键监听（呼出键听用户中心的「搜索快捷键」偏好）与自定义事件唤起
  useEffect(() => {
    // 弹窗内全局快捷键：Ctrl/⌘+K 关弹窗并聚焦顶栏搜索框
    const handleKeyDown = (e: KeyboardEvent) => {
      // Esc 不在这里处理：useOverlayBehavior 在 document 捕获阶段拦下它，
      // 既能叠在别的浮层上（只关最上层），又不会漏给全局快捷键。
      // 2026-11-20 搜索快捷键分流（William 点名）：Ctrl/⌘+K 不再开弹窗，
      // 改为关闭弹窗并聚焦顶栏搜索框（data-search-input）。网守在弹窗挂载后
      // 已卸载监听，所以这里也要接，否则弹窗一旦打开过、Ctrl+K 就再无响应。
      // 聚焦用 rAF 推迟到弹窗关闭的焦点还原之后，否则会被还原抢回去。
      if (topSearchHotkeyMatches(e, shortcutMode)) {
        e.preventDefault()
        setOpen(false)
        requestAnimationFrame(() => {
          const input = document.querySelector<HTMLInputElement>('[data-search-input]')
          input?.focus()
          input?.select()
        })
        return
      }
      if (spotlightModalHotkeyMatches(e, shortcutMode)) {
        // 如果焦点在其他复杂编辑器中，仍允许唤起超级控制台
        e.preventDefault()
        setOpen((prev) => !prev)
      }
    }

    // 收到 open-spotlight 事件：打开弹窗并填入指定查询
    const handleCustomOpen = (e: Event) => {
      const detail = (e as CustomEvent)?.detail
      setOpen(true)
      if (detail?.query) {
        setQuery(detail.query)
      }
    }

    // 打开站点健康审计弹窗
    const handleHealthAuditOpen = () => {
      setHealthAuditOpen(true)
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('open-spotlight', handleCustomOpen)
    window.addEventListener('open-site-health-audit', handleHealthAuditOpen)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('open-spotlight', handleCustomOpen)
      window.removeEventListener('open-site-health-audit', handleHealthAuditOpen)
    }
  }, [shortcutMode])

  /* P3-13：最近搜索单条删除 + 一键清空（U-37②，与 SearchPalette 同款接线）。
     删除按服务端 id，不按查询词过滤；失败时列表不动 + toast。
     清空是显式两步确认，成功后删本机快照键，否则下次降级加载会把
     已清空的历史「复活」（R4）。 */
  const handleDeleteRecent = useCallback(
    async (item: RecentSearchItem) => {
      const ok = await deleteSearchHistoryItem(identity, item.id)
      if (!ok) {
        toast.error('删除失败', { description: '云端暂不可用，请稍后重试' })
        return
      }
      setRecentQueries((prev) => removeRecentSearchItem(prev, item.id))
    },
    [identity],
  )

  const handleClearRecent = useCallback(async () => {
    if (recentQueries.length === 0) return
    if (!confirmClearRecent) {
      setConfirmClearRecent(true)
      return
    }
    setConfirmClearRecent(false)
    const ok = await clearCloudSearchHistory(identity)
    if (!ok) {
      toast.error('清空失败', { description: '云端暂不可用，请稍后重试' })
      return
    }
    setRecentQueries([])
    clearSearchHistorySnapshot()
    toast.success('搜索历史已清空')
  }, [identity, recentQueries.length, confirmClearRecent])

  // 2. 加载历史记录与最近常去站点（初始焦点由 useOverlayBehavior 的 initialFocusRef 交接）
  useEffect(() => {
    if (open) {
      setConfirmClearRecent(false)
      readOfflineVisits(6)
        .then((visits) => {
          if (Array.isArray(visits)) setRecentVisits(visits)
        })
        .catch(() => {
          // 容错降级：本地最近访问读取失败保持空数组
        })

      fetchSearchHistoryPage(identity, { limit: 8 })
        .then((page) => {
          if (Array.isArray(page.items)) setRecentQueries(toRecentSearchItems(page.items))
        })
        .catch(() => {
          // 最近搜索只是锦上添花：拉取失败当作没有历史，不打断搜索主流程
        })
    } else {
      setQuery('')
      setHits([])
      setPluginHits(null)
      setVideoHits([])
      setTotalVideoCount(0)
      setSelectedIndex(0)
    }
  }, [open, identity])

  // 3. 判断当前模式
  const isCommandMode = query.startsWith('>')
  const isAiMode = query.startsWith('?') || query.toLowerCase().startsWith('ai ')
  const cleanCmd = isCommandMode ? query.slice(1).trim().toLowerCase() : ''
  const cleanAiPrompt = isAiMode ? query.replace(/^[?]|ai\s+/i, '').trim() : ''

  const GEEK_TOOL_PREFIXES = ['b64', 'base64', 'jwt', 'time', 'timestamp', 'uuid', 'hash', 'sha256', 'json', 'url']
  const cleanCmdHead = cleanCmd.split(' ')[0]
  const isGeekToolActive = isCommandMode && GEEK_TOOL_PREFIXES.includes(cleanCmdHead)

  /**
   * 参数化快捷链接：收藏上挂了模板的条目即 quicklink（模板非法的不进）。
   * 只在默认检索模式接线：指令（`>`）/ AI（`?`）模式的查询不会命中
   * 前缀正则，算出来也是 null，这里再卡一次模式，双重保险。
   * 命中时 quicklink 行占导航位 0（仅代入成功时进列表），站点 / 视频 /
   * 插件行整体后移一位（见 quicklinkOffset 与 handleSelectCurrent）。
   */
  const quicklinkEntries = useMemo(
    () =>
      favorites.items
        .map((fav) => quicklinkFromFavorite(fav))
        .filter((e): e is QuicklinkEntry => e !== null),
    [favorites.items],
  )
  const quicklinkMatch = useMemo(
    () => matchQuicklinkCommand(query, quicklinkEntries),
    [query, quicklinkEntries],
  )
  const quicklinkActive = !isCommandMode && !isAiMode && quicklinkMatch.kind === 'hit'
  const quicklinkOffset = quicklinkActive && quicklinkMatch.kind === 'hit' && quicklinkMatch.url ? 1 : 0

  // 4. 指令模式内置动作列表
  const systemCommands: CommandAction[] = useMemo(() => [
    {
      id: 'cmd-audit',
      title: '全站健康自治巡检与无感自愈 (Autonomous Health)',
      description: '扫描死链与 301 重定向，调取 Wayback 快照并推荐同生态平替',
      icon: HeartPulse,
      category: '智能自愈',
      handler: () => {
        setOpen(false)
        setHealthAuditOpen(true)
      },
    },
    {
      id: 'cmd-tool-b64',
      title: '> b64 (Base64 极速编解码)',
      description: '本地纯前端 UTF-8 安全 Base64 编码与解码',
      icon: Code2,
      category: '极客微工具',
      handler: () => {
        setQuery('> b64 ')
      },
    },
    {
      id: 'cmd-tool-jwt',
      title: '> jwt (JWT 验签与声明解析)',
      description: '秒级解析 Header/Payload JSON 并计算过期时间',
      icon: KeyRound,
      category: '极客微工具',
      handler: () => {
        setQuery('> jwt ')
      },
    },
    {
      id: 'cmd-tool-time',
      title: '> time (Unix 时间戳与日期换算)',
      description: '毫秒级/秒级时间戳、本地时间与相对时间双向转换',
      icon: Clock,
      category: '极客微工具',
      handler: () => {
        setQuery('> time now')
      },
    },
    {
      id: 'cmd-tool-uuid',
      title: '> uuid (UUID v4 随机生成器)',
      description: '批量生成标准安全 RFC4122 v4 UUID',
      icon: Fingerprint,
      category: '极客微工具',
      handler: () => {
        setQuery('> uuid 1')
      },
    },
    {
      id: 'cmd-tool-hash',
      title: '> hash (WebCrypto 哈希计算)',
      description: '本地计算 SHA-256、SHA-1 与 SHA-512 摘要',
      icon: Hash,
      category: '极客微工具',
      handler: () => {
        setQuery('> hash ')
      },
    },
    {
      id: 'cmd-tool-json',
      title: '> json (JSON 格式化与校验)',
      description: '实时语法校验、结构美化与单行压缩',
      icon: FileJson,
      category: '极客微工具',
      handler: () => {
        setQuery('> json ')
      },
    },
    {
      id: 'cmd-tool-url',
      title: '> url (URL Component 编解码)',
      description: 'encodeURIComponent 与 decodeURIComponent 双向转换',
      icon: Link2,
      category: '极客微工具',
      handler: () => {
        setQuery('> url ')
      },
    },
    {
      id: 'cmd-canvas',
      title: '工作台画布 (Modular Canvas)',
      description: '跳转至拖拽式模块化生产力看板',
      icon: LayoutGrid,
      category: '页面直达',
      handler: () => {
        setOpen(false)
        router.push('/custom')
      },
    },
    {
      id: 'cmd-copilot',
      title: 'AI Web Copilot 智能助手',
      description: `呼出右下角全局 AI 生产力浮窗抽屉 (${modKey}+J)`,
      icon: Bot,
      category: 'AI 交互',
      handler: () => {
        setOpen(false)
        openCopilot({ source: 'spotlight' })
      },
    },
    {
      id: 'cmd-ask',
      title: '问问我的收藏',
      description: '在自己的收藏里带引用问答，找不到就老实说不知道',
      icon: MessageCircleQuestion,
      category: 'AI 交互',
      handler: () => {
        setOpen(false)
        router.push('/ask')
      },
    },
    {
      id: 'cmd-similar',
      title: '相似网站发现雷达 (SimilarSites)',
      description: '输入任意网址/域名秒查 5 维相似平替与 VS 横评',
      icon: Radar,
      category: '页面直达',
      handler: () => {
        setOpen(false)
        router.push('/similar')
      },
    },
    {
      id: 'cmd-marketplace',
      title: '插件生态市场 (Marketplace)',
      description: '发现并安装主题、网址包、搜索引擎与微组件',
      icon: Store,
      category: '页面直达',
      handler: () => {
        setOpen(false)
        router.push('/marketplace')
      },
    },
    {
      id: 'cmd-admin',
      title: '系统管理中心 (Admin Console)',
      description: '站点审校、模型配置、Token 遥测大盘与安全凭据',
      icon: ShieldCheck,
      category: '管理面',
      handler: () => {
        setOpen(false)
        router.push('/admin')
      },
    },
    {
      id: 'cmd-theme-dark',
      title: '切换为深色模式 (Dark Theme)',
      description: '一键将界面色彩方案设为深色暗夜',
      icon: Palette,
      category: '界面外观',
      handler: () => {
        document.documentElement.classList.add('dark')
        toast.success('已切换为深色暗夜模式')
        setOpen(false)
      },
    },
    {
      id: 'cmd-theme-light',
      title: '切换为浅色模式 (Light Theme)',
      description: '一键将界面色彩方案设为清新明亮',
      icon: Palette,
      category: '界面外观',
      handler: () => {
        document.documentElement.classList.remove('dark')
        toast.success('已切换为浅色明亮模式')
        setOpen(false)
      },
    },
    {
      id: 'cmd-backup',
      title: '快速备份与数据导出 (Export Backup)',
      description: '导出全量导航站点与自定义布局为 JSON 快照',
      icon: Download,
      category: '数据安全',
      handler: () => {
        setOpen(false)
        window.open('/api/navigation/export', '_blank', 'noopener,noreferrer')
        toast.success('已触发系统快照导出备份')
      },
    },
    {
      id: 'cmd-graph',
      title: '全景 2D 知识星图与拓扑演进中枢 (Star Map)',
      description: '可视化全站星系拓扑、技术演进最短寻路与关联边探测',
      icon: Compass,
      category: '知识网络',
      handler: () => {
        setOpen(false)
        setStarMapOpen(true)
      },
    },
    {
      id: 'cmd-dedup',
      title: '全站跨分类雷同站点查重审计 (Duplicate Sites)',
      description: '智能扫描高重合度站点并提供标签融合与冗余清洗建议',
      icon: Layers,
      category: '质量巡检',
      handler: () => {
        setOpen(false)
        setStarMapOpen(true)
      },
    },
    {
      id: 'cmd-airdrop',
      title: 'NavDrop 跨标签页快传 (Local First)',
      description: '在同一浏览器的标签页之间直连书签、主题与工作台排版；跨设备请改用导出备份',
      icon: Radio,
      category: '本地协同',
      handler: () => {
        setOpen(false)
        setAirdropOpen(true)
      },
    },
    {
      id: 'cmd-category',
      title: '全站分类总览与即时检索 (Category Index)',
      description: '全量层级分类目录树、存活站点数统计与 0-RTT 即时类目定位',
      icon: LayoutGrid,
      category: '页面直达',
      handler: () => {
        setOpen(false)
        router.push('/category')
      },
    },
    {
      id: 'cmd-submit',
      title: '投稿新站点与收录申请 (Submit New Site)',
      description: '提交优质开发工具、开源项目或官方技术文档至中枢审核',
      icon: PlusCircle,
      category: '生态贡献',
      handler: () => {
        setOpen(false)
        router.push('/submit')
      },
    },
    {
      id: 'cmd-videos',
      title: '精选技术视频库 (Video Hub)',
      description: '全屏技术视频聚合看板与分类索引（精选高保鲜课程）',
      icon: Video,
      category: '页面直达',
      handler: () => {
        setOpen(false)
        router.push('/videos')
      },
    },
    {
      id: 'cmd-hot',
      title: '今日热榜与全站风向标 (Trending & Hot Sites)',
      description: '查看全站访问热度榜与最新收录站点排行榜',
      icon: Flame,
      category: '页面直达',
      handler: () => {
        setOpen(false)
        router.push('/hot')
      },
    },
    {
      id: 'cmd-collections',
      title: '精选合集与路线图 (Curated Collections & Roadmaps)',
      description: '浏览按技术领域与成长阶段策划的深度主题合集',
      icon: Layers,
      category: '页面直达',
      handler: () => {
        setOpen(false)
        router.push('/collections')
      },
    },
    {
      id: 'cmd-tags',
      title: '技术标签全景知识库 (Tags Index)',
      description: '探索全站技术栈标签分布、分类交叉与标签云',
      icon: Tag,
      category: '知识网络',
      handler: () => {
        setOpen(false)
        router.push('/tags')
      },
    },
    {
      id: 'cmd-sites',
      title: '站点收录总库与目录 (Sites Catalog)',
      description: '全量分页浏览全站已收录的优质站点与工具索引',
      icon: Compass,
      category: '页面直达',
      handler: () => {
        setOpen(false)
        router.push('/sites')
      },
    },
    {
      id: 'cmd-favorites',
      title: '我的收藏夹与本地金库 (My Favorites & Vault)',
      description: '管理私人专属收藏、分类文件夹与本地离线金库',
      icon: Star,
      category: '个人中心',
      handler: () => {
        setOpen(false)
        router.push('/favorites')
      },
    },
    {
      id: 'cmd-admin-videos',
      title: '视频采集管理 (Video Harvester & Operations)',
      description: '多平台视频自动采集策略、保鲜度评分与生命周期轮换治理',
      icon: Video,
      category: '管理面',
      handler: () => {
        setOpen(false)
        router.push('/admin/videos')
      },
    },
    {
      id: 'cmd-import',
      title: '书签导入与解析 (Import Bookmarks)',
      description: '从 Chrome、Edge 或 HTML 书签文件批量导入并智能分类',
      icon: Download,
      category: '数据管理',
      handler: () => {
        setOpen(false)
        router.push('/import')
      },
    },
    {
      id: 'cmd-user-center',
      title: '个人中心与偏好设置 (Account & Preferences)',
      description: '查看收藏、快捷键偏好、搜索引擎绑定与会话安全设置',
      icon: Settings,
      category: '系统设置',
      handler: () => {
        setOpen(false)
        router.push('/me')
      },
    },
    {
      id: 'cmd-fluid',
      title: '动态流光毛玻璃背景切换 (Toggle Fluid Glass)',
      description: '开启或关闭极致平滑的流体渐变磨砂画布壁纸背景',
      icon: Sparkles,
      category: '界面外观',
      handler: () => {
        window.dispatchEvent(new CustomEvent('toggle-fluid-glass'))
        let isNow = false
        try {
          isNow = localStorage.getItem('navhub_fluid_glass_enabled') === 'true'
        } catch {
          // 存储访问受限
        }
        toast.success(isNow ? '已开启动态流光毛玻璃背景' : '已关闭流光背景')
        setOpen(false)
      },
    },
    {
      id: 'cmd-scroll-top',
      title: '回到页面顶部 (Back to Top)',
      description: '平滑滚动回页面顶部（替代已移除的底部悬浮快捷导航回顶键）',
      icon: ArrowUp,
      category: '页面导航',
      handler: () => {
        setOpen(false)
        window.scrollTo({ top: 0, behavior: preferredScrollBehavior() })
      },
    },
  ], [router, modKey])

  // 过滤当前指令
  const filteredCommands = useMemo(() => {
    if (!cleanCmd) return systemCommands
    return systemCommands.filter(
      (c) =>
        c.title.toLowerCase().includes(cleanCmd) ||
        c.description.toLowerCase().includes(cleanCmd) ||
        c.id.includes(cleanCmd)
    )
  }, [cleanCmd, systemCommands])

  // 5. 检索执行（防抖 180ms + 中断信号）
  useEffect(() => {
    if (isCommandMode || isAiMode) {
      setHits([])
      setPluginHits(null)
      setVideoHits([])
      setTotalVideoCount(0)
      setLoading(false)
      return
    }

    const trimmed = query.trim()
    if (!trimmed) {
      setHits([])
      setPluginHits(null)
      setVideoHits([])
      setTotalVideoCount(0)
      setDidYouMean(null)
      setCorrection(null)
      setSuggestions([])
      setSitesUnavailable(false)
      setSemanticUnavailable(false)
      setPluginUnavailable(false)
      setPluginSemanticFallback(false)
      setLoading(false)
      return
    }

    if (abortRef.current) abortRef.current.abort()
    const ac = new AbortController()
    abortRef.current = ac

    setLoading(true)
    const timer = setTimeout(() => {
      let siteSearchFailed = false
      let pluginSearchFailed = false
      Promise.all([
        searchSites({ q: trimmed, limit: 8, identity, nocorrect: nocorrectQuery !== null && nocorrectQuery === trimmed }, ac.signal).catch(() => {
          // 站点召回失败必须留痕：以前直接当成「这一路没有结果」，
          // 于是检索服务挂掉时用户看到的是「未找到相关站点」——谎报。
          siteSearchFailed = true
          return null
        }),
        // onDegraded 标记请求真的没到中枢：响应体里的 degraded 还可能是服务端关键词回退
        searchPlugins({ q: trimmed, limit: 3 }, () => {
          pluginSearchFailed = true
        }, ac.signal).catch(() => {
          pluginSearchFailed = true
          return null
        }),
        fetch(`/api/videos?q=${encodeURIComponent(trimmed)}&limit=3&compact=1`, { signal: ac.signal })
          .then((res) => (res.ok ? res.json() : null))
          .catch(() => {
            /* 视频检索异常降级为 null，不阻塞站点与插件主检索流程 */
            return null
          }),
      ]).then(([sitesRes, pluginsRes, videosRes]) => {
        if (!ac.signal.aborted) {
          setHits(sitesRes?.hits ?? [])
          setDidYouMean(sitesRes?.didYouMean ?? null)
          setCorrection(sitesRes?.correction ?? null)
          setSuggestions(sitesRes?.suggestions ?? [])
          setPluginHits(pluginsRes)
          const vList = (videosRes?.videos || []) as NavigationSubItem[]
          setVideoHits(vList)
          setTotalVideoCount(typeof videosRes?.total === 'number' ? videosRes.total : vList.length)
          // navhub-api 失败时返回 degraded 兜底值而不抛错，只监听 catch 会谎报「没有结果」
          const status = searchChannelStatus({
            sites: sitesRes,
            sitesFailed: siteSearchFailed,
            plugins: pluginsRes,
            pluginsFailed: pluginSearchFailed,
          })
          setSitesUnavailable(status.sitesUnavailable)
          setSemanticUnavailable(status.semanticUnavailable)
          setPluginUnavailable(status.pluginUnavailable)
          setPluginSemanticFallback(status.pluginSemanticFallback)
          setLoading(false)
          setSelectedIndex(0)
        }
      })
    }, 180)

    return () => {
      clearTimeout(timer)
      ac.abort()
    }
  }, [query, isCommandMode, isAiMode, identity, searchNonce, nocorrectQuery])

  // 快捷采纳拼写纠错或推荐词
  const handleApplySuggestion = useCallback((newQuery: string) => {
    setQuery(newQuery)
    setDidYouMean(null)
    setCorrection(null)
    setSuggestions([])
    inputRef.current?.focus()
  }, [])

  // 6. 复制链接
  const handleCopy = useCallback(async (url: string, id: string, e: React.MouseEvent) => {
    e.stopPropagation()
    const result = await copyText(url)
    if (!result.ok) {
      // 复制失败不许报喜：把原因如实说给用户，不标记「已复制」
      const note = copyFailureToast(result)
      toast.error(note.title, { description: note.description })
      return
    }
    setCopiedId(id)
    toast.success('链接已复制到剪贴板')
    setTimeout(() => setCopiedId(null), 1800)
  }, [])

  // 7. 时间机器快照自愈
  const handleWaybackHeal = useCallback(async (siteId: string, currentUrl: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setHealingId(siteId)
    try {
      const res = await healSiteWayback(siteId, { replaceUrl: true, markActive: true })
      if (res.ok && res.healed && res.recoveryUrl) {
        toast.success('时间机器自愈成功！已替换为 Wayback 历史镜像快照')
        // 本地更新 hits 中的对应站点
        setHits((prev) =>
          prev.map((h) =>
            h.siteId === siteId && h.site
              ? { ...h, site: { ...h.site, url: res.recoveryUrl!, status: 'active' } }
              : h
          )
        )
      } else {
        toast.info(res.message || '未在 Wayback 找到历史快照，建议点击即时归档保存')
        if (res.saveUrl) safeWindowOpen(res.saveUrl)
      }
    } catch {
      toast.error('时间机器自愈请求失败，请稍后重试')
    } finally {
      setHealingId(null)
    }
  }, [])

  // 8. 选中条目并执行回车
  /**
   * 快捷链接打开：与收藏打开同口径（离线记录 + 点击上报 + 重温计时），
   * 上报带上搜索参数 `{query: arg}`。url 为 null 时 toast、不开页。
   */
  const openQuicklink = useCallback(() => {
    if (quicklinkMatch.kind !== 'hit' || !quicklinkMatch.url) {
      toast.error('快捷链接打不开', { description: '参数超过 500 字符或模板不安全，已拦截。' })
      return
    }
    const entry = quicklinkMatch.entry
    recordOfflineVisit({
      id: entry.siteId,
      title: entry.title,
      href: entry.href,
      icon: entry.icon ?? null,
    })
    reportClick(entry.siteId, identity, { query: quicklinkMatch.arg })
    favorites.recordOpened(entry.siteId)
    safeWindowOpen(quicklinkMatch.url)
    setOpen(false)
  }, [quicklinkMatch, favorites, identity])

  /**
   * 客户端重排（2026-11-20 搜索假空态与相关性修复，与顶栏下拉同口径）：
   * 失效站点（status=broken）剔除；精确名称匹配置顶；语义联想降权进 related 组；
   * 没有强匹配时 ordered 为空 → 走真空态（"没有找到相关站点"），不拿弱相关填充。
   * 原始 hits 只留给检索 effect（setHits），不参与渲染、键盘导航与回车打开。
   */
  const { isCnDirectOnly, userBlockedIds, setMode: setNetworkMode } = useNetworkMode()
  const rankedHits = useMemo(() => rankSearchHits(hits, query), [hits, query])
  const { displayHits, hiddenProxyHits } = useMemo(() => {
    if (!isCnDirectOnly) {
      return { displayHits: rankedHits.ordered, hiddenProxyHits: [] as HubSearchHit[] }
    }
    const visible: HubSearchHit[] = []
    const hidden: HubSearchHit[] = []
    for (const h of rankedHits.ordered) {
      if (
        h.site &&
        isProxyRequiredSite(
          {
            id: h.site.id,
            title: h.site.title,
            href: h.site.url,
            description: h.site.description ?? undefined,
            tags: h.site.tags,
          },
          userBlockedIds,
        )
      ) {
        hidden.push(h)
      } else {
        visible.push(h)
      }
    }
    return { displayHits: visible, hiddenProxyHits: hidden }
  }, [rankedHits.ordered, isCnDirectOnly, userBlockedIds])
  const relatedStartIndex = rankedHits.exact.length + rankedHits.keyword.length

  // 搜索曝光补数（P1-1 1e，与顶栏下拉同口径）：展示列表落定后报前 10 条
  // 曝光（带名次与通道），给 query→site CTR 提供真实分母；去重与限量在
  // reportImpressions 内。只报数、不改排序。
  useEffect(() => {
    if (!open || !query.trim() || displayHits.length === 0) return
    reportImpressions(
      displayHits.slice(0, 10).map((hit, i) => ({
        siteId: hit.siteId,
        position: i + 1,
        channel: Object.entries(hit.contributions ?? {}).sort((a, b) => b[1].value - a[1].value)[0]?.[0],
      })),
      identity,
      query,
    )
  }, [open, displayHits, query, identity])

  const handleSelectCurrent = useCallback(() => {
    if (isCommandMode) {
      const cmd = filteredCommands[selectedIndex]
      if (cmd) cmd.handler()
      return
    }

    const simResolved = resolveSimilarModeInput(query)
    if (simResolved.similarMode) {
      setOpen(false)
      router.push(`/similar?q=${encodeURIComponent(simResolved.query)}`)
      return
    }

    if (isAiMode) {
      if (!cleanAiPrompt) return
      setOpen(false)
      // 键名必须是契约里的 query：以前用 { prompt }，抽屉只读 { query }，问题会静默消失
      openCopilot({ query: cleanAiPrompt, source: 'spotlight' })
      return
    }

    // 快捷链接：命令命中时占导航位 0，回车优先于站点；代入失败（参数超
    // 500 字符 / 模板已不安全）时 toast、不开页，也不落到站点首条。
    if (quicklinkActive) {
      if (quicklinkMatch.kind !== 'hit' || !quicklinkMatch.url) {
        toast.error('快捷链接打不开', { description: '参数超过 500 字符或模板不安全，已拦截。' })
        return
      }
      if (selectedIndex === 0) {
        openQuicklink()
        return
      }
    }

    // 默认检索：站点优先，视频次之，插件再次之（quicklink 行占位时整体后移一位）
    const index = selectedIndex - quicklinkOffset
    const totalSiteHits = displayHits.length
    const totalVideoHits = videoHits.length
    if (index < totalSiteHits) {
      const hit = displayHits[index]
      if (hit?.site?.url) {
        openSite(hit.site, hit, index + 1)
        setOpen(false)
      }
    } else if (index < totalSiteHits + totalVideoHits) {
      const videoIndex = index - totalSiteHits
      const video = videoHits[videoIndex]
      if (video?.href) {
        setOpen(false)
        safeWindowOpen(video.href)
      }
    } else {
      const pluginIndex = index - totalSiteHits - totalVideoHits
      const plugin = pluginHits?.items[pluginIndex]
      if (plugin?.slug) {
        setOpen(false)
        router.push(`/marketplace/${encodeURIComponent(plugin.slug)}`)
      }
    }
  }, [isCommandMode, isAiMode, query, filteredCommands, selectedIndex, cleanAiPrompt, displayHits, videoHits, pluginHits, router, openSite, quicklinkActive, quicklinkMatch, quicklinkOffset, openQuicklink])

  // 9. 键盘导航 (上下箭头 / 回车)
  const totalItemCount = useMemo(() => {
    if (isCommandMode) return filteredCommands.length
    if (isAiMode) return 1
    return quicklinkOffset + displayHits.length + videoHits.length + (pluginHits?.items.length ?? 0)
  }, [isCommandMode, isAiMode, filteredCommands.length, displayHits.length, videoHits.length, pluginHits?.items.length, quicklinkOffset])

  // 弹窗内键盘导航：上下切换选中项，回车执行选中项
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedIndex((prev) => (totalItemCount > 0 ? (prev + 1) % totalItemCount : 0))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedIndex((prev) => (totalItemCount > 0 ? (prev - 1 + totalItemCount) % totalItemCount : 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      handleSelectCurrent()
    }
  }

  /**
   * 焦点始终留在搜索框，所以当前行只能通过 aria-activedescendant 告诉读屏。
   * 三种模式的行 id 共用一套扁平编号：指令行是 0..n、站点行是 0..n、
   * 插件行是 displayHits.length + idx —— 与 selectedIndex 的定义完全一致。
   */
  const optionIdOf = (index: number) => `spotlight-option-${index}`
  const activeOptionId = totalItemCount > 0 ? optionIdOf(selectedIndex) : undefined
  // 极客微工具面板里没有可选行（selectedIndex 走的是指令列表），此时不能声称控制着某个列表
  const hasListbox = totalItemCount > 0 && !(isCommandMode && isGeekToolActive)
  /** 当前选中行落在哪个列表：快捷链接 / 指令 / 站点 / 视频 / 插件 */
  const listboxId = isCommandMode
    ? 'spotlight-cmd-listbox'
    : selectedIndex < quicklinkOffset
      ? 'spotlight-quicklink-listbox'
      : selectedIndex < quicklinkOffset + displayHits.length
        ? 'spotlight-site-listbox'
        : selectedIndex < quicklinkOffset + displayHits.length + videoHits.length
          ? 'spotlight-video-listbox'
          : 'spotlight-plugin-listbox'

  return (
    <>
      {open && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-[max(env(safe-area-inset-top,0px),0.5rem)] sm:pt-[10vh] px-2 sm:px-4 pb-[max(env(safe-area-inset-bottom,0px),0.5rem)] animate-in fade-in-0 duration-150">
          {/* 遮罩是面板的兄弟节点而不是包裹层：包裹层带 aria-hidden 会让读屏把对话框一起跳过 */}
          <div {...scrimProps} className="absolute inset-0 bg-background/80 backdrop-blur-md" />
      <div
        {...containerProps}
        className="relative z-10 w-full max-w-2xl bg-card/95 border border-border/80 shadow-2xl rounded-2xl overflow-hidden glass-surface flex flex-col max-h-[88dvh] sm:max-h-[75vh] outline-none"
        onKeyDown={handleKeyDown}
      >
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

        {/* 核心内容区 */}
        {/* 底部留白 pb-2：最后一行不被弹窗底边截断（2026-11-20 搜索修复） */}
        <div ref={listRef} className="overflow-y-auto p-2 pb-3 space-y-2 flex-1">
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
                        setSearchNonce((n) => n + 1)
                      }}
                    >
                      搜原来的「{correction.original}」
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCorrection(null)}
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
                    onClick={() => setDidYouMean(null)}
                    aria-label="关闭建议"
                    className="text-muted-foreground hover:text-foreground p-1 rounded-md cursor-pointer ml-2"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : null}

              {/* P0-C：检测到「平替意图」或「粘贴域名/网址」时，首行直出 1 键找国内直连/开源平替入口 */}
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

              {/* 全局「仅国内直连」模式防死胡同自救：搜到被隐藏的海外名站时，秒推国内直连平替 + 一键显示全部 */}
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
                          setOpen(false)
                          router.push(searchHref({ q: query }))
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
                        {idx === relatedStartIndex && rankedHits.related.length > 0 && (
                          <div role="presentation" className="px-3 pt-2 pb-1 text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
                            <Sparkles className="w-3.5 h-3.5 text-violet-500" />
                            <span>相关推荐</span>
                          </div>
                        )}
                      <div
                        onClick={() => {
                          openSite(site, hit, idx + 1)
                          setOpen(false)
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
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-[11px] gap-1 px-2 border-amber-500/30 text-amber-700 dark:text-amber-400 hover:bg-amber-500/10"
                              title="调取 Wayback Machine 历史快照自愈修复此站点"
                              disabled={healingId === site.id}
                              onClick={(e) => handleWaybackHeal(site.id, site.url, e)}
                            >
                              {healingId === site.id ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <History className="w-3 h-3" />
                              )}
                              <span>自愈</span>
                            </Button>
                          )}

                          <button
                            type="button"
                            className="p-1.5 -m-0.5 rounded-md text-muted-foreground hover:text-foreground focus-visible:opacity-100 opacity-70 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity"
                            title="离线纯净阅读快照"
                            aria-label={`离线纯净阅读 ${site.title}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              setArchiveSite(site)
                              setArchiveReaderOpen(true)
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
                          setOpen(false)
                          router.push(`/videos?q=${encodeURIComponent(query)}`)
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
                    const platform = video.videoConfig?.type || 'bilibili'
                    const author = video.videoConfig?.author
                    const duration = video.videoConfig?.durationSec ? formatDuration(video.videoConfig.durationSec) : null

                    return (
                      <div
                        key={video.id || idx}
                        onClick={() => {
                          setOpen(false)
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
                              <Badge variant="outline" className="text-[9px] h-3.5 px-1 shrink-0 font-normal">
                                {platform === 'bilibili' ? 'B站' : 'YouTube'}
                              </Badge>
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
                        setOpen(false)
                        router.push(`/marketplace?q=${encodeURIComponent(query)}`)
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
                          setOpen(false)
                          router.push(`/marketplace/${encodeURIComponent(plugin.slug)}`)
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
                          onClick={() => setSearchNonce((n) => n + 1)}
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
                          onClick={() => setSearchNonce((n) => n + 1)}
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
                                setSearchNonce((n) => n + 1)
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
        </div>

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
      </div>
    </div>
      )}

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

