import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { getFileContentWithStatus } from '@/lib/github'
import { videoMetricsSnapshot } from '@/lib/video-harvest-metrics'
import {
  runPolicyHarvest,
  clampPositiveInt,
  sanitizePlatforms,
} from '@/lib/video-harvest-service'
import { HarvestBusyError } from '@/lib/video-task-queue'
import { readReplacementHistory } from '@/lib/video-library-store'
import { VideoShrinkBlockedError } from '@/lib/video-harvester'
import type { NavigationData, NavigationSubItem } from '@/types/navigation'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

const VIDEOS_FILE_PATH = 'src/navsphere/content/videos.json'

/**
 * GET /api/videos/harvest：返回视频采集总览（各分类策略与运行计数）。
 * probe=1 时只返回管理员身份布尔值；须管理员身份。
 */
export async function GET(request: Request) {
  try {
    /**
     * 探针模式（2026-12-01）：/videos 是 ISR 页，页头「采集最新技术视频」按钮
     * 只能客户端判断管理员身份。原实现直接 GET 本路由，非管理员拿 401——
     * 语义对，但每个访客 DevTools 都会留一条红色 401（实测四视口一致），
     * 看起来像坏接口。probe=1 时永远回 200 + { admin }，鉴权口径不变：
     * 仍走同一个 verifyAdminSession，只是把「不是管理员」表达成 200 的布尔值。
     */
    const probe = new URL(request.url).searchParams.get('probe') === '1'
    // 概览含各分类的采集策略（keywords / maxItems）与运行期计数，属运营数据
    const authCheck = await verifyAdminSession()
    if (probe) {
      return NextResponse.json(
        { admin: authCheck.ok === true },
        { status: 200, headers: { 'cache-control': 'no-store, must-revalidate' } },
      )
    }
    if (!authCheck.ok) {
      return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
    }

    // 概览读数与「数据新鲜度」必须一起返回：degraded=true 说明这份统计来自
    // 进程内/数据缓存（中枢抖动时的兜底），运维不能拿它当实时数据做决策。
    const overview = await getFileContentWithStatus<NavigationData>(VIDEOS_FILE_PATH)
    const rawData = overview.data
    if (!rawData || !rawData.navigationItems) {
      return NextResponse.json(
        {
          success: false,
          error: '读取视频库失败：视频数据为空或格式不正确',
          retryable: true,
        },
        { status: 503 },
      )
    }

    const data = rawData
    const categories = data.navigationItems || []

    let totalVideos = 0
    let autoHarvestCategories = 0
    let totalScore = 0
    let scoreCount = 0
    let outdatedCount = 0
    const platformCounts: Record<string, number> = {}

    const categoryStats = categories.map(cat => {
      const directItems = cat.items || []
      const subItems = (cat.subCategories || []).flatMap(sub => sub.items || [])
      const items: NavigationSubItem[] = [...directItems, ...subItems]

      totalVideos += items.length
      if (cat.harvestPolicy?.enabled) {
        autoHarvestCategories++
      }

      for (const item of items) {
        // 缺分就是 0 分（2026-11-13 去垫高：旧 ?? 75 把无分视频算成「良好」，抬高平均分）。
        const sc = item.videoConfig?.freshnessScore ?? 0
        totalScore += sc
        scoreCount++
        if (sc < 50) {
          outdatedCount++
        }
        const platform = item.videoConfig?.type || 'unknown'
        Object.defineProperty(platformCounts, platform, {
          value: (Object.hasOwn(platformCounts, platform) ? platformCounts[platform]! : 0) + 1,
          enumerable: true,
          writable: true,
          configurable: true,
        })
      }

      return {
        id: cat.id,
        title: cat.title,
        enabled: cat.enabled,
        videoCount: items.length,
        subCategoriesCount: (cat.subCategories || []).length,
        harvestPolicy: cat.harvestPolicy,
        // 空集均分无意义：返回 null 由展示层显 —，不编造满分 100
        averageScore: items.length > 0
          ? Math.round(items.reduce((sum, it) => sum + (it.videoConfig?.freshnessScore ?? 0), 0) / items.length)
          : null
      }
    })

    return NextResponse.json({
      totalVideos,
      autoHarvestCategories,
      averageFreshness: scoreCount > 0 ? Math.round(totalScore / scoreCount) : null,
      outdatedCount,
      platformCounts,
      // 与历史弹窗同源（独立权威历史文件合并计数）：内联 replacementHistory
      // 有 100 条上限截断，徽标 17 与弹窗 52 不一致就是两处口径不同
      historyCount: (await readReplacementHistory()).length,
      categories: categoryStats,
      runtime: videoMetricsSnapshot(),
      /**
       * 这份统计来自哪一层：`fresh`（直连中枢）/ `cached`（进程内或 Data Cache）。
       * 降级时必须让调用方看见 —— 否则「缓存里的旧数字」和「实时数字」长得一模一样，
       * 运维会拿一份过时数据做决策。
       */
      dataSource: overview.degraded ? 'cached' : 'fresh',
    })
  } catch (error) {
    // 错误细节只进服务端日志；客户端拿通用文案（内部异常信息不外泄）
    console.error('Failed to get harvest overview:', error)
    return NextResponse.json(
      {
        error: '获取视频采集概览失败'
      },
      { status: 500 }
    )
  }
}

/**
 * POST /api/videos/harvest：同步执行一次策略采集与轮换。
 * 须管理员身份，忙碌时返回 409。
 */
export async function POST(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return NextResponse.json({ success: false, error: authCheck.error, message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作' }, { status: authCheck.status })
    }

    // 空 body/坏 JSON 不得与合法 {} 同待遇真跑全分类采集：解析失败或非对象回 400。
    const parsed: unknown = await request.json().catch(() => null)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ success: false, error: '请求体必须是 JSON 对象' }, { status: 400 })
    }
    const body = parsed as Record<string, any>
    const { dryRun = false, categoryId, forceKeywords, platforms, limitPerKeyword } = body

    /**
     * 互斥、指标与跨实例租约统一由服务层负责（与异步任务入口、cron 完全同一套）。
     *
     * 此前本端点自己拿进程内锁、cron 却完全不取锁——两个入口行为不一致，
     * cron 与手动任务可以并行跑两轮全量采集。现在三入口共用 `runPolicyHarvest`。
     *
     * TTL 给到 10 分钟：12 个分类 × 25s 预算的最坏情况是 300s，默认 5 分钟会
     * 在任务跑完前过期，互斥就失效了。
     */
    try {
      const report = await runPolicyHarvest({
        scope: 'harvest_sync',
        dryRun,
        categoryId,
        forceKeywords,
        platforms: sanitizePlatforms(platforms),
        // 钳制：每关键词条数接受任意大数字会打穿上游与时间预算（1..10）
        limitPerKeyword: clampPositiveInt(limitPerKeyword, 2, 10),
        accessToken: authCheck.githubToken || undefined
      })

      return NextResponse.json({ success: true, report })
    } catch (err) {
      if (err instanceof HarvestBusyError) {
        return NextResponse.json(
          {
            success: false,
            error: 'harvest_in_progress',
            message: err.message,
            retryable: true,
          },
          { status: 409 }
        )
      }
      throw err
    }
  } catch (error) {
    // 缩水保护拦截是给管理员的明确操作指引（带 expectedCount），如实透传；
    // 其余内部错误只进日志，客户端拿通用文案。
    if (error instanceof VideoShrinkBlockedError) {
      return NextResponse.json(
        {
          success: false,
          error: 'video_shrink_blocked',
          message: error.message,
        },
        { status: 409 }
      )
    }
    console.error('Failed to run video harvest and rotation:', error)
    // R30：5xx 一律只回通用文案 + requestId；err.message 只进服务端日志。
    // 409 分支（harvest_in_progress / video_shrink_blocked）不在此列：
    // 那是给管理员的明确操作指引（带 expectedCount），且非 5xx。
    return NextResponse.json(
      {
        success: false,
        error: '自动采集与轮换执行失败',
        requestId: globalThis.crypto.randomUUID(),
      },
      { status: 500 }
    )
  }
}
