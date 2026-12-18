import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'

/**
 * 标题层：`page.tsx` 是客户端组件（'use client'），无法导出 metadata，
 * 因此由这一层 server layout 提供（与 /favorites 同款做法）。
 *
 * 标题只写页面名 —— 站点名由根 layout 的 title.template 统一追加。
 * robots 不索引：包内容全在链接 hash 里，页面本身没有静态内容可索引。
 */
// 自愈周期（ISR 3600s）：本段页面是静态外壳（'use client'，数据都在客户端），
// 路由段配置由这层 server layout 承载。缺 NAVHUB_SITE_URL 的构建会把
// http://localhost:3000 兜底地址（canonical/og:url/og:image/JSON-LD）烤进
// revalidate=false 的永久快照，被 check-isr-routes.mjs 判红；按门禁提示
// 「给它 revalidate」补一份自愈周期即可。生产配了 NAVHUB_SITE_URL 时行为不变。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

export async function generateMetadata(): Promise<Metadata> {
  const title = '链接包'
  const description = '别人分享给你的站点清单快照：标题、备注与每站一句话用途，发出后内容不再更新。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，根 layout OG 无 url，
    // 分享卡缺 og:url。经工厂补齐同源 title/description + 自指 og:url；
    // robots noindex 不动、不写 canonical（noindex 页 canonical 是冲突
    // 信号，照 #909 /videos/player 口径）。
    ...(await pageShareMetadata({ url: '/pack', title, description })),
  }
}

// 链接包布局：透传子内容。
export default function LinkPackLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
