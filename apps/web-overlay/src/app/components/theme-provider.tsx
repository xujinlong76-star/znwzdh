'use client'

import type { ReactNode } from 'react'

// NavHub overlay：上游同名文件的 next-themes 0.4.6 适配版。
// 0.4.6 起 dist/ 不再有 types.d.ts，且 package.json exports 只开放 "."，
// 上游 `from "next-themes/dist/types"` 在 tsc 下报 TS2307。
// ThemeProviderProps 由 0.4.6 包根导出（dist/index.d.ts），故改从包根取类型；其余与上游逐行一致。

import { ThemeProvider as NextThemesProvider } from "next-themes"
import { type ThemeProviderProps } from "next-themes"

export function ThemeProvider({ children, ...props }: ThemeProviderProps & { children: ReactNode }) {
  return <NextThemesProvider {...props}>{children}</NextThemesProvider>
}
