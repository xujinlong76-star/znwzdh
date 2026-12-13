import { NextResponse } from 'next/server'
import { getFileContent } from '@/lib/github'
import { loadNavigationCatalog, loadNavigationCategoryById } from '@/lib/navigation-catalog-read'
import { filterNavigationData, processNavigationData } from '@/lib/data-loader'
import { createRequestRateLimiter } from '@/lib/stream-budget'
import type { NavigationItemRaw } from '@/types/navigation'

// 2026-11-07 九维评审环境修复：本路由经 @/lib/github → @/lib/auth 引入 node:crypto，
// Next 16.4.2 的 Edge Runtime 不支持（Native module not found）；Next 16 已废弃 Edge，
// 官方建议改用 nodejs runtime。本路由只读 JSON，切到 nodejs 行为不变。
// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

const NAVIGATION_PATH = 'src/navsphere/content/navigation.json'
const JSON_HEADERS = { 'Content-Type': 'application/json' } as const

/**
 * 公共只读入口的请求闸门（按调用方 + 进程总量双闸）。
 * 额度比其它只读口宽：首页多个组件（生态图谱 / 影院 / 收藏）都会打这条，
 * 整包读还带目录解析开销，洪峰要挡但不能挡掉正常浏览。
 */
const allowNavigation = createRequestRateLimiter({
  perMinute: 300,
  globalPerMinute: 3000,
  envPrefix: 'NAVHUB_API_HOME_NAV',
})

/**
 * GET /api/home/navigation：返回首页导航数据（仓库 navigation.json）。
 * 无参 = 整包（5 分钟 CDN 缓存）；?category=<id> = 单分类分片按需取数。
 */
export async function GET(request: Request) {
  if (!allowNavigation(request)) {
    return NextResponse.json(
      { error: '导航数据请求过于频繁，请稍后再试' },
      { status: 429, headers: { ...JSON_HEADERS, 'retry-after': '60', 'cache-control': 'no-store' } },
    )
  }
  const { searchParams } = new URL(request.url)
  const categoryId = searchParams.get('category')

  // 单分类按需取数（首页 flight 分片，2026-11-26 perf/flight-shard-1126）：
  // 只返回该分类经首页同一套处理（process + filter）后的形态，与首页
  // navigationData.navigationItems 里的条目逐字等值；不存在返回 404。
  // 优先读 U-36 单分类分片（只读该分类的片，不碰整包）；分片不可用
  //（doc 模式 / 索引缺失 / 版本撕裂）时回落整包读再取该分类。
  if (categoryId) {
    try {
      let raw = (await loadNavigationCategoryById(categoryId))?.category ?? null
      if (!raw) {
        const whole = await loadNavigationCatalog()
        raw = whole.data.navigationItems.find((c) => c.id === categoryId) ?? null
      }
      if (!raw) {
        return NextResponse.json(
          { error: '分类不存在' },
          { status: 404, headers: JSON_HEADERS },
        )
      }
      const processed = filterNavigationData(
        // 目录读（分片/整包）返回的是原始 JSON，只是类型上标成 NavigationData；
        // processNavigationData 是 raw→processed 的转换步，对已处理条目亦幂等
        //（health/hubId 的剥离与透传逻辑重复执行结果不变），故在此按 Raw 传入。
        processNavigationData({ navigationItems: [raw as NavigationItemRaw] }),
      )
      const category = processed.navigationItems[0]
      if (!category) {
        return NextResponse.json(
          { error: '分类不存在' },
          { status: 404, headers: JSON_HEADERS },
        )
      }
      return NextResponse.json(
        { category },
        {
          headers: {
            'Cache-Control': 's-maxage=60, stale-while-revalidate',
            ...JSON_HEADERS,
          },
        },
      )
    } catch (error) {
      console.error('Error in navigation category API:', error)
      return NextResponse.json(
        { error: '获取分类数据失败' },
        { status: 500, headers: JSON_HEADERS },
      )
    }
  }

  const startedAt = performance.now()
  try {
    const data = await getFileContent(NAVIGATION_PATH)
    const dur = Math.round((performance.now() - startedAt) * 10) / 10
    return NextResponse.json(data, {
      headers: {
        'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600',
        'Content-Type': 'application/json',
        'Server-Timing': `nav;dur=${dur}`,
      },
    })
  } catch (error) {
    console.error('Error in navigation API:', error)
    return NextResponse.json(
      { error: '获取导航数据失败' },
      {
        status: 500,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
        },
      },
    )
  }
}
