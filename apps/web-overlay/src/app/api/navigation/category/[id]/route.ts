import { NextResponse } from 'next/server'
import { loadNavigationCategoryById } from '@/lib/navigation-catalog-read'
import { filterNavigationData, processNavigationData } from '@/lib/data-loader'

// U-36 配套：只经分片单读某分类，绝不读整包 navigation.json。
// Next 16 已废弃 Edge，@/lib/github → @/lib/auth 引入 node:crypto，故用 nodejs。
// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

const CACHE_HEADERS = {
  'Content-Type': 'application/json',
  'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600',
}
const NO_STORE = {
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
}

/**
 * GET /api/navigation/category/[id]：返回单个分类分片（过滤投影后）。
 * 带 5 分钟缓存；不存在返回 404。
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  const hit = await loadNavigationCategoryById(id)

  // 分片缺失 / 版本撕裂 / 不存在 id 一律 404，不用空分类冒充（空分区会被用户读成「没有站」）。
  if (!hit) {
    return NextResponse.json(
      { error: '分类分片不可用或分类不存在', categoryId: id },
      { status: 404, headers: NO_STORE },
    )
  }

  // 与首页 getData() 同一条 data-loader 投影链：processNavigationData + filterNavigationData，
  // 保证客户端拿到的对象与 SSR 树里同 id 分类逐字段等值。
  const projected = filterNavigationData(
    processNavigationData({ navigationItems: [hit.category] } as never),
  )
  const category = projected.navigationItems[0]
  if (!category) {
    return NextResponse.json(
      { error: '分类投影后为空', categoryId: id },
      { status: 404, headers: NO_STORE },
    )
  }

  return NextResponse.json(
    { category, sourceVersion: hit.sourceVersion },
    { headers: CACHE_HEADERS },
  )
}
