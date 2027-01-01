'use client'

/**
 * SpotlightModal 控制器：全局超级搜索弹窗的全部状态、副作用与派生值。
 *
 * 2026-12-07 双面板合体收尾时从 spotlight-modal.tsx 壳中抽出：壳只负责
 * 组合呈现子组件（search/spotlight-presentation.tsx），行为与抽出前逐行
 * 一致；检索状态机仍走共享无头引擎 useUnifiedOmnibar。
 */

import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import { useOverlayBehavior } from '@/components/ui/overlay'
import {
  useExternalLinkTarget,
  useSpotlightShortcutMode,
  useUserPreference,
  useUserPreferences,
  spotlightModalHotkeyMatches,
  topSearchHotkeyMatches,
} from '@/lib/user-preferences'
import { externalSearchEngineName, externalSearchUrl } from '@/lib/user-settings'
import { toast } from 'sonner'
import { reportClick, reportImpressions } from '@/lib/navhub-api/search'
import type { HubSearchHit } from '@/lib/navhub-api/types'
import { getIdentity } from '@/lib/identity'
import { openCopilot } from '@/lib/ai-entry'
import { resolveSimilarModeInput } from '@/lib/search-discovery-intent'
import { getModifierKey } from '@/lib/platform'
import { isSafeHttpUrl, safeHref, safeWindowOpen } from '@/lib/safe-url'
import { recordOfflineVisit } from '@/lib/offline-recent'
import { copyFailureToast, copyText } from '@/lib/clipboard'
import { useFavorites } from '@/hooks/useFavorites'
import { useUnifiedOmnibar } from '@/hooks/use-unified-omnibar'
import { filterOmniCommands } from '@/lib/search/omni-command-router'
import { buildSpotlightSystemCommands } from '@/components/search/omnibar-extensions'
import { matchPaletteTools } from '@/lib/palette-actions'
import {
  SCENES_FAILURE_COOLDOWN_MS,
  buildSpotlightQuickJumps,
  parseSpotlightScenesResponse,
  type SpotlightQuickJumpItem,
  type SpotlightSceneSummary,
} from '@/lib/search/spotlight-quick-jumps'
import { HOME_TASK_SELECT_EVENT } from '@/lib/home-task-capsules'
import {
  OPEN_SPOTLIGHT_EVENT,
  OPEN_UNIFIED_SEARCH_EVENT,
  type UnifiedSearchEventDetail,
  type UnifiedSearchMode,
} from '@/lib/search/unified-search-events'

export interface SpotlightModalProps {
  initialOpen?: boolean
  initialMode?: UnifiedSearchMode
  initialQuery?: string
  sceneTrigger?: string | null
  siteLinkTarget?: string | null
}

export function useSpotlightController({
  initialOpen = false,
  initialMode = 'all',
  initialQuery,
  sceneTrigger = null,
  siteLinkTarget,
}: SpotlightModalProps = {}) {
  const router = useRouter()
  const [open, setOpen] = useState(initialOpen)
  const [unifiedMode, setUnifiedMode] = useState<UnifiedSearchMode>(initialMode)
  const [activeSceneTrigger, setActiveSceneTrigger] = useState<string | null>(sceneTrigger)
  const identity = useMemo(() => getIdentity(), [])
  const favorites = useFavorites()
  /* 检索状态机走共享无头引擎（useUnifiedOmnibar）：防抖/取消/召回/
     降级/历史/MRU/quicklink/键盘选择与内联面板同一份实现，本壳只留
     呈现与专属扩展（Wayback 自愈、极客工具、系统指令与按需弹窗）。 */
  const omni = useUnifiedOmnibar({
    identity,
    siteLimit: 8,
    pluginLimit: 3,
    includeVideos: true,
    debounceMs: 180,
    active: open,
    recentVisitsLimit: 6,
    initialSelection: 0,
    favoriteItems: favorites.items,
    onToast: (t) => {
      if (t.variant === 'destructive') toast.error(t.title, { description: t.description })
      else toast.success(t.title)
    },
  })
  const {
    query,
    setQuery,
    loading,
    hits,
    pluginHits,
    videoHits,
    totalVideoCount,
    suggestions,
    sitesUnavailable,
    semanticUnavailable,
    pluginFailed: pluginUnavailable,
    pluginSemanticFallback,
    recent: recentQueries,
    recentVisits,
    confirmClearRecent,
    selectedIndex,
    setSelectedIndex,
    nocorrectQuery,
    setNocorrectQuery,
    rankedHits,
  } = omni
  const didYouMean = omni.didYouMean ?? null
  const correction = omni.correction ?? null
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [healthAuditOpen, setHealthAuditOpen] = useState(false)
  const [starMapOpen, setStarMapOpen] = useState(false)
  const [airdropOpen, setAirdropOpen] = useState(false)
  const [archiveSite, setArchiveSite] = useState<{ id: string; title: string; url: string; description?: string | null } | null>(null)
  const [archiveReaderOpen, setArchiveReaderOpen] = useState(false)
  const [modKey, setModKey] = useState<string>('⌘')
  const shortcutMode = useSpotlightShortcutMode()
  const searchEngine = useUserPreference('defaultSearchEngine')
  const preferences = useUserPreferences()
  const matchedTools = useMemo(() => matchPaletteTools(query), [query])
  const [sceneSummaries, setSceneSummaries] = useState<SpotlightSceneSummary[]>([])
  const scenesLoadedRef = useRef(false)
  const scenesRetryAfterRef = useRef(0)
  useEffect(() => {
    setModKey(getModifierKey())
  }, [])
  useEffect(() => {
    if (!open || scenesLoadedRef.current) return
    if (Date.now() < scenesRetryAfterRef.current) return
    const controller = new AbortController()
    void fetch('/api/hub/scenes', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: unknown) => {
        if (controller.signal.aborted) return
        const parsed = parseSpotlightScenesResponse(data)
        if (parsed.length > 0) {
          scenesLoadedRef.current = true
          scenesRetryAfterRef.current = 0
          setSceneSummaries(parsed)
        } else {
          scenesRetryAfterRef.current = Date.now() + SCENES_FAILURE_COOLDOWN_MS
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          scenesRetryAfterRef.current = Date.now() + SCENES_FAILURE_COOLDOWN_MS
        }
        // 无源或失败时不造假场景包，保持空数组
      })
    return () => controller.abort()
  }, [open])

  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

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

    // 收到 open-unified-search / open-spotlight 事件：打开弹窗并按详情切换模式与预填查询
    const handleCustomOpen = (e: Event) => {
      const detail = (e as CustomEvent<UnifiedSearchEventDetail>).detail
      setOpen(true)
      if (detail?.mode) setUnifiedMode(detail.mode)
      else setUnifiedMode('all')
      if (detail?.sceneTrigger !== undefined) setActiveSceneTrigger(detail.sceneTrigger ?? null)
      if (typeof detail?.query === 'string') {
        setQuery(detail.query)
      }
    }

    // 打开站点健康审计弹窗
    const handleHealthAuditOpen = () => {
      setHealthAuditOpen(true)
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener(OPEN_UNIFIED_SEARCH_EVENT, handleCustomOpen)
    window.addEventListener(OPEN_SPOTLIGHT_EVENT, handleCustomOpen)
    window.addEventListener('open-site-health-audit', handleHealthAuditOpen)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener(OPEN_UNIFIED_SEARCH_EVENT, handleCustomOpen)
      window.removeEventListener(OPEN_SPOTLIGHT_EVENT, handleCustomOpen)
      window.removeEventListener('open-site-health-audit', handleHealthAuditOpen)
    }
  }, [shortcutMode])

  const seededQueryRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!initialQuery?.trim() || seededQueryRef.current === initialQuery) return
    seededQueryRef.current = initialQuery
    setQuery(initialQuery.trim())
  }, [initialQuery, setQuery])

  /* 最近搜索删除/清空与历史加载走引擎（P3-13 口径：删除按服务端 id、
     失败列表不动 + toast；清空两步确认 + 删本机快照防复活）。 */
  const handleDeleteRecent = omni.deleteRecent
  const handleClearRecent = omni.clearRecent

  // 关闭时清查询与选择（结果清理由引擎随空查询完成；初始焦点由
  // useOverlayBehavior 的 initialFocusRef 交接）
  useEffect(() => {
    if (!open) {
      setQuery('')
      setSelectedIndex(0)
    }
  }, [open, setQuery, setSelectedIndex])

  // 模式解析与 quicklink 状态走共享路由层（omni-command-router）：
  // `>` 指令 / `?`·`ai ` AI / 默认检索；quicklink 只在检索模式激活，
  // 命中时占导航位 0，站点/视频/插件行整体后移一位。
  const { isCommandMode, isAiMode, cleanCmd, cleanAiPrompt } = omni.mode
  const isGeekToolActive = omni.mode.geekTool !== null
  const quicklinkMatch = omni.quicklink.match
  const quicklinkActive = omni.quicklink.active
  const quicklinkOffset = omni.quicklink.offset

  // 4. 指令模式内置动作列表
  const systemCommands = useMemo(
    () =>
      buildSpotlightSystemCommands({
        close: () => setOpen(false),
        setQuery,
        navigate: (href) => router.push(href),
        openHealthAudit: () => setHealthAuditOpen(true),
        openStarMap: () => setStarMapOpen(true),
        openAirdrop: () => setAirdropOpen(true),
        openCopilot: () => openCopilot({ source: 'spotlight' }),
        modKey,
        toastSuccess: (title) => toast.success(title),
      }),
    [router, setQuery],
  )

  const filteredCommands = useMemo(
    () => filterOmniCommands(systemCommands, cleanCmd),
    [cleanCmd, systemCommands],
  )

  // 快捷采纳拼写纠错或推荐词
  const handleApplySuggestion = useCallback(
    (newQuery: string) => {
      omni.applySuggestion(newQuery)
      inputRef.current?.focus()
    },
    [omni],
  )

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

  // 7. 时间机器快照自愈走共享扩展组件（WaybackHealAction，双面板同源）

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
  const displayHits = rankedHits.ordered
  const relatedStartIndex = rankedHits.exact.length + rankedHits.keyword.length
  const quickJumpOffset = quicklinkOffset + displayHits.length + videoHits.length + (pluginHits?.items.length ?? 0)
  const quickJumpItems = useMemo(
    () =>
      !isCommandMode && !isAiMode
        ? buildSpotlightQuickJumps({ query, scenes: sceneSummaries, displayHits })
        : [],
    [isCommandMode, isAiMode, query, sceneSummaries, displayHits],
  )
  const openQuickJump = useCallback(
    (item: SpotlightQuickJumpItem) => {
      if (item.kind === 'subsite') {
        const url = safeHref(item.url, '')
        if (!url || !isSafeHttpUrl(url)) return
        recordOfflineVisit({ id: item.parentSiteId, title: item.title, href: url, icon: null })
        if (linkTarget === '_self') window.location.href = url
        else window.open(url, '_blank', 'noopener,noreferrer')
        setOpen(false)
        return
      }
      if (item.kind === 'task' && typeof window !== 'undefined' && window.location.pathname === '/') {
        try {
          window.history.replaceState(window.history.state, '', item.href)
        } catch {
          // 受限 history 环境继续通过同页事件切换
        }
        window.dispatchEvent(new CustomEvent(HOME_TASK_SELECT_EVENT, { detail: { taskId: item.taskId } }))
        setOpen(false)
        const hub = document.querySelector('[data-testid="home-task-capsule-hub"]')
        if (hub && typeof hub.scrollIntoView === 'function') {
          hub.scrollIntoView({ block: 'nearest' })
        }
        return
      }
      setOpen(false)
      router.push(item.href)
    },
    [linkTarget, router],
  )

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
    } else if (index < totalSiteHits + totalVideoHits + (pluginHits?.items.length ?? 0)) {
      const pluginIndex = index - totalSiteHits - totalVideoHits
      const plugin = pluginHits?.items[pluginIndex]
      if (plugin?.slug) {
        setOpen(false)
        router.push(`/marketplace/${encodeURIComponent(plugin.slug)}`)
      }
    } else {
      const jumpIndex = index - totalSiteHits - totalVideoHits - (pluginHits?.items.length ?? 0)
      const jump = quickJumpItems[jumpIndex]
      if (jump) openQuickJump(jump)
    }
  }, [isCommandMode, isAiMode, query, filteredCommands, selectedIndex, cleanAiPrompt, displayHits, videoHits, pluginHits, quickJumpItems, router, openSite, openQuickJump, quicklinkActive, quicklinkMatch, quicklinkOffset, openQuicklink])

  // 9. 键盘导航 (上下箭头 / 回车)
  const totalItemCount = useMemo(() => {
    if (isCommandMode) return filteredCommands.length
    if (isAiMode) return 1
    return quickJumpOffset + quickJumpItems.length
  }, [isCommandMode, isAiMode, filteredCommands.length, quickJumpOffset, quickJumpItems.length])

  // 弹窗内键盘导航：上下切换选中项，回车执行选中项
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      omni.moveSelection(1, totalItemCount)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      omni.moveSelection(-1, totalItemCount)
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
          : selectedIndex < quickJumpOffset
            ? 'spotlight-plugin-listbox'
            : 'spotlight-quickjump-listbox'

  // 键盘上下切换选中项时滚动到可视区（防止长列表高亮项跑到容器外）
  useEffect(() => {
    if (!open || !activeOptionId || typeof document === 'undefined') return
    const el = document.getElementById(activeOptionId)
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' })
    }
  }, [open, activeOptionId])


  return {
    router,
    open,
    setOpen,
    unifiedMode,
    setUnifiedMode,
    activeSceneTrigger,
    openCopilot: (q?: string) => {
      setOpen(false)
      openCopilot({ query: q, source: 'spotlight' })
    },
    identity,
    favorites,
    omni,
    query,
    setQuery,
    loading,
    hits,
    pluginHits,
    videoHits,
    totalVideoCount,
    suggestions,
    sitesUnavailable,
    semanticUnavailable,
    pluginUnavailable,
    pluginSemanticFallback,
    recentQueries,
    recentVisits,
    confirmClearRecent,
    selectedIndex,
    setSelectedIndex,
    nocorrectQuery,
    setNocorrectQuery,
    rankedHits,
    didYouMean,
    correction,
    copiedId,
    setCopiedId,
    healthAuditOpen,
    setHealthAuditOpen,
    starMapOpen,
    setStarMapOpen,
    airdropOpen,
    setAirdropOpen,
    archiveSite,
    setArchiveSite,
    archiveReaderOpen,
    setArchiveReaderOpen,
    modKey,
    setModKey,
    shortcutMode,
    searchEngine,
    preferences,
    matchedTools,
    inputRef,
    listRef,
    containerProps,
    scrimProps,
    linkTarget,
    openSite,
    externalSearchHref,
    externalSearchName,
    handleDeleteRecent,
    handleClearRecent,
    isCommandMode,
    isAiMode,
    cleanCmd,
    cleanAiPrompt,
    isGeekToolActive,
    quicklinkMatch,
    quicklinkActive,
    quicklinkOffset,
    systemCommands,
    filteredCommands,
    handleApplySuggestion,
    handleCopy,
    openQuicklink,
    quickJumpItems,
    quickJumpOffset,
    openQuickJump,
    displayHits,
    relatedStartIndex,
    handleSelectCurrent,
    totalItemCount,
    handleKeyDown,
    optionIdOf,
    activeOptionId,
    hasListbox,
    listboxId,
  }
}

export type SpotlightController = ReturnType<typeof useSpotlightController>
