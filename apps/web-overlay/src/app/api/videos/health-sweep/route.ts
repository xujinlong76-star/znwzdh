import { NextResponse } from 'next/server'
import { verifyAdminSession } from '@/lib/auth'
import { videoMetricsSnapshot } from '@/lib/video-harvest-metrics'
import { hydrateVideoMetrics, readHealthSweepCheckpoint } from '@/lib/video-metrics-store'
import {
  getHealthSweepRunStatus,
  runHealthSweepPage,
  runHealthSweepToCompletion,
} from '@/lib/video-health-sweep-service'
import {
  getVideoHealthSchedulerStatus,
  readVideoHealthScheduleConfig,
} from '@/lib/video-health-scheduler'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

/**
 * 视频健康巡检的管理端入口（管理员会话鉴权，不是 CRON_SECRET——
 * 浏览器里不能放 cron 密钥）。
 *
 * - GET：巡检状态总览——调度器（是否启动/间隔/下次运行/上次结果）、
 *   断点检查点（本轮扫到哪、是否已完成）、运行期累计、本轮生效配置、
 *   上次失败原因（lastError，持久化指标）。只读，不触发巡检。
 * - POST：手动触发。默认 `full: true`（循环扫页直到全库完成或 `maxRunMs`
 *   预算到点）；`full: false` 只扫一页。不带 `cursor` 时自动从检查点断点
 *   续扫。已有巡检在跑时返回 409（单飞互斥），不排队、不静默丢弃。
 *   管理端逐页驱动（full:false 循环）是推荐路径：单请求全量会被反向
 *   代理超时截成 HTML 错误页（2026-12-12 实测卡死 100/6063）。
 *
 * 整段 try/catch 只回 JSON：鉴权/读检查点抛错也不许冒泡成 HTML 500，
 * 否则客户端 res.json() 抛 Unexpected token '<' 且无从定位。
 */

function clampInt(raw: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(raw) ? Math.min(max, Math.max(min, Math.floor(raw))) : fallback
}

function jsonError(error: string, status: number, extra?: Record<string, unknown>) {
  return NextResponse.json({ success: false, error, ...extra }, { status })
}

// SweepReport.updatedData 是整库文档，只供服务层内部算补丁；回给浏览器会让
// 每页巡检响应膨胀到 MB 级，逐页驱动时反复解析整库。接口只回摘要字段。
function publicSweepReport<T extends { updatedData?: unknown }>(report: T): Omit<T, 'updatedData'> {
  const { updatedData: _updatedData, ...rest } = report
  return rest
}

/**
 * GET /api/videos/health-sweep：返回健康巡检调度器状态、断点与指标。
 * 须管理员身份。**任何异常都回 JSON**。
 */
export async function GET() {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return jsonError(authCheck.error, authCheck.status, {
        message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作',
      })
    }

    await hydrateVideoMetrics().catch(() => { /* 指标 hydrate 失败不挡状态读取 */ })
    const checkpoint = await readHealthSweepCheckpoint()
    const snapshot = videoMetricsSnapshot()
    return NextResponse.json({
      success: true,
      scheduler: getVideoHealthSchedulerStatus(),
      run: getHealthSweepRunStatus(),
      checkpoint,
      metrics: snapshot.sweep,
      lastError: snapshot.sweepLastError,
      sweepLastError: snapshot.sweepLastError,
      harvestLastError: snapshot.harvestLastError,
      config: readVideoHealthScheduleConfig(),
    })
  } catch (error: unknown) {
    console.error('[VideoHealthSweep] Status read failed:', error)
    return jsonError('Video health sweep status failed', 500, { retryable: true })
  }
}

/**
 * POST /api/videos/health-sweep：手动触发视频健康巡检（可续扫）。
 * 须管理员身份，已在跑时 409。**任何异常都回 JSON**。
 */
export async function POST(request: Request) {
  try {
    const authCheck = await verifyAdminSession()
    if (!authCheck.ok) {
      return jsonError(authCheck.error, authCheck.status, {
        message: authCheck.status === 401 ? '请先登录管理员账号' : '无权执行该操作',
      })
    }

    // 空 body/坏 JSON 不得触发全量巡检：解析失败或非对象回 400，合法 {} 保持默认。
    const body: unknown = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return jsonError('请求体必须是 JSON 对象', 400)
    }
    const params = body as Record<string, unknown>
    const num = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined)

    const pageSize = clampInt(num(params.pageSize) ?? 100, 1, 500, 100)
    const timeoutMs = clampInt(num(params.timeoutMs) ?? 3500, 500, 30000, 3500)
    const maxRunMs = clampInt(num(params.maxRunMs) ?? 120_000, 10_000, 600_000, 120_000)
    const cursor = typeof params.cursor === 'string' ? params.cursor : null
    const full = params.full !== false
    const dryRun = params.dryRun === true
    const autoPrune = params.autoPrune === true
    const force = params.force === true

    if (full) {
      const result = await runHealthSweepToCompletion({
        cursor,
        pageSize,
        timeoutMs,
        autoPrune,
        dryRun,
        force,
        maxRunMs,
        resumeFromCheckpoint: !cursor,
        scope: 'admin',
      })
      if (!result.success) {
        return jsonError('已有巡检在跑，请稍后再试', 409, { runningScope: result.scope })
      }
      return NextResponse.json({
        success: true,
        report: publicSweepReport(result.report),
        coverage: result.coverage,
        nextCursor: result.nextCursor,
        done: result.done,
        pages: result.pages,
        dryRun: result.dryRun,
        persisted: result.persisted,
        applied: result.applied,
      })
    }

    const result = await runHealthSweepPage({
      cursor,
      pageSize,
      timeoutMs,
      autoPrune,
      dryRun,
      force,
      resumeFromCheckpoint: !cursor,
      scope: 'admin',
    })
    if (!result.success) {
      return jsonError('已有巡检在跑，请稍后再试', 409, { runningScope: result.scope })
    }
    return NextResponse.json({
      success: true,
      report: publicSweepReport(result.report),
      coverage: result.coverage,
      nextCursor: result.nextCursor,
      done: result.done,
      dryRun: result.dryRun,
      persisted: result.persisted,
      applied: result.applied,
    })
  } catch (error: unknown) {
    console.error('[VideoHealthSweep] Admin trigger failed:', error)
    return jsonError('Video health sweep execution failed', 500, { retryable: true })
  }
}
