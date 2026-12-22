import type { Metadata } from 'next'
import { loadBrandName, pageShareMetadata } from '@/lib/seo/metadata'
import { MeLayoutChrome } from '@/components/user-center/me-layout-chrome'

/**
 * 用户中心是私密页面：不进搜索索引，但保留 follow（页面内的公开链接仍可爬）。
 *
 * 布局（美化批次）：子导航 sticky 吸顶——历史/数据这类长页面滚动时入口常驻；
 * 吸顶层用「实底渐隐」背景 + 下缘留白，内容从导航下方滑过时不会从缝隙里透出。
 */
// 自愈周期（ISR 3600s）：本页是静态外壳（数据都在客户端）。缺 NAVHUB_SITE_URL 的
// 构建会把 http://localhost:3000 兜底地址（canonical/og:url/og:image/JSON-LD）烤进
// revalidate=false 的永久快照，被 check-isr-routes.mjs 判红；按门禁提示「给它 revalidate」
// 补一份自愈周期即可。生产配置了 NAVHUB_SITE_URL 时地址本就正确，行为不变。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

export async function generateMetadata(): Promise<Metadata> {
  // title 用 { default, template } 而不是裸字符串：根 layout 的
  // title.template 向孙级传递时会被中间层字符串 title 截断
  // （collections/layout 头注释有 2026-10-21 实测），裸字符串会让
  // /me/* 子页全部拿不到品牌后缀。品牌名经 loadBrandName 同源取数。
  const brand = await loadBrandName()
  return {
    title: { default: '用户中心', template: '%s - ' + brand },
    description: '账号、收藏、搜索历史、个性化偏好与数据管理',
    robots: { index: false, follow: true },
    // 分享卡 og:url 自指（#920）；noindex 页不写 canonical。
    ...(await pageShareMetadata({ url: '/me', title: '用户中心', description: '账号、收藏、搜索历史、个性化偏好与数据管理' })),
  }
}

// 用户中心布局：顶部粘性子导航 + 子页面内容。
export default function MeLayout({ children }: { children: React.ReactNode }) {
  // 顶栏分流见 MeLayoutChrome：已接入 UserCenterShell 的一级页面
  // （概览、扩展、安全）由页面自带壳层，其余 /me/* 子路由仍走旧版导航。
  return <MeLayoutChrome>{children}</MeLayoutChrome>
}
