import type { Metadata } from 'next'
import { loadBrandName, pageShareMetadata } from '@/lib/seo/metadata'
import { AppUserCenterShell } from '@/components/user-center/user-center-shell'

/**
 * 标题层：`page.tsx` 是客户端组件（'use client'），无法导出 metadata，
 * 因此由这一层 server layout 提供。
 *
 * 标题模板在本层自带品牌后缀：根 layout 的 title.template 向孙级
 * 传递时会被中间层字符串 title 截断（collections/layout 头注释有
 * 2026-10-21 实测），指望根模板追加会让子页只剩光杆标题。
 */
// 自愈周期（ISR 3600s）：本页是静态外壳（数据都在客户端）。缺 NAVHUB_SITE_URL 的
// 构建会把 http://localhost:3000 兜底地址（canonical/og:url/og:image/JSON-LD）烤进
// revalidate=false 的永久快照，被 check-isr-routes.mjs 判红；按门禁提示「给它 revalidate」
// 补一份自愈周期即可。生产配置了 NAVHUB_SITE_URL 时地址本就正确，行为不变。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

export async function generateMetadata(): Promise<Metadata> {
  const brand = await loadBrandName()
  return {
    // 子页标题较泛（已移出/好久没打开/收藏回收站），模板补区名+品牌。
    title: { default: '我的收藏', template: '%s · 我的收藏 - ' + brand },
    description: '你收藏的站点',
    robots: { index: false, follow: true },
    // 分享卡 og:url 自指（#917）；noindex 页不写 canonical。文案静态通用，不回显收藏内容。
    ...(await pageShareMetadata({ url: '/favorites', title: '我的收藏', description: '你收藏的站点' })),
  }
}

/**
 * 收藏区布局：直接渲染子内容。
 */
export default function FavoritesLayout({ children }: { children: React.ReactNode }) {
  // /favorites 及其子路由（shelved/stale/trash）共用同一壳层顶栏：
  // 各页内原先自带的 <UserCenterNav /> 已随接入移除，见各 page.tsx。
  return (
    <AppUserCenterShell>
      {/* 不在此补 h1：各子页可见 h1 均 SSR 进首字节（2026-12-27 公网复测），
          layout 再补 sr-only h1 会让 /favorites 及 shelved/stale/trash 全成双 h1。 */}
      {children}
    </AppUserCenterShell>
  )
}
