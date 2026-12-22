import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'

/** 数据主权页：私密且不应被索引 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '数据与隐私'
  const description = '导出或删除账号下的收藏、历史、画像与配置数据'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承根层通用卡
    // （og:url 缺失、og:title 为全站名），与本页不一致。经工厂补
    // 自指 og:url + 同源 title/description；robots noindex 不动、
    // 不写 canonical（照 #909/#914/#916/#918 口径）。
    ...(await pageShareMetadata({ url: '/me/data', title, description })),
  }
}

// 我的数据布局：透传子内容。
export default function MeDataLayout({ children }: { children: React.ReactNode }) {
  return children
}
