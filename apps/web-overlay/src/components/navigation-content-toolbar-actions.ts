'use client'

/**
 * 首页工具栏打开/切换回调（从 navigation-content.tsx 拆出，文件行数棘轮真实拆分）。
 *
 * P0-2：工具栏 7 个打开/切换回调全部 useCallback 化——它们传给 memo 的
 * NavigationToolbar（onOpenTools 与 HalfScreenDock 共用），内联写法每轮
 * 新建身份会让工具栏 memo 恒失效。setX 均为 React 稳定 setter，空依赖即可。
 * handleCloseSidebar 同理服务 memo 的 Sidebar（onClose）。
 */
import { useCallback, type Dispatch, type SetStateAction } from 'react'
import type { TodayCenterTab } from '@/components/home-windows/today-center-dialog'

export interface HomeToolbarActionSetters {
  setIsSidebarOpen: Dispatch<SetStateAction<boolean>>
  setIsToolsOpen: Dispatch<SetStateAction<boolean>>
  setIsShortcutsOpen: Dispatch<SetStateAction<boolean>>
  setTodayTab: Dispatch<SetStateAction<TodayCenterTab>>
  setTodayOpen: Dispatch<SetStateAction<boolean>>
  setAppearanceTab: Dispatch<SetStateAction<'appearance' | 'guide'>>
  setAppearanceOpen: Dispatch<SetStateAction<boolean>>
  setToolbarAiMode: Dispatch<SetStateAction<'ai' | 'similar'>>
  setToolbarAiQuery: Dispatch<SetStateAction<string>>
  setToolbarAiOpen: Dispatch<SetStateAction<boolean>>
}

export function useHomeToolbarActions({
  setIsSidebarOpen,
  setIsToolsOpen,
  setIsShortcutsOpen,
  setTodayTab,
  setTodayOpen,
  setAppearanceTab,
  setAppearanceOpen,
  setToolbarAiMode,
  setToolbarAiQuery,
  setToolbarAiOpen,
}: HomeToolbarActionSetters) {
  const handleToggleSidebar = useCallback(() => setIsSidebarOpen((open) => !open), [setIsSidebarOpen])
  const handleCloseSidebar = useCallback(() => setIsSidebarOpen(false), [setIsSidebarOpen])
  const handleOpenTools = useCallback(() => setIsToolsOpen(true), [setIsToolsOpen])
  const handleOpenShortcuts = useCallback(() => setIsShortcutsOpen(true), [setIsShortcutsOpen])
  const handleOpenTodayCenter = useCallback(() => {
    setTodayTab('focus')
    setTodayOpen(true)
  }, [setTodayTab, setTodayOpen])
  const handleOpenWidgetBox = useCallback(() => {
    setTodayTab('widgets')
    setTodayOpen(true)
  }, [setTodayTab, setTodayOpen])
  // F4′（SPEC §3.4 / AC-1.1d）：可选 tab 参数，缺省 'appearance' 保持旧行为；
  // 外观浮层里的 CTA 传 'guide'，弹窗直接落在「新手向导与设首页」Tab。
  const handleOpenAppearanceGuide = useCallback((tab: 'appearance' | 'guide' = 'appearance') => {
    setAppearanceTab(tab)
    setAppearanceOpen(true)
  }, [setAppearanceTab, setAppearanceOpen])
  const handleOpenAiFinder = useCallback((mode?: 'ai' | 'similar', initialQuery?: string) => {
    setToolbarAiMode(mode ?? 'ai')
    setToolbarAiQuery(initialQuery ?? '')
    setToolbarAiOpen(true)
  }, [setToolbarAiMode, setToolbarAiQuery, setToolbarAiOpen])
  return {
    handleToggleSidebar,
    handleCloseSidebar,
    handleOpenTools,
    handleOpenShortcuts,
    handleOpenTodayCenter,
    handleOpenWidgetBox,
    handleOpenAppearanceGuide,
    handleOpenAiFinder,
  }
}
