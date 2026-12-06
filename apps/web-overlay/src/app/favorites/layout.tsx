import type { Metadata } from 'next'
import { AppUserCenterShell } from '@/components/user-center/user-center-shell'

/**
 * 标题层：`page.tsx` 是客户端组件（'use client'），无法导出 metadata，
 * 因此由这一层 server layout 提供。
 *
 * 标题只写页面名 —— 站点名由根 layout 的 title.template 统一追加。
 */
// 自愈周期（ISR 3600s）：本页是静态外壳（数据都在客户端）。缺 NAVHUB_SITE_URL 的
// 构建会把 http://localhost:3000 兜底地址（canonical/og:url/og:image/JSON-LD）烤进
// revalidate=false 的永久快照，被 check-isr-routes.mjs 判红；按门禁提示「给它 revalidate」
// 补一份自愈周期即可。生产配置了 NAVHUB_SITE_URL 时地址本就正确，行为不变。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

export const metadata: Metadata = {
  title: '我的收藏',
  description: '你收藏的站点',
  robots: { index: false, follow: true },
}

/**
 * 收藏区布局：直接渲染子内容。
 */
export default function FavoritesLayout({ children }: { children: React.ReactNode }) {
  // /favorites 及其子路由（shelved/stale/trash）共用同一壳层顶栏：
  // 各页内原先自带的 <UserCenterNav /> 已随接入移除，见各 page.tsx。
  return <AppUserCenterShell>{children}</AppUserCenterShell>
}
