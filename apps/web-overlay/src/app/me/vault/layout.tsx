import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'

/**
 * `/me/vault` 的标题层。
 *
 * 页面是客户端组件（需要读本机身份与云端密文状态），用同目录 layout 提供 metadata。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '云端金库'
  const description = 'E2EE 金库的密文状态、迁移备份与删除。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承根层通用卡
    // （og:url 缺失、og:title 为全站名），与本页不一致。经工厂补
    // 自指 og:url + 同源 title/description；robots noindex 不动、
    // 不写 canonical（照 #909/#914/#916/#918 口径）。
    ...(await pageShareMetadata({ url: '/me/vault', title, description })),
  }
}

// 金库布局：透传子内容。
export default function VaultLayout({ children }: { children: React.ReactNode }) {
  return children
}
