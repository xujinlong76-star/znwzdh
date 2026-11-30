import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { getFileContent } from '@/lib/github'
import {
  countNavigationCategories,
  countNavigationHrefs,
  evaluateNavigationRestore,
  NAVIGATION_RESTORE_KEEP_RATIO,
} from '@/lib/navigation-restore-guard'

export const runtime = 'nodejs'

export async function GET() {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return new Response(authCheck.error, { status: authCheck.status })
    }

    try {
      const defaultData = await getFileContent('src/navsphere/content/navigation-default.json')

      // 验证文件格式
      const isValid = defaultData &&
        typeof defaultData === 'object' &&
        Array.isArray((defaultData as { navigationItems?: unknown[] }).navigationItems)

      // CS-P0-01：只验“是数组”拦不住陈旧默认（55 站 vs 392 站）。
      // 一并上报条数口径：默认站数、当前站数、下限、以及此次恢复是否会被拦下，
      // 让管理端在点“恢复”之前就看见默认已过期。
      const hrefCount = isValid ? countNavigationHrefs(defaultData) : 0
      const categoryCount = isValid ? countNavigationCategories(defaultData) : 0
      let currentHrefCount = 0
      try {
        const currentData = await getFileContent('src/navsphere/content/navigation.json')
        currentHrefCount = countNavigationHrefs(currentData)
      } catch {
        currentHrefCount = 0
      }
      const verdict = evaluateNavigationRestore(currentHrefCount, hrefCount)

      return NextResponse.json({
        exists: true,
        valid: isValid,
        itemCount: isValid ? (defaultData as { navigationItems: unknown[] }).navigationItems.length : 0,
        hrefCount,
        categoryCount,
        currentHrefCount,
        keepRatio: NAVIGATION_RESTORE_KEEP_RATIO,
        minimumAllowed: verdict?.minimumAllowed ?? null,
        restoreBlocked: verdict !== null,
        ...(verdict ? { currentCount: verdict.currentCount, defaultCount: verdict.defaultCount } : {}),
      })
    } catch (error) {
      // 文件不存在
      if ((error as Error).message.includes('404') || (error as Error).message.includes('not found')) {
        return NextResponse.json({
          exists: false,
          valid: false,
          itemCount: 0,
          hrefCount: 0,
          categoryCount: 0,
          currentHrefCount: 0,
          keepRatio: NAVIGATION_RESTORE_KEEP_RATIO,
          minimumAllowed: null,
          restoreBlocked: false,
        })
      }
      throw error
    }
  } catch (error) {
    console.error('Failed to check default file:', error)
    return NextResponse.json(
      {
        error: 'Failed to check default file',
        details: (error as Error).message
      },
      { status: 500 }
    )
  }
}