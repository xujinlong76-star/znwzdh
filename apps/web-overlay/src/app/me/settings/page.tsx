import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'
import { AppUserCenterShell } from '@/components/user-center/user-center-shell'
import { MeSettingsViewLazy } from './me-settings-view-lazy'

/**
 * 用户中心「设置」。
 *
 * 页面本身是客户端岛（身份与偏好都在浏览器侧读取）；`/me/layout.tsx` 已为整棵
 * `/me/*` 声明 noindex，因此这里只补标题。
 */
export async function generateMetadata(): Promise<Metadata> {
  const title = '设置 · 用户中心'
  const description = '默认搜索引擎、卡片密度、主题外观、0-RTT、快捷键、历史保留与遥测开关，及个性化画像与 AI 配置。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    // 分享卡（#844）：此前无 openGraph/twitter，整块继承根层通用卡
    // （og:url 缺失、og:title 为全站名），与本页不一致。经工厂补
    // 自指 og:url + 同源 title/description；robots noindex 不动、
    // 不写 canonical（照 #909/#914/#916/#918 口径）。
    ...(await pageShareMetadata({ url: '/me/settings', title, description })),
  }
}

// 设置页：渲染设置视图（懒加载）。
// 2026-12-11 双设置面合并后本页是一级导航「偏好与 AI」的落点，与概览/扩展/安全
// 同款接入 UserCenterShell（顶栏由壳层接管，MeLayoutChrome 据 SHELL_OWNED_KEYS 分流）。
export default function MeSettingsPage() {
  return (
    <AppUserCenterShell>
      <MeSettingsViewLazy />
    </AppUserCenterShell>
  )
}
