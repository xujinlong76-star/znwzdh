'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { resolveHtmlLangForPath } from '@/lib/html-lang-prepaint'

/**
 * SPA 导航 lang 同步（143 合并门 G2）：根布局不随客户端导航重渲染，
 * 页脚点入 /en 时 DOM lang 会停在 zh-CN、回程残留 en。本件随 pathname
 * 把 documentElement.lang 同步为与 SSR/proxy 同一纯函数的判定结果，
 * 覆盖点入、回程与前进/后退；直载时与 SSR/预绘结果幂等。
 */
export function HtmlLangSync() {
  const pathname = usePathname()
  useEffect(() => {
    document.documentElement.lang = resolveHtmlLangForPath(pathname ?? '/')
  }, [pathname])
  return null
}
