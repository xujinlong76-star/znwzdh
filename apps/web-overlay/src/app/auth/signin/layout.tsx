import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'

/**
 * 标题层：`page.tsx` 是客户端组件（'use client'），无法导出 metadata，
 * 因此由这一层 server layout 提供。
 *export async function generateMetadata(): Promise<Metadata> {
  const title = '登录'
  const description = '登录账号，收藏与偏好随账号同步。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，根 layout OG 无 url，
    // 分享卡缺 og:url。经工厂补齐同源 title/description + 自指 og:url；
    // robots noindex 不动、不写 canonical（noindex 页 canonical 是冲突
    // 信号，照 #909/#914 口径）。
    ...(await pageShareMetadata({ url: '/auth/signin', title, description })),
  }
}与偏好随账号同步。',
  robots: { index: false, follow: true },
}

/**
 * 登录页布局：直接渲染子内容。
 */
export default function SignInLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
