'use client'

import { Moon, Sun } from 'lucide-react'
import { useTheme } from 'next-themes'
import { Button } from '@/registry/new-york/ui/button'
import { setManualThemeOverride } from '@/lib/theme-manual-override'

export function ModeToggle() {
  // 必须用 resolvedTheme 而不是 theme：defaultTheme="system" 时 theme 是 'system'，
  // 系统深色下首次点击会 setTheme('dark')——目标主题和当前一样，看起来就是「点了没反应」
  const { resolvedTheme, setTheme } = useTheme()

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={() => {
        const next = resolvedTheme === 'dark' ? 'light' : 'dark'
        setTheme(next)
        // C1：这是一次显式手动选择，记为本机覆盖——优先于账号级偏好，
        // 直到用户在设置页重新选择偏好（那时由 use-me-settings 清除）。
        setManualThemeOverride(next)
      }}
      className="h-11 w-11"
      title="切换明暗模式（本机手动选择优先于账号偏好）"
    >
      <Sun className="h-4 w-4 rotate-0 scale-100 transition-all dark:-rotate-90 dark:scale-0" />
      <Moon className="absolute h-4 w-4 rotate-90 scale-0 transition-all dark:rotate-0 dark:scale-100" />
      <span className="sr-only">切换主题</span>
    </Button>
  )
}
