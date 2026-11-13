import type { Metadata } from 'next'

/**
 * 标题层：`page.tsx` 是客户端组件（'use client'），无法导出 metadata，
 * 因此由这一层 server layout 提供。
 *
 * 标题只写页面名 —— 站点名由根 layout 的 title.template 统一追加。
 */
export const metadata: Metadata = {
  title: '设置与偏好',
  description: '全局设置与个性化画像：默认搜索引擎、卡片密度、0-RTT、快捷键、历史保留与遥测开关。',
  robots: { index: false, follow: true },
}

export default function PreferencesLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
