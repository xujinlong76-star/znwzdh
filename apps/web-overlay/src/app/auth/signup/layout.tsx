import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'

/**
 * 注册页标题。
 *
 * 页面本身是客户端组件（需要交互与 fetch），无法导出 metadata，
 * 因此由这一层 seexport async function generateMetadata(): Promise<Metadata> {
  const title = '注册账号'
  const description = '创建账号，注册后即可云端同步收藏'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，根 layout OG 无 url，
    // 分享卡缺 og:url。经工厂补齐同源 title/description + 自指 og:url；
    // robots noindex 不动、不写 canonical（noindex 页 canonical 是冲突
    // 信号，照 #909/#914 口径）。
    ...(await pageShareMetadata({ url: '/auth/signup', title, description })),
  }
}后即可云端同步收藏',
  robots: { index: false, follow: true },
}

/**
 * 注册页布局：直接渲染子内容。
 */
export default function SignUpLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
