import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'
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

export async function generateMetadata(): Promise<Metadata> {
  const title = '我的收藏'
  const description = '你收藏的站点'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，根 layout OG 无 url，
    // 分享卡缺 og:url。经工厂补齐同源 title/description + 自指 og:url；
    // robots noindex 不动、不写 canonical（noindex 页 canonical 是冲突
    // 信号，照 #909/#914/#916 口径）。文案为静态通用文案，绝不回显
    // 用户收藏的工具名/数量/用户名（分享卡会被平台按 og:url 缓存）。
    ...(await pageShareMetadata({ url: '/favorites', title, description })),
  }
}

/**
 * 收藏区布局：直接渲染子内容。
 */
export default function FavoritesLayout({ children }: { children: React.ReactNode }) {
  // /favorites 及其子路由（shelved/stale/trash）共用同一壳层顶栏：
  // 各页内原先自带的 <UserCenterNav /> 已随接入移除，见各 page.tsx。
  return <AppUserCenterShell>{children}</AppUserCenterShell>
}
