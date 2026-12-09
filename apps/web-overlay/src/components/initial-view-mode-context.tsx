'use client'

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import type { CanonicalCardDisplayMode } from '@/lib/modular/card-display-modes'

/**
 * 服务端首帧展示模式上下文（Zero-CLS SSR Hydration 桥梁）。
 *
 * `src/proxy.ts` 在 `/` 读 `nav_view_mode` Cookie，命中非 standard 合法模式时
 * 透明重写到预渲染变体 `/vm/[mode]`；`app/page.tsx` 从路由参数归一化出模式，
 * 再由 `NavigationContent` 注入此处。客户端首帧（`mounted === false`）期间，
 * 顶栏切换器、分类区块与卡片统一消费此值，保证 SSR HTML 与客户端首次水合
 * DOM 一致，不产生水合警告；Cookie 与 localStorage 同源时也不会刷新闪烁。
 */
const InitialViewModeContext = createContext<CanonicalCardDisplayMode>('standard')

/**
 * 初始视图模式上下文提供者：把服务端决定的卡片展示模式传给子树。
 * @param value 初始视图模式
 * @param children 子节点
 * @returns 上下文提供者
 */
export function InitialViewModeProvider({
  value,
  children,
}: {
  value: CanonicalCardDisplayMode
  children: ReactNode
}) {
  return (
    <InitialViewModeContext.Provider value={value}>
      {children}
    </InitialViewModeContext.Provider>
  )
}

/**
 * 读初始视图模式：服务端决定的卡片展示模式。
 * @returns 初始视图模式
 */
export function useInitialViewMode(): CanonicalCardDisplayMode {
  return useContext(InitialViewModeContext)
}

/**
 * 水合安全的媒体查询 Hook：SSR 与首帧水合始终返回 `false`，挂载后立即对齐并响应视口变化。
 */
export function useMediaQueryMatch(query: string): boolean {
  const [matches, setMatches] = useState(false)

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia(query)
    // 媒体查询匹配变化时同步匹配态
    const sync = () => setMatches(media.matches)
    sync()
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', sync)
      return () => media.removeEventListener('change', sync)
    }
    media.addListener(sync)
    return () => media.removeListener(sync)
  }, [query])

  return matches
}

/** `< 640px` 手机视口判定（用于 `VIEW_MODE_REGISTRY[*].mobileFallbackId` 自动降级与桌面端自动恢复） */
export function useIsMobileViewport(): boolean {
  return useMediaQueryMatch('(max-width: 639px)')
}

/** `< 768px` 移动端/窄平板视口判定（用于顶栏模式切换面板切换为 Bottom Sheet） */
export function useIsBelowMd(): boolean {
  return useMediaQueryMatch('(max-width: 767px)')
}
