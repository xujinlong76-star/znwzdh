import type { Metadata } from 'next'
import { pageShareMetadata } from '@/lib/seo/metadata'

/**
 * /compare 的共享布局。
 *
 * 对照页是客户端组件（要读 searchParams + 懒加载对照表），无法导出 metadata，
 * 因此由这一层 server layout 统一提供标题与 noindex（同款先例：
 * `app/auth/layout.tsx`）。
 *
 * 索引口径（U-7 公开化后对齐，战略轮次44 / #844）：匿名即可公开对比，
 * 但对比内容由 `?siteIds=` 参数组合决定，组合无穷且随数据变化，
 * 因此仍 `noindex`、不进 sitemap；`follow` 保留——分享出去的对比
 * 链接里的 /site 详情内链仍应被爬（与 /search 同口径）。旧口径
 * `noindex, nofollow` +「我收藏的…我的备注」是去门槛前的私人时代
 * 残留：备注/迁移只在 favorites 模式渲染，不进公开元数据。
 * canonical 收敛到裸 `/compare`，不让参数变体分裂抓取预算（同 /search）。
 */
// 自愈周期（ISR 3600s）：本段页面是静态外壳（'use client'，数据都在客户端），
// 路由段配置由这层 server layout 承载。缺 NAVHUB_SITE_URL 的构建会把
// http://localhost:3000 兜底地址（canonical/og:url/og:image/JSON-LD）烤进
// revalidate=false 的永久快照，被 check-isr-routes.mjs 判红；按门禁提示
// 「给它 revalidate」补一份自愈周期即可。生产配了 NAVHUB_SITE_URL 时行为不变。
// Cache Components：段级 revalidate 已移除，缓存分档由数据层承担（hubGet Data Cache / use cache）。

export async function generateMetadata(): Promise<Metadata> {
  const title = '横向对比'
  const description =
    '并排对照 2–4 个 AI 工具与网站：免费额度、国内可用、商用、中文支持与水印等核验字段逐格对照，缺失写“暂无”，不排名、不打分。'
  return {
    title,
    description,
    robots: { index: false, follow: true },
    alternates: { canonical: '/compare' },
    // 分享卡经工厂产出 og:url/og:title（此前整块继承根布局，og:url 缺失、
    // og:title 落全站口径；同族 noindex 页已逐页补齐，唯本页漏网，#844）。
    ...(await pageShareMetadata({
      url: '/compare',
      title,
      description,
    })),
  }
}

/**
 * 对比页布局：直接渲染子内容。
 */
export default function CompareLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
