import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'

/**
 * 我的批注是私密页面：不进索引，标题独立于父级用户中心。
 * 页面本身是客户端组件（读本机 localStorage 批注），不能导出 metadata，
 * 用同目录 layout 提供。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '我的批注'
  const description = '在收藏标题与简介上划过的线、写下的批注，按收藏聚合，可搜索、可导出'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承根层通用卡
    // （og:url 缺失、og:title 为全站名），与本页不一致。经工厂补
    // 自指 og:url + 同源 title/description；robots noindex 不动、
    // 不写 canonical（照 #909/#914/#916/#918 口径）。
    ...(await pageShareMetadata({ url: '/me/annotations', title, description })),
  }
}

// 我的批注布局：透传子内容。
export default function MyAnnotationsLayout({ children }: { children: React.ReactNode }) {
  return children
}
