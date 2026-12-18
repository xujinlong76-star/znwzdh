import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { AppUserCenterShell } from '@/components/user-center/user-center-shell'
import { AccountView } from './account-view'

/**
 * 用户中心「账号与身份」。
 * `/me/layout.tsx` 已为整棵 `/me/*` 声明 noindex，这里只补标题。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '账号与身份 · 用户中心'
  const description = '展示资料、身份来源、匿名数据合并结果与账户数据自检。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承根层通用卡
    // （og:url 缺失、og:title 为全站名），与本页不一致。经工厂补
    // 自指 og:url + 同源 title/description；robots noindex 不动、
    // 不写 canonical（照 #909/#914/#916/#918 口径）。
    ...(await pageShareMetadata({ url: '/me/account', title, description })),
  }
}

// 账户页：渲染账户视图。
export default function MeAccountPage() {
  return (
    <AppUserCenterShell>
      <AccountView />
    </AppUserCenterShell>
  )
}
