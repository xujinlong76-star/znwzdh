import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'

/**
 * `/me/workspaces` 的标题层。
 *
 * 页面本身是客户端组件（需要会话、本地存储与交互），不能导出 metadata；
 * 用同目录 layout 提供标题与描述，避免路由退化成只剩站点名。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '工作空间'
  const description = '个人与团队空间、成员角色与权限管理。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承根层通用卡
    // （og:url 缺失、og:title 为全站名），与本页不一致。经工厂补
    // 自指 og:url + 同源 title/description；robots noindex 不动、
    // 不写 canonical（照 #909/#914/#916/#918 口径）。
    ...(await pageShareMetadata({ url: '/me/workspaces', title, description })),
  }
}

// 工作空间布局：透传子内容。
export default function WorkspacesLayout({ children }: { children: React.ReactNode }) {
  return children
}
