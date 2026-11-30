import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { commitFile, getFileContent } from '@/lib/github'
import {
  countNavigationHrefs,
  evaluateNavigationRestore,
} from '@/lib/navigation-restore-guard'

export const runtime = 'nodejs'

export async function POST() {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return new Response(authCheck.error, { status: authCheck.status })
    }

    // 检查默认数据文件是否存在
    try {
      const defaultData = await getFileContent('src/navsphere/content/navigation-default.json')

      // 验证默认数据格式
      if (!defaultData || typeof defaultData !== 'object' || !(defaultData as { navigationItems?: unknown[] }).navigationItems) {
        return NextResponse.json(
          {
            error: 'Invalid default data format',
            details: 'navigation-default.json does not contain valid navigation data'
          },
          { status: 400 }
        )
      }

      // CS-P0-01 缩水守卫：恢复前比对条数。默认文件是出厂模板，当前文件是
      // 运营站表；默认站数 < 当前站数 × 90% 说明默认已陈旧失修，直接写回会
      // 把几百站抹回几十站（2026-11-30 实测 55 vs 392），必须拒绝并告警。
      // 与中枢写路径的 80% 保留率同族、更严一档（见 navigation-restore-guard）。
      const defaultCount = countNavigationHrefs(defaultData)
      let currentCount = 0
      let currentReadable = true
      try {
        const currentData = await getFileContent('src/navsphere/content/navigation.json')
        currentCount = countNavigationHrefs(currentData)
      } catch (currentError) {
        // 当前文件不可读（缺失/损坏）正是 restore 的恢复场景：无从比对时放行，
        // 只记警告；一旦当前文件可读且有内容，上面判据即生效。
        currentReadable = false
        console.warn(
          '[navigation/restore] 当前 navigation.json 不可读，按恢复场景放行（无法比对条数）:',
          (currentError as Error).message,
        )
      }
      if (currentReadable) {
        const verdict = evaluateNavigationRestore(currentCount, defaultCount)
        if (verdict) {
          console.error(
            `[navigation/restore] 拒绝恢复：默认 ${verdict.defaultCount} 站 < 当前 ${verdict.currentCount} 站的 90%（下限 ${verdict.minimumAllowed} 站），默认文件已陈旧，请先同步 navigation-default.json`,
          )
          return NextResponse.json(
            {
              error: 'navigation_restore_shrink_blocked',
              details:
                `Default navigation data (${verdict.defaultCount} sites) is stale: ` +
                `below 90% of current navigation (${verdict.currentCount} sites, minimum ${verdict.minimumAllowed}). ` +
                `Sync navigation-default.json before restoring.`,
              currentCount: verdict.currentCount,
              defaultCount: verdict.defaultCount,
              minimumAllowed: verdict.minimumAllowed,
            },
            { status: 409 },
          )
        }
      }

      // 将默认数据写入到navigation.json
      await commitFile(
        'src/navsphere/content/navigation.json',
        JSON.stringify(defaultData, null, 2),
        'Restore navigation data to default',
        authCheck.githubToken || undefined
      )

      return NextResponse.json(defaultData)
    } catch (fileError) {
      // 检查是否是文件不存在的错误
      if ((fileError as Error).message.includes('404') || (fileError as Error).message.includes('not found')) {
        return NextResponse.json(
          {
            error: 'Default data file not found',
            details: 'navigation-default.json file does not exist in the repository'
          },
          { status: 404 }
        )
      }
      throw fileError
    }
  } catch (error) {
    console.error('Failed to restore navigation data:', error)
    return NextResponse.json(
      {
        error: 'Failed to restore navigation data',
        details: (error as Error).message
      },
      { status: 500 }
    )
  }
}