/**
 * 插件详情段布局：透传 children，不再渲染面包屑 / JSON-LD。
 *
 * 本 layout 同时包裹详情页与 `preview` 子路由，且拿不到子路由信息：
 * preview 是 noindex,nofollow 的作者/管理员通道，在这里无条件输出
 * BreadcrumbList + SoftwareApplication JSON-LD 会让未上架插件信息进
 * SSR 结构化数据，与 preview「未上架信息不外露」及 breadcrumbs.tsx
 * 「noindex 页 jsonLd={false}」口径冲突。chrome 已下移到详情页
 * page.tsx，按 probe.status === 'ok'（可收录态）门控；preview 因此
 * 零 JSON-LD，详情降级 noindex 壳也只留可见面包屑。
 */
export default function MarketplaceDetailLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return <>{children}</>
}
