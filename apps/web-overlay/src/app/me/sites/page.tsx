import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { CustomSitesView } from '@/components/user-center/custom-sites-view'

/**
 * 用户中心「我的站点」：用户自己添加的网址，服务端按账号保存、跨设备同步。
 * 与收藏的区别写在页面文案里：收藏是目录内站点的仓库，这里是自己的网址。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '我的站点 · 用户中心'
  const description = '添加并管理你自己的常用网址，登录后跨设备同步。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承根层通用卡
    // （og:url 缺失、og:title 为全站名），与本页不一致。经工厂补
    // 自指 og:url + 同源 title/description；robots noindex 不动、
    // 不写 canonical（照 #909/#914/#916/#918 口径）。
    ...(await pageShareMetadata({ url: '/me/sites', title, description })),
  }
}

// 我的站点页：渲染自定义站点视图。
export default function MeSitesPage() {
  return <CustomSitesView />
}
