import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'

/** 邮箱验证页标题（客户端组件，标题由本 layout 提供）。 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '邮箱验证'
  const description = '验证你的邮箱以激活账号'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，根 layout OG 无 url，
    // 分享卡缺 og:url。经工厂补齐同源 title/description + 自指 og:url；
    // robots noindex 不动、不写 canonical（noindex 页 canonical 是冲突
    // 信号，照 #909/#914 口径）。
    ...(await pageShareMetadata({ url: '/auth/verify-email', title, description })),
  }
}

/**
 * 邮箱验证页布局：直接渲染子内容。
 */
export default function VerifyEmailLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
