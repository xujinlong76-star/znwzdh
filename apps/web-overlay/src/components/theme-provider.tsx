"use client"

/**
 * 主题 Provider（自研，替代 next-themes）。
 *
 * P0-2 地板瘦身：双主题系统收敛。插件主题由 lib/plugins/theme-runtime
 * 承担（水合后异步加载），本 Provider 只做 next-themes 原先承担的三件事：
 * 1. 按存储值（localStorage 'theme'：light/dark/system）与站点默认主题
 *    解析出 resolvedTheme，落 <html> 的 light/dark class 与 colorScheme；
 * 2. system 档跟随 prefers-color-scheme 变化；
 * 3. storage 事件跨标签页同步。
 * 首屏防闪烁由 layout 的 theme-prepaint 内联脚本承担（判据见
 * lib/theme-bootstrap.ts，与本文件共用同一存储键与解析规则）。
 *
 * useTheme API 与 next-themes 对齐（theme/setTheme/resolvedTheme/
 * systemTheme/themes），调用方只改 import 源。
 */
import * as React from "react"
import {
  THEME_STORAGE_KEY,
  isThemeValue,
  type ResolvedTheme,
  type ThemeValue,
} from "@/lib/theme-bootstrap"
import { onStorageChange, readRaw, writeRaw } from '../lib/browser-storage'


export type { ResolvedTheme, ThemeValue }

export interface ThemeContextValue {
  theme: ThemeValue
  /** 与 next-themes 同签名（接受 string）；非 light/dark/system 的值忽略 */
  setTheme: (theme: string) => void
  resolvedTheme: ResolvedTheme
  systemTheme: ResolvedTheme
  themes: ThemeValue[]
}

const ThemeContext = React.createContext<ThemeContextValue | null>(null)

const MEDIA_QUERY = "(prefers-color-scheme: dark)"

function readStoredTheme(): ThemeValue | null {
  try {
    const value = readRaw(THEME_STORAGE_KEY)
    return isThemeValue(value) ? value : null
  } catch {
    return null
  }
}

function readSystemTheme(): ResolvedTheme {
  return typeof window !== "undefined" && window.matchMedia(MEDIA_QUERY).matches
    ? "dark"
    : "light"
}

function applyThemeClass(resolved: ResolvedTheme, disableTransition: boolean) {
  const el = document.documentElement
  let style: HTMLStyleElement | null = null
  if (disableTransition) {
    style = document.createElement("style")
    style.appendChild(
      document.createTextNode("*,*::before,*::after{transition:none!important}"),
    )
    document.head.appendChild(style)
  }
  el.classList.remove("light", "dark")
  el.classList.add(resolved)
  el.style.colorScheme = resolved
  if (style) {
    // 强制回流后移除禁转样式，与 next-themes 的 disableTransitionOnChange 等价
    void window.getComputedStyle(document.body).opacity
    setTimeout(() => style?.remove(), 1)
  }
}

export interface ThemeProviderProps {
  children: React.ReactNode
  defaultTheme?: ThemeValue
  enableSystem?: boolean
  disableTransitionOnChange?: boolean
  attribute?: "class"
}

export function ThemeProvider({
  children,
  defaultTheme = "system",
  enableSystem = true,
  disableTransitionOnChange = false,
}: ThemeProviderProps) {
  const [theme, setThemeState] = React.useState<ThemeValue>(() =>
    typeof window === "undefined" ? defaultTheme : (readStoredTheme() ?? defaultTheme),
  )
  const [systemTheme, setSystemTheme] = React.useState<ResolvedTheme>(() => readSystemTheme())

  const resolvedTheme: ResolvedTheme =
    theme === "system" ? (enableSystem ? systemTheme : "light") : theme

  // 挂载与主题变化时落 class（prepaint 已写同值时为幂等重写）
  const firstApplyRef = React.useRef(true)
  React.useEffect(() => {
    applyThemeClass(resolvedTheme, disableTransitionOnChange && !firstApplyRef.current)
    firstApplyRef.current = false
  }, [resolvedTheme, disableTransitionOnChange])

  // system 档跟随系统偏好变化
  React.useEffect(() => {
    if (!enableSystem) return
    const media = window.matchMedia(MEDIA_QUERY)
    const onChange = () => setSystemTheme(media.matches ? "dark" : "light")
    onChange()
    media.addEventListener("change", onChange)
    return () => media.removeEventListener("change", onChange)
  }, [enableSystem])

  // 跨标签页同步
  React.useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return
      setThemeState(isThemeValue(event.newValue) ? event.newValue : defaultTheme)
    }
    const offStorageChange = onStorageChange(onStorage)
    return offStorageChange
  }, [defaultTheme])

  const setTheme = React.useCallback((next: string) => {
    if (!isThemeValue(next)) return
    setThemeState(next)
    try {
      writeRaw(THEME_STORAGE_KEY, next)
    } catch {
      // 存储访问受限时仅内存生效
    }
  }, [])

  const value = React.useMemo<ThemeContextValue>(
    () => ({
      theme,
      setTheme,
      resolvedTheme,
      systemTheme,
      themes: enableSystem ? ["light", "dark", "system"] : ["light", "dark"],
    }),
    [theme, setTheme, resolvedTheme, systemTheme, enableSystem],
  )

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>
}

export function useTheme(): ThemeContextValue {
  const ctx = React.useContext(ThemeContext)
  if (!ctx) {
    throw new Error("useTheme 必须在 ThemeProvider 内使用")
  }
  return ctx
}
