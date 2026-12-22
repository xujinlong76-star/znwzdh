import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'

// 自愈周期（ISR 3600s）：本段页面是静态外壳（'use client'，数据都在客户端），
// 路由段配置由这层 server layout 承载。缺 NAVHUB_SITE_URL 的构建会把
// http://localhost:3000 兜底地址（canonical/og:url/og:image/JSON-LD）烤进
// revalidate=false 的永久快照，被 check-isr-routes.mjs 判红；按门禁提示
// 「给它 revalidate」补一份自愈周期即可。生产配了 NAVHUB_SITE_URL 时行为不变。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

export async function generateMetadata(): Promise<Metadata> {
  const title = '投稿发布插件'
  const description = '向社区投稿发布声明式网址包、工作台预设与配色主题'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承父层
    // /marketplace 的 OG（og:url/og:title 都是父页），与本页不一致。
    // 经工厂补自指 og:url + 同源 title/description；robots noindex
    // 不动、不写 canonical（照 #909/#914/#916 口径）。
    ...(await pageShareMetadata({ url: '/marketplace/publish', title, description })),
  }
}

// 插件发布布局：透传子内容。
export default function MarketplacePublishLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
