import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { AppUserCenterShell } from '@/components/user-center/user-center-shell'
import { MePluginsView } from './me-plugins-view'

/**
 * 用户中心「插件中心」。
 * `/me/layout.tsx` 已为整棵 `/me/*` 声明 noindex，这里只补标题。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '插件中心 · 用户中心'
  const description = '已安装插件、我发布的插件、星标与投稿入口。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承根层通用卡
    // （og:url 缺失、og:title 为全站名），与本页不一致。经工厂补
    // 自指 og:url + 同源 title/description；robots noindex 不动、
    // 不写 canonical（照 #909/#914/#916/#918 口径）。
    ...(await pageShareMetadata({ url: '/me/plugins', title, description })),
  }
}

// 我的插件页：渲染插件概览视图。
export default function MePluginsPage() {
  return (
    <AppUserCenterShell>
      <MePluginsView />
    </AppUserCenterShell>
  )
}
