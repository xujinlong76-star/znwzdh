'use client'

/**
 * SearchPalette 三合一模式状态机（2026-12-03 巨型组件拆分批一抽取）：
 * 全站检索 / AI 找站 / 找相似三模式的开关、Tab 切换与带词直达，
 * 以及外部 navhub:focus-search 事件的模式意图承接。
 * 行为与原 SearchPalette 内联实现逐字一致，仅状态归属搬家。
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { SEARCH_AI_PLACEHOLDER, readSearchAiMode, writeSearchAiMode } from '@/lib/search-ai-mode'
import type { SearchDiscoveryTab } from '@/lib/search-discovery-intent'

export interface DiscoveryModesOptions {
  initialDiscoveryMode?: 'ai' | 'similar'
  placeholder: string
  setQuery: (q: string) => void
  setIsFocused: (v: boolean) => void
  inputRef: RefObject<HTMLInputElement | null>
}

export function useDiscoveryModes({ initialDiscoveryMode, placeholder, setQuery, setIsFocused, inputRef }: DiscoveryModesOptions) {
  /**
   * 三合一融合搜索模式（站内检索 / AI 找站 / 找相似）：
   *   - `aiMode`：问 AI 找站（保留原 localStorage 记忆、? / ai 前缀与回车直达 AI）；
   *   - `similarMode`：SimilarSites 级 5 维找相似平替（支持 sim / 相似 前缀与回车直查）；
   *   - 两者均关时为默认「全站检索」。
   */
  const [aiMode, setAiMode] = useState<boolean>(() =>
    initialDiscoveryMode ? initialDiscoveryMode === 'ai' : readSearchAiMode(),
  )
  const [similarMode, setSimilarMode] = useState<boolean>(() => initialDiscoveryMode === 'similar')
  const [aiAutoRun, setAiAutoRun] = useState<{ query: string; sceneId?: string; seq: number } | null>(null)
  const [similarSubmitReq, setSimilarSubmitReq] = useState<{ query: string; resetTrail?: boolean; seq: number } | null>(null)
  const similarKeyNavRef = useRef<((key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean) | null>(null)

  const activeDiscoveryTab: SearchDiscoveryTab = aiMode ? 'ai' : similarMode ? 'similar' : 'search'
  const basePlaceholder = aiMode ? SEARCH_AI_PLACEHOLDER : placeholder
  const effectivePlaceholder = similarMode ? '输入网址、域名或站名找相似平替…' : basePlaceholder

  const selectDiscoveryTab = useCallback((tab: SearchDiscoveryTab) => {
    if (tab === 'ai') {
      setSimilarMode(false)
      setAiMode(true)
      writeSearchAiMode(true)
    } else if (tab === 'similar') {
      setAiMode(false)
      writeSearchAiMode(false)
      setSimilarMode(true)
    } else {
      setAiMode(false)
      writeSearchAiMode(false)
      setSimilarMode(false)
    }
    setIsFocused(true)
    inputRef.current?.focus()
  }, [])

  const toggleAiMode = useCallback(() => {
    setSimilarMode(false)
    setAiMode((prev) => {
      const next = !prev
      writeSearchAiMode(next)
      return next
    })
    setIsFocused(true)
    inputRef.current?.focus()
  }, [])

  const toggleSimilarMode = useCallback(() => {
    setAiMode(false)
    writeSearchAiMode(false)
    setSimilarMode((prev) => !prev)
    setIsFocused(true)
    inputRef.current?.focus()
  }, [])

  const switchToSimilarWithQuery = useCallback((targetQuery: string) => {
    const q = targetQuery.trim()
    setAiMode(false)
    writeSearchAiMode(false)
    setSimilarMode(true)
    setQuery(q)
    setIsFocused(true)
    if (q) {
      setSimilarSubmitReq((prev) => ({ query: q, resetTrail: true, seq: (prev?.seq ?? 0) + 1 }))
    }
    inputRef.current?.focus()
  }, [])

  const switchToAiWithQuery = useCallback((nextQuery: string, sceneId?: string) => {
    const q = nextQuery.trim()
    setSimilarMode(false)
    setAiMode(true)
    writeSearchAiMode(true)
    setQuery(q)
    setIsFocused(true)
    if (q) {
      setAiAutoRun((prev) => ({ query: q, sceneId, seq: (prev?.seq ?? 0) + 1 }))
    }
    inputRef.current?.focus()
  }, [])

  /**
   * 外部请求聚焦（2026-11-21）：裸 / 快捷键与 ?scene= 深链都走这个事件，
   * 而不是各自去摸 DOM 找 input——本组件是 dynamic({ ssr:false }) 挂载的，
   * 外部调用的那一帧 ref 还不存在。detail.ai 时顺带切到 AI 模式。
   *
   * 必须放在 inputRef 声明之后：effect 里引用的 ref 若声明在下方，
   * 闭包捕获时是 TDZ 未初始化，按键即抛 ReferenceError。
   */
  useEffect(() => {
    const onFocusSearch = (e: Event) => {
      const detail = (e as CustomEvent<{ ai?: boolean; similar?: boolean }>).detail
      if (detail?.similar) {
        setAiMode(false)
        writeSearchAiMode(false)
        setSimilarMode(true)
      } else if (detail?.ai) {
        setSimilarMode(false)
        setAiMode(true)
        writeSearchAiMode(true)
      }
      setIsFocused(true)
      inputRef.current?.focus()
    }
    window.addEventListener('navhub:focus-search', onFocusSearch as EventListener)
    return () => window.removeEventListener('navhub:focus-search', onFocusSearch as EventListener)
  }, [])

  /**
   * 输入框行首前缀自动进模式（`sim `/`相似 ` → 找相似，`?`/`ai ` → AI）：
   * 只做模式开关与记忆写入，聚焦与查询词回填由输入框 onChange 自己负责
   * （与原内联写法逐字等价，不带 selectDiscoveryTab 的 focus 副作用）。
   */
  const applyModeFromInput = useCallback((mode: 'ai' | 'similar') => {
    if (mode === 'similar') {
      setAiMode(false)
      writeSearchAiMode(false)
      setSimilarMode(true)
    } else {
      setSimilarMode(false)
      setAiMode(true)
      writeSearchAiMode(true)
    }
  }, [])

  return {
    aiMode,
    similarMode,
    aiAutoRun,
    similarSubmitReq,
    setSimilarSubmitReq,
    similarKeyNavRef,
    activeDiscoveryTab,
    effectivePlaceholder,
    selectDiscoveryTab,
    toggleAiMode,
    toggleSimilarMode,
    switchToSimilarWithQuery,
    switchToAiWithQuery,
    applyModeFromInput,
  }
}
