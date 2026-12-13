import { NextResponse } from 'next/server'
import { getFileContent } from '@/lib/github'
import { createRequestRateLimiter } from '@/lib/stream-budget'

// 2026-11-07 九维评审环境修复：本路由经 @/lib/github → @/lib/auth 引入 node:crypto，
// Next 16.4.2 的 Edge Runtime 不支持（Native module not found）；Next 16 已废弃 Edge，
// 官方建议改用 nodejs runtime。本路由只读 JSON，切到 nodejs 行为不变。
// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。

const SITE_PATH = 'src/navsphere/content/site.json'

/** 公共只读入口的请求闸门（按调用方 + 进程总量双闸）。 */
const allowSite = createRequestRateLimiter({
  perMinute: 120,
  globalPerMinute: 1200,
  envPrefix: 'NAVHUB_API_HOME_SITE',
})

/**
 * GET /api/home/site：返回站点配置（仓库 site.json）。
 */
export async function GET(request: Request) {
  if (!allowSite(request)) {
    return NextResponse.json(
      { error: '站点配置请求过于频繁，请稍后再试' },
      { status: 429, headers: { 'retry-after': '60', 'cache-control': 'no-store' } },
    )
  }
  try {
    const data = await getFileContent(SITE_PATH)
    return NextResponse.json(data)
  } catch (error) {
    console.error('Error in site API:', error)
    return NextResponse.json(
      { error: '获取站点数据失败' },
      { status: 500 }
    )
  }
}
