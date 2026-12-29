'use client'

/**
 * 统一搜索面板发现模式状态（全站检索 / 任务 / AI 找站 / 找相似）。
 * 从 use-search-palette-controller.ts 拆出以遵守巨石文件只降不升棘轮。
 */
import { useCallback, useRef, useState, type RefObject } from 'react'
import {
  SEARCH_AI_PLACEHOLDER,
  readSearchAiMode,
  writeSearchAiMode,
} from '@/lib/search-ai-mode'
import type { SearchDiscoveryTab } from '@/lib/search-discovery-intent'

export interface UseSearchPaletteDiscoveryOptions {
  initialDiscoveryMode?: 'task' | 'ai' | 'similar'
  placeholder: string
  setQuery: (next: string) => void
  setIsFocused: (open: boolean) => void
  inputRef: RefObject<HTMLInputElement | null>
}

export function useSearchPaletteDiscovery({
  initialDiscoveryMode,
  placeholder,
  setQuery,
  setIsFocused,
  inputRef,
}: UseSearchPaletteDiscoveryOptions) {
  const [aiMode, setAiMode] = useState<boolean>(() =>
    initialDiscoveryMode ? initialDiscoveryMode === 'ai' : readSearchAiMode(),
  )
  const [similarMode, setSimilarMode] = useState<boolean>(() => initialDiscoveryMode === 'similar')
  const [taskMode, setTaskMode] = useState<boolean>(() => initialDiscoveryMode === 'task')
  const [aiAutoRun, setAiAutoRun] = useState<{ query: string; sceneId?: string; seq: number } | null>(null)
  const [similarSubmitReq, setSimilarSubmitReq] = useState<{ query: string; resetTrail?: boolean; seq: number } | null>(null)
  const similarKeyNavRef = useRef<((key: 'ArrowDown' | 'ArrowUp' | 'Enter') => boolean) | null>(null)

  const activeDiscoveryTab: SearchDiscoveryTab = taskMode
    ? 'task'
    : aiMode
      ? 'ai'
      : similarMode
        ? 'similar'
        : 'search'
  const basePlaceholder = aiMode ? SEARCH_AI_PLACEHOLDER : taskMode ? '一句话描述要办的任务…' : placeholder
  const effectivePlaceholder = similarMode ? '输入网址、域名或站名找相似平替…' : basePlaceholder

  const selectDiscoveryTab = useCallback((tab: SearchDiscoveryTab) => {
    if (tab === 'task') {
      setAiMode(false)
      writeSearchAiMode(false)
      setSimilarMode(false)
      setTaskMode(true)
    } else if (tab === 'ai') {
      setTaskMode(false)
      setSimilarMode(false)
      setAiMode(true)
      writeSearchAiMode(true)
    } else if (tab === 'similar') {
      setTaskMode(false)
      setAiMode(false)
      writeSearchAiMode(false)
      setSimilarMode(true)
    } else {
      setTaskMode(false)
      setAiMode(false)
      writeSearchAiMode(false)
      setSimilarMode(false)
    }
    setIsFocused(true)
    inputRef.current?.focus()
  }, [inputRef, setIsFocused])

  const switchToSimilarWithQuery = useCallback((targetQuery: string) => {
    const q = targetQuery.trim()
    setTaskMode(false)
    setAiMode(false)
    writeSearchAiMode(false)
    setSimilarMode(true)
    setQuery(q)
    setIsFocused(true)
    if (q) {
      setSimilarSubmitReq((prev) => ({ query: q, resetTrail: true, seq: (prev?.seq ?? 0) + 1 }))
    }
    inputRef.current?.focus()
  }, [inputRef, setIsFocused, setQuery])

  const switchToAiWithQuery = useCallback((nextQuery: string, sceneId?: string) => {
    const q = nextQuery.trim()
    setTaskMode(false)
    setSimilarMode(false)
    setAiMode(true)
    writeSearchAiMode(true)
    setQuery(q)
    setIsFocused(true)
    if (q) {
      setAiAutoRun((prev) => ({ query: q, sceneId, seq: (prev?.seq ?? 0) + 1 }))
    }
    inputRef.current?.focus()
  }, [inputRef, setIsFocused, setQuery])

  return {
    aiMode,
    setAiMode,
    similarMode,
    setSimilarMode,
    taskMode,
    setTaskMode,
    aiAutoRun,
    setAiAutoRun,
    similarSubmitReq,
    setSimilarSubmitReq,
    similarKeyNavRef,
    activeDiscoveryTab,
    basePlaceholder,
    effectivePlaceholder,
    selectDiscoveryTab,
    switchToSimilarWithQuery,
    switchToAiWithQuery,
  }
}
