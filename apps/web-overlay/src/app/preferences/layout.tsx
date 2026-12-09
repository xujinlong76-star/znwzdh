import type { Metadata } from 'next'
import { AppUserCenterShell } from '@/components/user-center/user-center-shell'

/**
 * 标题层：`page.tsx` 是客户端组件（'use client'），无法导出 metadata，
 * 因此由这一层 server layout 提供。
 *
 * 标题只写页面名 —— 站点名由根 layout 的 title.template 统一追加。
 */
// 自愈周期（ISR 3600s）：本段页面是静态外壳（'use client'，数据都在客户端），
// 路由段配置由这层 server layout 承载。缺 NAVHUB_SITE_URL 的构建会把
// http://localhost:3000 兜底地址（canonical/og:url/og:image/JSON-LD）烤进
// revalidate=false 的永久快照，被 check-isr-routes.mjs 判红；按门禁提示
// 「给它 revalidate」补一份自愈周期即可。生产配了 NAVHUB_SITE_URL 时行为不变。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

export const metadata: Metadata = {
  title: '偏好设置',
  description: '外观、密度与推荐等个人偏好设置',
  robots: { index: false, follow: true },
}

// 偏好画像布局：透传子内容。
export default function PreferencesLayout({ children }: { children: React.ReactNode }) {
  // /preferences 共用用户中心壳层顶栏；页内原先自带的 <UserCenterNav /> 已移除。
  // 注：规格示例 B 的 headerExtra「已保存 ✓」依赖 saveState，
  // main 现有偏好页无该状态（见 page.tsx），故本页不传 headerExtra。
  return <AppUserCenterShell>{children}</AppUserCenterShell>
}
