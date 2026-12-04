'use client'

/**
 * SearchPalette 键盘导航（2026-12-03 巨型组件拆分批一抽取）：
 * 客户端重排后的展示列表、与 DOM 顺序严格一致的扁平导航项、
 * ↑↓/Enter/Escape/Alt+数字处理与 IME 组词守卫。
 * 行为与原 SearchPalette 内联实现逐字一致（含「无高亮回车打开
 * 第一条结果」与 quicklink > omni > 首条结果的优先级），仅状态归属搬家。
 */
import { useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import { openCopilot } from '@/lib/ai-entry'
import type { HubPluginSearchResponse, HubSearchHit } from '@/lib/navhub-api'
import {
  altDigitFromKeyOrCode,
  altDigitTargetIndex,
  buildPaletteNavItems,
  type PaletteQuicklinkItem,
} from '@/lib/palette-actions'
import { parseOmniCommand } from './palette-primitives'
import { safeWindowOpen } from '@/lib/safe-url'
import { rankSearchHits } from '@/lib/search-rerank'
import type { matchDiyPaletteActions } from '@/lib/modular/diy-palette-actions'
import type { matchScenePaletteActions } from '@/lib/modular/scene-palette-actions'
import type {
  matchPaletteActions,
  matchPaletteFavorites,
  matchPaletteQuicklinks,
  matchPaletteTools,
} from '@/lib/palette-actions'
import type { matchQuicklinkCommand } from '@/lib/quicklinks'
import type { buildSearchSuggestions } from '@/lib/search-suggestions'
import type { useToast } from '@/components/ui/use-toast'

export interface PaletteKeyboardOptions {
  query: string
  isFocused: boolean
  hits: HubSearchHit[]
  pluginHits: HubPluginSearchResponse | null
  suggestionGroups: ReturnType<typeof buildSearchSuggestions>
  matchedPaletteQuicklinks: ReturnType<typeof matchPaletteQuicklinks>
  matchedDiyActions: ReturnType<typeof matchDiyPaletteActions>
  matchedSceneActions: ReturnType<typeof matchScenePaletteActions>
  matchedPaletteFavorites: ReturnType<typeof matchPaletteFavorites>
  matchedPaletteActions: ReturnType<typeof matchPaletteActions>
  matchedPaletteTools: ReturnType<typeof matchPaletteTools>
  aiMode: boolean
  similarMode: boolean
  similarKeyNavRef: RefObject<((key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean) | null>
  setSimilarSubmitReq: (
    updater: (prev: { query: string; resetTrail?: boolean; seq: number } | null) => {
      query: string
      resetTrail?: boolean
      seq: number
    },
  ) => void
  quicklinkMatch: ReturnType<typeof matchQuicklinkCommand>
  openQuicklink: (item: PaletteQuicklinkItem) => void
  toast: ReturnType<typeof useToast>['toast']
  setIsFocused: (v: boolean) => void
  inputRef: RefObject<HTMLInputElement | null>
  resultsPanelRef: RefObject<HTMLDivElement | null>
}

export function usePaletteKeyboard(options: PaletteKeyboardOptions) {
  const {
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
  } = options
  /**
   * 键盘高亮项索引。
   *
   * 输入框在 <Command> 之外（搜索框在顶部，结果面板在其下方），cmdk 的
   * keydown 监听挂在 Command 根节点上，键盘事件从输入框冒泡不到那里——
   * 结果就是「能打字、不能选」：↑↓/Enter 完全无反应，Tab 只会跳到每行的
   * 收藏星标。这里自己维护一条扁平列表（插件在前、站点在后，与 DOM 顺序一致），
   * 并用 aria-activedescendant 把高亮项告知读屏。
   */
  const [activeIndex, setActiveIndex] = useState(-1)

  const showResults = isFocused && query.trim().length > 0
  /**
   * 「什么都没有」时到底说什么：单一判定点。
   * 避免「检索服务暂时不可用」和「未找到…」同时出现（自相矛盾），
   * 也保证零结果一定给出出口，并且不因命中微组件就隐瞒「导航检索为空」。
   */
  const pluginItems = pluginHits?.items ?? []

  /**
   * 键盘可导航项：与渲染顺序严格一致（建议在前、DIY 操作次之、收藏 /
   * 操作 / 工具随后、插件在中、站点在后）。顺序的唯一来源是
   * lib/palette-actions 的 buildPaletteNavItems，渲染与导航共用它，
   * 改一边不改另一边索引就会错位。
   * 站点命中里 site 为空的脏数据不渲染，也不进导航列表——否则索引会错位。
   * 建议行也在列表里：↑↓ 能走到建议上，回车采纳；但「没有高亮时回车」的
   * 默认目标仍是第一条结果（见 onSearchKeyDown），不能被建议抢走。
   */
  /**
   * 客户端重排（2026-11-20 搜索假空态与相关性修复）：后端 RRF 会把弱语义命中
   * 也当结果返回（无意义词 12 条全是 semantic 尾巴），失效站点（status=broken）
   * 也会混进来。这里把 displayHits 当作唯一展示列表：
   *  - 失效站点剔除（status=broken；health.ok=false 不剔除，Google Gemini 本体就是
   *    healthOk=false 的活站）；
   *  - 精确名称匹配置顶（"Gemini" → Google Gemini），语义联想降权进 related 组；
   *  - 没有强匹配时 ordered 为空 → 面板走真空态（"没有找到相关站点"），不拿弱相关填充。
   * 原始 hits 只留给分页（offset / loadMore）与 pruned 回忆，不参与渲染与键盘导航。
   */
  const rankedHits = useMemo(() => rankSearchHits(hits, query), [hits, query])
  const displayHits = rankedHits.ordered
  const relatedStartIndex = rankedHits.exact.length + rankedHits.keyword.length
  const exactSiteFirst = rankedHits.exact.length > 0

  const navItems = useMemo(() => {
    if (!showResults) return [] as Array<{ id: string; kind: 'plugin' | 'site' | 'diy' | 'suggestion' | 'favorite' | 'action' | 'tool' | 'quicklink' }>
    return buildPaletteNavItems({
      suggestionIds: suggestionGroups.flatMap((g) => g.items.map((s) => `suggestion-${s.key}`)),
      quicklinkIds: matchedPaletteQuicklinks.map((q) => q.key),
      diyIds: matchedDiyActions.map((d) => `diy-${d.key}`),
      sceneIds: matchedSceneActions.map((s) => `scene-${s.key}`),
      favoriteIds: matchedPaletteFavorites.map((f) => `favorite-${f.siteId}`),
      actionIds: matchedPaletteActions.map((a) => `action-${a.id}`),
      toolIds: matchedPaletteTools.map((t) => `tool-${t.id}`),
      pluginIds: pluginItems.map((p) => `plugin-${p.id}`),
      siteIds: displayHits.map((h) => `site-${h.siteId}`),
      sitesFirst: exactSiteFirst,
    })
  }, [showResults, suggestionGroups, matchedPaletteQuicklinks, matchedDiyActions, matchedSceneActions, matchedPaletteFavorites, matchedPaletteActions, matchedPaletteTools, pluginItems, displayHits, exactSiteFirst])

  const navIndexById = useMemo(() => {
    const map = new Map<string, number>()
    navItems.forEach((item, index) => map.set(item.id, index))
    return map
  }, [navItems])

  // 查询词或结果集变化后，旧高亮可能指向另一条站点：归零比「跳到第 5 条」更可预期
  useEffect(() => {
    setActiveIndex(-1)
  }, [query])

  useEffect(() => {
    if (activeIndex >= navItems.length) setActiveIndex(-1)
  }, [activeIndex, navItems.length])

  /** 按扁平索引找真实行（插件是 Link、站点是 cmdk Item，二者 id 生成方式不同） */
  const findOptionElement = useCallback((index: number) => {
    return resultsPanelRef.current?.querySelector<HTMLElement>(`[data-nav-index="${index}"]`) ?? null
  }, [])

  /** 把高亮项滚进可视区（结果面板自身可滚动，浏览器默认只滚外层） */
  useEffect(() => {
    if (activeIndex < 0) return
    findOptionElement(activeIndex)?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, navItems.length, findOptionElement])

  const onSearchKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      // IME 组词守卫（04 §5.2-1，裁决 D3：一票否决）：组词中任何键都不触发
      // 面板行为——Enter 不打开结果、↑↓ 不移动高亮、Alt+数字不直达；
      // 组词键（选词用的数字键、空格、Enter 选词）全部放行给输入法，
      // 不 preventDefault。写法照抄 batch-keyboard.ts 与 cmdk 源码守卫
      // 的同一条件（isComposing || keyCode === 229）。
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27) {
        e.preventDefault()
        e.stopPropagation()
        setIsFocused(false)
        inputRef.current?.blur()
        return
      }
      if (e.key === 'Enter' && aiMode) {
        // AI 模式：回车不打开站内结果，直接把整句查询发给 AI 找站。
        // 空查询不发（抽屉打开却没问题，等于白点一下）。
        const q = query.trim()
        if (!q) return
        e.preventDefault()
        setIsFocused(false)
        openCopilot({ query: q, source: 'programmatic' })
        return
      }
      if (similarMode && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        if (similarKeyNavRef.current?.(e.key)) {
          e.preventDefault()
        }
        return
      }
      if (e.key === 'Enter' && similarMode) {
        if (similarKeyNavRef.current?.('Enter')) {
          e.preventDefault()
          return
        }
        const q = query.trim()
        if (!q) return
        e.preventDefault()
        setIsFocused(true)
        setSimilarSubmitReq((prev) => ({ query: q, resetTrail: true, seq: (prev?.seq ?? 0) + 1 }))
        return
      }
      if (!showResults) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (navItems.length === 0) return
        e.preventDefault()
        setActiveIndex((prev) => {
          if (e.key === 'ArrowDown') return prev < 0 ? 0 : (prev + 1) % navItems.length
          return prev <= 0 ? navItems.length - 1 : prev - 1
        })
        return
      }
      // Alt+数字直达前 10 条（04 §4.1，裁决 D1）：Alt+1..9 → navItems[0..8]，
      // Alt+0 → navItems[9]。裸数字不劫持打字（输 123 正常进文本）；
      // meta/ctrl 同时按下时不触发（浏览器/系统组合键优先）。
      // macOS 回退（W6b 补丁 3，协调员已批）：macOS 上 Option+数字的
      // e.key 是 ¡/™ 等特殊字符，用 e.code（Digit*/Numpad*）取 OR 兜底。
      // IME 守卫在函数顶部（§5.2-1），组词中本分支不会执行到。
      if (e.altKey && !e.metaKey && !e.ctrlKey) {
        const digit = altDigitFromKeyOrCode(e.key, e.code)
        const target = digit !== null ? altDigitTargetIndex(digit, navItems.length) : null
        if (target !== null) {
          // 与 Enter 打开同一行完全相同的打开逻辑：点真实元素（站点行 onClick
          // 打开、插件行 Link 跳转、建议行采纳），打开后按各行既有行为关闭面板
          // 并 recordOfflineVisit；先滚进可视区再打开（§7.4）。
          const el = findOptionElement(target)
          if (el) {
            e.preventDefault()
            el.scrollIntoView({ block: 'nearest' })
            el.click()
          }
          return
        }
        // Alt+数字但超出结果数（如只有 3 条时 Alt+5）：静默无操作，不落到其他分支。
        if (digit !== null) return
      }
      if (e.key === 'Enter') {
        // 优先级：quicklink 精确匹配 > 内置引擎 > 导航第一条结果。
        // 前缀命中但代入失败（参数超 500 字符 / 模板已不安全）时 toast、
        // 不开页，也不落到内置引擎或导航首条——否则超长参数会悄悄走另一条路。
        // 未知前缀 / 模板无占位符时不拦截：落到后面的普通搜索（Enter 打开
        // 首条结果，与明示行文案「按 Enter 按普通搜索」一致）。
        if (quicklinkMatch.kind === 'hit') {
          e.preventDefault()
          if (quicklinkMatch.url) {
            openQuicklink({
              key: `quicklink-${quicklinkMatch.entry.siteId}`,
              entry: quicklinkMatch.entry,
              arg: quicklinkMatch.arg,
              url: quicklinkMatch.url,
            })
          } else {
            toast({
              title: '快捷链接打不开',
              description: '参数超过 500 字符或模板不安全，已拦截。',
              variant: 'destructive',
            })
          }
          return
        }
        const omni = parseOmniCommand(query)
        if (omni) {
          e.preventDefault()
          safeWindowOpen(omni.url)
          setIsFocused(false)
          return
        }
        if (navItems.length === 0) return
        // 没有高亮项时回车 = 打开第一条结果。原实现在 activeIndex === -1（默认态）
        // 直接忽略，「输完词直接回车」这个最常见的动作等于完全没反应。
        // 默认目标必须是第一条「结果」（DIY/收藏/操作/工具/插件/站点），而不是第一条建议：
        // 建议是用来采纳改词的，直接回车的用户要的是打开，不是换词。
        const firstResultIndex = navItems.findIndex((item) => item.kind !== 'suggestion')
        const target = activeIndex >= 0 ? activeIndex : firstResultIndex >= 0 ? firstResultIndex : 0
        // 交给真实元素处理：站点行是 role=option 的 div（onClick 打开），插件行是 Link（路由跳转）
        const el = findOptionElement(target)
        if (el) {
          e.preventDefault()
          el.click()
        }
        return
      }
      if (e.key === 'Escape') {
        setIsFocused(false)
        inputRef.current?.blur()
      }
    },
    [showResults, navItems.length, activeIndex, findOptionElement, aiMode, similarMode, query, quicklinkMatch, openQuicklink, toast],
  )
  return {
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
  }
}
