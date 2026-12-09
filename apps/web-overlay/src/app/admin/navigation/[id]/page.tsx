import { redirect } from 'next/navigation'

/**
 * 旧入口兼容：`/admin/navigation/[id]` 历史上是一张子项表格，但它的「删除 / 编辑」
 * 都打向 `/api/navigation/[id]`——后端只认路径里的父分类 id，会把整个顶级分类删掉
 * 或覆写（P0-6，2026-12-08 扫描）。页内「管理条目 / 子分类」又指向不存在的路由。
 *
 * 正确入口是 `/admin/navigation/[id]/items`（NavigationCard 也用它），这里直接跳过去，
 * 让破坏性请求没有任何可达路径。
 */
export default async function LegacyNavigationCategoryPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  redirect(`/admin/navigation/${encodeURIComponent(id)}/items`)
}
