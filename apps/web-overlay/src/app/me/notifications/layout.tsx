import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'

/** 通知是私密页面：不进索引，标题独立于父级用户中心 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '通知'
  const description = '同步失败、备份提醒等站内消息，只发给登录用户自己的身份。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承根层通用卡
    // （og:url 缺失、og:title 为全站名），与本页不一致。经工厂补
    // 自指 og:url + 同源 title/description；robots noindex 不动、
    // 不写 canonical（照 #909/#914/#916/#918 口径）。
    ...(await pageShareMetadata({ url: '/me/notifications', title, description })),
  }
}

// 通知中心布局：透传子内容。
export default function NotificationsLayout({ children }: { children: React.ReactNode }) {
  return children
}
