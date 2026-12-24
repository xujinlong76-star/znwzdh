'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { NotFoundView } from '@/components/not-found-view'

/**
 * 全站 404 边界：视图在 components/not-found-view.tsx。
 * proxy 存在性闸判定的详情页真 404 走 lib/not-found-html.ts 的
 * 自包含响应体（状态码恒定），不经过本边界。
 *
 * 挂载后才展示真实路径，避免静态预渲染的占位路径触发水合报错。
 */
export default function NotFound() {
  const rawPathname = usePathname()
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setMounted(true)
  }, [])
  // 静态预渲染 _not-found.html 时 usePathname() 会返回 '/_not-found'，
  // 真实 404 路径在客户端水合时与静态 HTML 不一致会触发 React #418 水合报错；
  // 仅在客户端挂载后展示真实路径，且屏蔽内部占位 '/_not-found'。
  const pathname = mounted && rawPathname && rawPathname !== '/_not-found' ? rawPathname : null
  return <NotFoundView missingPath={pathname} />
}
