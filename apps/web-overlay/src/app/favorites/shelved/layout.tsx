import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'

/**
 * 「已移出」是本机收藏的分拣视图：标题只写页面名，站点名由根 layout
 * 的 title.template 统一追加；page.tsx 是客户端组件（'use client'），
 * 无法导出 metadata，因此由这一层 server layout 提供（与
 * /favorites/stale/layout.tsx 同一范式）。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '已移出'
  const description = '移出待读箱的收藏：恢复到收藏夹，或放回待读箱'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，根 layout OG 无 url，
    // 分享卡缺 og:url。经工厂补齐同源 title/description + 自指 og:url；
    // robots noindex 不动、不写 canonical（noindex 页 canonical 是冲突
    // 信号，照 #909/#914/#916 口径）。文案为静态通用文案，绝不回显
    // 用户收藏的工具名/数量/用户名（分享卡会被平台按 og:url 缓存）。
    ...(await pageShareMetadata({ url: '/favorites/shelved', title, description })),
  }
}

/**
 * 已移出收藏区布局：直接渲染子内容。
 */
export default function ShelvedFavoritesLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
