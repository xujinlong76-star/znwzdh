'use client'

/**
 * SearchPalette 面板动作层（2026-12-03 巨型组件拆分批一抽取）：
 * DIY 排版操作、场景切换、万能栏操作/工具、收藏与快捷链接打开、
 * 添加自定义站点弹窗状态，以及各分组的查询匹配。
 * 行为与原 SearchPalette 内联实现逐字一致，仅状态归属搬家。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { CategorySuggestion } from '@/components/add-site-dialog'
import type { ContentDensity } from '@/components/density-provider'
import { performSceneSwitch, useUserScenes } from '@/components/scene-switcher'
import type { useToast } from '@/components/ui/use-toast'
import type { useFavorites } from '@/hooks/useFavorites'
import { copyFailureToast, copyText } from '@/lib/clipboard'
import { ELDER_MODE_CHANGED_EVENT, loadElderMode, setElderMode } from '@/lib/elder-mode'
import { BUILTIN_DIY_PRESETS, suggestCategoryForSite } from '@/lib/modular/diy-presets'
import { matchDiyPaletteActions, type DiyPaletteActionId } from '@/lib/modular/diy-palette-actions'
import { createCustomSiteId, normalizeCustomSiteHref } from '@/lib/modular/custom-site-input'
import { matchScenePaletteActions } from '@/lib/modular/scene-palette-actions'
import type { useHomeDIY } from '@/lib/modular/use-home-diy'
import { reportClick, type HubSearchHit } from '@/lib/navhub-api'
import { recordOfflineVisit } from '@/lib/offline-recent'
import {
  matchPaletteActions,
  matchPaletteFavorites,
  matchPaletteQuicklinks,
  matchPaletteTools,
  type PaletteActionEntry,
  type PaletteFavoriteLike,
  type PaletteQuicklinkItem,
  type PaletteToolEntry,
} from '@/lib/palette-actions'
import {
  matchQuicklinkCommand,
  quicklinkFromFavorite,
  type QuicklinkEntry,
} from '@/lib/quicklinks'
import { safeHref, safeWindowOpen } from '@/lib/safe-url'

type DiyApi = Pick<
  ReturnType<typeof useHomeDIY>,
  | 'isEditingLayout'
  | 'toggleEditingLayout'
  | 'applyDIYPreset'
  | 'exportPresetToUrlHash'
  | 'stageImportForConfirm'
  | 'resetDIYConfig'
  | 'customCategories'
  | 'addSiteToCustomCategory'
>

export interface PaletteActionsOptions {
  query: string
  identity: string
  favorites: ReturnType<typeof useFavorites>
  toast: ReturnType<typeof useToast>['toast']
  setQuery: (q: string) => void
  setIsFocused: (v: boolean) => void
  inputRef: RefObject<HTMLInputElement | null>
  hits: HubSearchHit[]
  mruNormBySiteId: Map<string, number>
  pinyinReady: boolean
  diy: DiyApi
  density: {
    setDensity: (d: ContentDensity) => void
    cycleDensity: () => void
    densityLabel: string
  }
  themeState: {
    theme: string | undefined
    resolvedTheme: string | undefined
    setTheme: (t: string) => void
  }
}

export function usePaletteActions(options: PaletteActionsOptions) {
  const { query, identity, favorites, toast, setQuery, setIsFocused, inputRef, hits, mruNormBySiteId, pinyinReady } = options
  const {
    isEditingLayout,
    toggleEditingLayout,
    applyDIYPreset,
    exportPresetToUrlHash,
    stageImportForConfirm,
    resetDIYConfig,
    customCategories,
    addSiteToCustomCategory,
  } = options.diy
  const { setDensity, cycleDensity, densityLabel } = options.density
  const { theme, resolvedTheme, setTheme } = options.themeState
  /**
   * 长辈模式当前态（P1 #8）：读法与 ElderModeToggle 完全一致——首帧默认关，
   * effect 里读 localStorage 并订阅 `navhub:elder-mode-changed`，工具栏上
   * 的开关改了，这里的行标题立刻跟着变，不会出现两处说法打架。
   */
  const [elderOn, setElderOnState] = useState(false)
  useEffect(() => {
    setElderOnState(loadElderMode(window.localStorage))
    const sync = () => setElderOnState(loadElderMode(window.localStorage))
    window.addEventListener(ELDER_MODE_CHANGED_EVENT, sync)
    return () => window.removeEventListener(ELDER_MODE_CHANGED_EVENT, sync)
  }, [])

  /**
   * 添加自定义站点（P1 #8）：弹窗本体就是 AddSiteDialog，提交走
   * useHomeDIY 的 addSiteToCustomCategory，与分类上「+ 添加网址」同一条路。
   * 目标分类没有预设：建议只从专属分类里算（见 addSiteSuggestion），
   * 建议一出现就自动作为目标——弹窗里推荐卡片本身就是可见的凭据，
   * 不会悄悄写进用户没看见的分类；没有专属分类时提交会明说。
   */
  const [addSiteOpen, setAddSiteOpen] = useState(false)
  const [addSiteTitle, setAddSiteTitle] = useState('')
  const [addSiteHref, setAddSiteHref] = useState('')
  const [addSiteDesc, setAddSiteDesc] = useState('')
  const [addSiteTargetCatId, setAddSiteTargetCatId] = useState<string | null>(null)
  const addSiteSuggestion: CategorySuggestion | null = useMemo(() => {
    if (!addSiteOpen) return null
    if (!addSiteTitle.trim() && !addSiteHref.trim()) return null
    // 只从专属分类里推荐：内置分类没有 addSiteToCustomCategory 的写入口，
    // 推荐过去提交会静默落空、toast 还谎称「已添加」。
    return suggestCategoryForSite(
      { title: addSiteTitle, href: addSiteHref, description: addSiteDesc },
      customCategories,
    )
  }, [addSiteOpen, addSiteTitle, addSiteHref, addSiteDesc, customCategories])
  useEffect(() => {
    setAddSiteTargetCatId(addSiteSuggestion?.categoryId ?? null)
  }, [addSiteSuggestion])
  /** DIY「导入」的文件选择框（与备份对话框同一条 stageImportForConfirm 路，不复制导入逻辑） */
  const diyImportInputRef = useRef<HTMLInputElement | null>(null)

  /**
   * DIY 快捷操作（8c）：执行全部复用 useHomeDIY / 备份对话框已有的函数，
   * 这里只做分发与提示。分享的复制流程与备份对话框的 handleShareUrlHash
   * 同口径（copyText + copyFailureToast），失败不谎称成功。
   */
  const handleDiyAction = useCallback(async (actionId: DiyPaletteActionId, presetId?: string) => {
    setIsFocused(false)
    if (actionId === 'edit') {
      toggleEditingLayout()
      toast({
        title: isEditingLayout ? '已退出排版编辑模式' : '已进入排版编辑模式',
        description: isEditingLayout ? '配置已自动持久化至本地' : '拖拽分类即可调整首页排版，按 Esc 退出。',
      })
      return
    }
    if (actionId === 'preset' && presetId) {
      // 密度不在 DIY 配置里，住在用户偏好（useDensity）：工具栏是把 setDensity
      // 当回调传给 applyDIYPreset 才让密度真正落地；这里以前没传，密度被丢掉，
      // toast 还照样宣称「卡片密度已完成智能匹配」。回调是同步调的，跑没跑
      // 用 densityApplied 当场验，toast 只在密度真的应用后才敢这么说。
      let densityApplied = false
      const ok = applyDIYPreset(presetId, (d) => {
        densityApplied = true
        setDensity(d as ContentDensity)
      })
      toast(
        !ok
          ? { title: '预设应用失败', description: '找不到这个预设。', variant: 'destructive' }
          : densityApplied
            ? { title: '✨ 预设情境已应用', description: '视窗形态、卡片密度与画布背景已完成智能匹配。' }
            : { title: '✨ 预设情境已应用', description: '视窗形态与画布背景已应用，卡片密度未改变。' },
      )
      return
    }
    if (actionId === 'share') {
      const out = exportPresetToUrlHash()
      if (!out.ok) {
        toast({ title: '❌ 分享链接生成失败', description: out.reason, variant: 'destructive' })
        return
      }
      const result = await copyText(out.url)
      if (!result.ok) {
        toast({ ...copyFailureToast(result), variant: 'destructive' })
        return
      }
      toast({
        title: '🔗 已复制免登专属分享链接！',
        description: '好友直接在浏览器打开该链接，即可预览，确认后应用您的专属排版与壁纸。',
      })
      return
    }
    if (actionId === 'import') {
      diyImportInputRef.current?.click()
      return
    }
    if (actionId === 'reset') {
      if (!window.confirm('确定要把首页排版恢复为系统默认吗？当前排版会先压入撤销历史，恢复后按 Ctrl/Cmd+Z 可撤销。')) {
        return
      }
      resetDIYConfig()
      toast({ title: '已重置为默认排版', description: '按 Ctrl/Cmd+Z 可撤销这次重置。' })
    }
  }, [isEditingLayout, toggleEditingLayout, applyDIYPreset, exportPresetToUrlHash, resetDIYConfig, setDensity, toast])

  /** DIY「导入」：读文件 → 先挂起待确认（确认对话框核对 diff 后才应用，应用前自动备份），与备份对话框同一条路；不再直接 importDIYConfig 一把应用。 */
  const handleDiyImportFile = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const staged = await stageImportForConfirm((await file.text()).trim())
      if (!staged.ok) {
        toast({ title: '导入失败', description: staged.message, variant: 'destructive' })
        return
      }
      toast({
        title: '请核对导入内容',
        description: '已按字段列出这次导入会改动的地方，确认后才会应用；应用前会自动备份当前排版。',
      })
    } catch (err) {
      toast({
        title: '导入失败',
        description: err instanceof Error ? err.message : '读取备份文件时遇到异常',
        variant: 'destructive',
      })
    } finally {
      if (diyImportInputRef.current) diyImportInputRef.current.value = ''
    }
  }, [stageImportForConfirm, toast])

  /**
   * 万能栏快捷操作（P1 #8）：四个操作全部复用已有 handler，只做分发与提示，
   * 不复制执行逻辑。主题 / 长辈 / 密度点完即生效（面板收起 + toast 说清
   * 结果）；添加站点打开录入弹窗（面板收起，弹窗接管焦点）。
   */
  const handlePaletteAction = useCallback((action: PaletteActionEntry) => {
    setIsFocused(false)
    if (action.id === 'theme') {
      const nextDark = resolvedTheme !== 'dark'
      setTheme(nextDark ? 'dark' : 'light')
      toast({ title: nextDark ? '已切换到深色模式' : '已切换到浅色模式' })
      return
    }
    if (action.id === 'elder') {
      const next = setElderMode(!elderOn, window.localStorage)
      setElderOnState(next)
      toast({
        title: next ? '长辈模式已开启' : '长辈模式已关闭',
        description: next ? '已切换为特大字与宽松间距。' : '已恢复开启前的字号。',
      })
      return
    }
    if (action.id === 'density') {
      cycleDensity()
      toast({ title: '卡片密度已切换', description: '紧凑 / 舒适 / 宽松三档循环切换，立即生效。' })
      return
    }
    setAddSiteTitle('')
    setAddSiteHref('')
    setAddSiteDesc('')
    setAddSiteTargetCatId(null)
    setAddSiteOpen(true)
  }, [resolvedTheme, setTheme, elderOn, cycleDensity, toast])

  /**
   * 极速工具（P1 #8）：回车即把示例填回输入框，面板不关闭——已有的
   * 0-RTT 卡片当场算出结果，用户直接改示例继续算。不打开抽屉：
   * 抽屉的开关状态住在 navigation-content，面板够不着，硬派事件过去
   * 没人接听就是假入口；填示例是同一引擎的真执行。
   */
  const handlePaletteTool = useCallback((tool: PaletteToolEntry) => {
    setQuery(tool.sampleQuery)
    inputRef.current?.focus()
  }, [])

  /** 收藏夹打开（P1 #8）：与「常用与最近常去」同款——安全闸 + 离线记录 + 上报 + 重温计时 */
  const openFavorite = useCallback((fav: PaletteFavoriteLike) => {
    // 回落 '' 而不是默认 '#'：'#' 恒真，`if (!href)` 守卫永远不触发，
    // 不安全收藏点一下会往离线记录写一条 '#' 假访问、面板还照常关掉。
    const href = safeHref(fav.href, '')
    if (!href) return
    recordOfflineVisit({ id: fav.siteId, title: fav.title, href, icon: fav.icon ?? null })
    reportClick(fav.siteId, identity)
    favorites.recordOpened(fav.siteId)
    setIsFocused(false)
  }, [favorites, identity])

  /**
   * 快捷链接打开：与收藏打开同口径（离线记录 + 点击上报 + 重温计时），
   * 上报带上搜索参数 `{query: arg}`。url 为 null（参数超 500 字符 /
   * 模板已不安全）时 toast、不开页，不静默走正常搜索。
   */
  const openQuicklink = useCallback((item: PaletteQuicklinkItem) => {
    if (!item.url) {
      toast({
        title: '快捷链接打不开',
        description: '参数超过 500 字符或模板不安全，已拦截。',
        variant: 'destructive',
      })
      return
    }
    recordOfflineVisit({
      id: item.entry.siteId,
      title: item.entry.title,
      href: item.entry.href,
      icon: item.entry.icon ?? null,
    })
    reportClick(item.entry.siteId, identity, { query: item.arg })
    favorites.recordOpened(item.entry.siteId)
    safeWindowOpen(item.url)
    setIsFocused(false)
  }, [favorites, identity, toast])

  /**
   * 添加自定义站点提交（P1 #8）：与 navigation-content 的
   * handleAddCustomSiteSubmit 同口径——伪协议拦截 + 协议补全在
   * normalizeCustomSiteHref 里，写盘结果只有 added / duplicate / failed
   * 三种说法，失败不关弹窗、不清输入。
   */
  const handleAddCustomSiteSubmit = useCallback(() => {
    if (!addSiteTargetCatId) {
      toast({
        title: '请先选择一个专属分类',
        description: '在下方推荐里点「选入该类」；还没有专属分类时，请先在首页新建一个分类。',
      })
      return
    }
    if (!addSiteTitle.trim() || !addSiteHref.trim()) return
    const normalized = normalizeCustomSiteHref(addSiteHref)
    if (!normalized.ok) {
      toast({
        title: normalized.reason === 'unsafe-protocol' ? '⚠️ 网址不安全' : '⚠️ 网址不合法',
        description:
          normalized.reason === 'unsafe-protocol'
            ? '仅允许 http/https 或站内相对路径。'
            : '请输入合法的 http(s) 网址。',
      })
      return
    }
    const outcome = addSiteToCustomCategory(addSiteTargetCatId, {
      id: createCustomSiteId(),
      title: addSiteTitle.trim(),
      href: normalized.href,
      description: addSiteDesc.trim() || undefined,
    })
    if (outcome === 'failed') {
      toast({
        title: '这一下没能保存',
        description: '浏览器拒绝写入本地存储（可能是隐私模式或空间已满）。站点只在当前页面生效，刷新后会消失。',
        variant: 'destructive',
      })
      return
    }
    if (outcome === 'duplicate') {
      toast({ title: '站点已在分类里', description: `「${addSiteTitle.trim()}」没有重复添加。` })
      setAddSiteOpen(false)
      return
    }
    toast({
      title: '✨ 自定义站点已添加',
      description: `站点「${addSiteTitle.trim()}」已成功收录至该分类。`,
    })
    setAddSiteOpen(false)
    setAddSiteTitle('')
    setAddSiteHref('')
    setAddSiteDesc('')
  }, [addSiteTargetCatId, addSiteTitle, addSiteHref, addSiteDesc, addSiteToCustomCategory, toast])

  /** 有查询词时命中的 DIY 操作行（空查询面板直接展示全部操作，不走匹配） */
  const matchedDiyActions = useMemo(
    () => matchDiyPaletteActions(query, BUILTIN_DIY_PRESETS, { isEditingLayout }),
    [query, isEditingLayout],
  )

  /** 我的场景：搜「场景/工作/学习」列出场景，回车切换（与工具栏下拉同一条执行） */
  const { doc: sceneDoc, save: saveSceneDoc } = useUserScenes()
  const matchedSceneActions = useMemo(
    () => matchScenePaletteActions(query, sceneDoc.scenes, sceneDoc.activeSceneId),
    [query, sceneDoc],
  )
  const handleSceneAction = useCallback(
    async (sceneId: string) => {
      const scene = sceneDoc.scenes.find((s) => s.id === sceneId)
      if (!scene) return
      setIsFocused(false)
      await performSceneSwitch(scene, sceneDoc, {
        theme: theme ?? undefined,
        setTheme,
        save: saveSceneDoc,
        toast,
      })
    },
    [sceneDoc, saveSceneDoc, theme, setTheme, toast],
  )

  /** 万能栏三组（P1 #8）：操作 / 工具 / 收藏夹，与建议层同一套容错匹配 */
  const paletteActionOpts = useMemo(
    () => ({ isDark: resolvedTheme === 'dark', elderOn, densityLabel }),
    [resolvedTheme, elderOn, densityLabel],
  )
  const matchedPaletteActions = useMemo(
    () => matchPaletteActions(query, paletteActionOpts),
    [query, paletteActionOpts, pinyinReady],
  )
  const matchedPaletteTools = useMemo(
    () => matchPaletteTools(query),
    [query, pinyinReady],
  )

  /**
   * 参数化快捷链接：收藏上挂了模板的条目即 quicklink（模板非法的不进）。
   * 命令命中时同一 siteId 不再出现在收藏分组里（去重走 excludeSiteIds）。
   */
  const quicklinkEntries = useMemo(
    () =>
      favorites.items
        .map((fav) => quicklinkFromFavorite(fav))
        .filter((e): e is QuicklinkEntry => e !== null),
    [favorites.items],
  )
  const quicklinkBySiteId = useMemo(
    () => new Map(quicklinkEntries.map((e) => [e.siteId, e])),
    [quicklinkEntries],
  )
  const quicklinkMatch = useMemo(
    () => matchQuicklinkCommand(query, quicklinkEntries),
    [query, quicklinkEntries],
  )
  const matchedPaletteQuicklinks = useMemo(
    () => matchPaletteQuicklinks(query, quicklinkEntries),
    [query, quicklinkEntries],
  )

  const matchedPaletteFavorites = useMemo(
    () =>
      matchPaletteFavorites(query, favorites.items, {
        excludeSiteIds: new Set([
          ...hits.map((h) => h.siteId),
          ...(quicklinkMatch.kind === 'hit' ? [quicklinkMatch.entry.siteId] : []),
        ]),
        mruNormBySiteId,
      }),
    [query, favorites.items, hits, quicklinkMatch, mruNormBySiteId, pinyinReady],
  )

  /** 空查询面板直接展示的四操作（matchPaletteActions('') 即全部）与收藏 */
  const emptyPanelActions = useMemo(
    () => matchPaletteActions('', paletteActionOpts),
    [paletteActionOpts],
  )
  const emptyPanelFavorites = useMemo(() => favorites.items.slice(0, 8), [favorites.items])
  return {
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
  }
}
