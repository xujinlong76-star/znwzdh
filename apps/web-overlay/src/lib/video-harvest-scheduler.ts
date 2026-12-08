/**
 * 视频自动采集的进程内定时调度器。
 *
 * 背景：`/api/cron/video-harvest` 一直存在，但在自托管 / Docker 部署形态下没有
 * Vercel Cron 或宿主机 crontab 定期触发它，导致「有采集能力、却从不自动采集」。
 * 本调度器与 `video-health-scheduler.ts` 采用同一架构，在 Next.js 服务启动时
 * （`src/instrumentation.ts` 的 `register()`，仅 Node 生产环境）自动挂起真实定时器：
 * - 启动后延迟 `VIDEO_HARVEST_INITIAL_DELAY_MS`（默认 5 分钟，错开健康巡检首轮）触发首轮；
 * - 随后每 `VIDEO_HARVEST_INTERVAL_MS`（默认 24 小时，钳制 15 分钟..7 天）触发一轮；
 * - 复用单一服务层入口 `runPolicyHarvest` + `runAutonomousCycle`（带进程内 + 跨实例双层租约锁）；
 * - 单飞护栏：上一轮尚未结束或遇 `HarvestBusyError` 冲突锁时平滑跳过，不叠加、不报错风暴。
 *
 * 环境变量：
 * - `VIDEO_HARVEST_SCHEDULER_ENABLED`：`false`/`0`/`no` 关闭（默认开启）
 * - `VIDEO_HARVEST_INTERVAL_MS`：采集间隔，默认 24h（钳制 15 分钟..7 天）
 * - `VIDEO_HARVEST_INITIAL_DELAY_MS`：启动后首轮延迟，默认 5 分钟（钳制 0..2 小时）
 * - `VIDEO_HARVEST_MODE`：`hybrid`（默认）| `policy` | `autonomous`
 * - `VIDEO_HARVEST_MAX_ADDITIONS`：自主采集单轮新增上限，默认 15（钳制 1..50）
 */
import {
  HarvestBusyError,
  runAutonomousCycle,
  runPolicyHarvest,
} from '@/lib/video-harvest-service'

export type VideoHarvestScheduleMode = 'hybrid' | 'policy' | 'autonomous'

export interface VideoHarvestScheduleConfig {
  enabled: boolean
  intervalMs: number
  initialDelayMs: number
  mode: VideoHarvestScheduleMode
  maxAdditionsPerCycle: number
}

export const DEFAULT_VIDEO_HARVEST_SCHEDULE: VideoHarvestScheduleConfig = {
  enabled: true,
  intervalMs: 24 * 60 * 60 * 1000,
  initialDelayMs: 5 * 60 * 1000,
  mode: 'hybrid',
  maxAdditionsPerCycle: 15,
}

export interface VideoHarvestTickOutcome {
  ok: boolean
  skipped?: boolean
  addedCount: number
  summary: string
}

export interface VideoHarvestSchedulerStatus {
  started: boolean
  enabled: boolean
  mode: VideoHarvestScheduleMode
  intervalMs: number
  nextRunAt: number | null
  lastRunAt: number | null
  lastOutcome: string | null
  running: boolean
}

function clampInt(raw: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(raw) ? Math.min(max, Math.max(min, Math.floor(raw))) : fallback
}

function parseMs(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback
  const n = Number(raw)
  return Number.isFinite(n) ? n : fallback
}

function parseMode(raw: string | undefined): VideoHarvestScheduleMode {
  const v = (raw ?? '').trim().toLowerCase()
  if (v === 'policy' || v === 'autonomous' || v === 'hybrid') return v
  return DEFAULT_VIDEO_HARVEST_SCHEDULE.mode
}

/** 从环境变量读出生效配置（显式传 env 便于单测） */
export function readVideoHarvestScheduleConfig(
  env: Record<string, string | undefined> = process.env,
): VideoHarvestScheduleConfig {
  const enabledRaw = (env.VIDEO_HARVEST_SCHEDULER_ENABLED ?? '').trim().toLowerCase()
  return {
    enabled:
      enabledRaw === ''
        ? true
        : enabledRaw !== 'false' && enabledRaw !== '0' && enabledRaw !== 'no',
    intervalMs: clampInt(
      parseMs(env.VIDEO_HARVEST_INTERVAL_MS, DEFAULT_VIDEO_HARVEST_SCHEDULE.intervalMs),
      15 * 60 * 1000,
      7 * 24 * 60 * 60 * 1000,
      DEFAULT_VIDEO_HARVEST_SCHEDULE.intervalMs,
    ),
    initialDelayMs: clampInt(
      parseMs(env.VIDEO_HARVEST_INITIAL_DELAY_MS, DEFAULT_VIDEO_HARVEST_SCHEDULE.initialDelayMs),
      0,
      2 * 60 * 60 * 1000,
      DEFAULT_VIDEO_HARVEST_SCHEDULE.initialDelayMs,
    ),
    mode: parseMode(env.VIDEO_HARVEST_MODE),
    maxAdditionsPerCycle: clampInt(
      parseMs(env.VIDEO_HARVEST_MAX_ADDITIONS, DEFAULT_VIDEO_HARVEST_SCHEDULE.maxAdditionsPerCycle),
      1,
      50,
      DEFAULT_VIDEO_HARVEST_SCHEDULE.maxAdditionsPerCycle,
    ),
  }
}

type VideoHarvestRunner = (config: VideoHarvestScheduleConfig) => Promise<VideoHarvestTickOutcome>

async function defaultRunner(
  cfg: VideoHarvestScheduleConfig,
): Promise<VideoHarvestTickOutcome> {
  let addedCount = 0
  const parts: string[] = []

  if (cfg.mode === 'hybrid' || cfg.mode === 'policy') {
    try {
      const report = await runPolicyHarvest({ scope: 'cron', dryRun: false })
      const added = report.additions?.length ?? 0
      addedCount += added
      parts.push(`策略采集 +${added}`)
    } catch (err) {
      if (err instanceof HarvestBusyError) {
        return { ok: true, skipped: true, addedCount: 0, summary: '跳过：已有视频采集任务在运行' }
      }
      parts.push(`策略采集异常(${err instanceof Error ? err.message : String(err)})`)
    }
  }

  if (cfg.mode === 'hybrid' || cfg.mode === 'autonomous') {
    try {
      const outcome = await runAutonomousCycle({
        scope: 'cron',
        dryRun: false,
        includeMultiPlatform: true,
        autoSubmitIndexNow: true,
        maxAdditionsPerCycle: cfg.maxAdditionsPerCycle,
      })
      const added = outcome.report?.newCourses?.length ?? 0
      addedCount += added
      parts.push(outcome.ok ? `自主采集 +${added}` : '自主采集版本冲突')
    } catch (err) {
      if (err instanceof HarvestBusyError) {
        return { ok: true, skipped: true, addedCount, summary: parts.concat('自主采集跳过(锁忙)').join('；') }
      }
      parts.push(`自主采集异常(${err instanceof Error ? err.message : String(err)})`)
    }
  }

  return {
    ok: true,
    addedCount,
    summary: parts.length > 0 ? parts.join('；') : '空跑',
  }
}

let started = false
let activeConfig: VideoHarvestScheduleConfig | null = null
let initialTimer: ReturnType<typeof setTimeout> | null = null
let intervalTimer: ReturnType<typeof setInterval> | null = null
let nextRunAt: number | null = null
let lastRunAt: number | null = null
let lastOutcome: string | null = null
let tickInFlight = false

export function getVideoHarvestSchedulerStatus(): VideoHarvestSchedulerStatus {
  const effective = activeConfig ?? readVideoHarvestScheduleConfig()
  return {
    started,
    enabled: effective.enabled,
    mode: effective.mode,
    intervalMs: effective.intervalMs,
    nextRunAt,
    lastRunAt,
    lastOutcome,
    running: tickInFlight,
  }
}

export function startVideoHarvestScheduler(options?: {
  config?: VideoHarvestScheduleConfig
  runner?: VideoHarvestRunner
}): { started: boolean; reason?: string } {
  if (started) return { started: true }
  const effective = options?.config ?? readVideoHarvestScheduleConfig()
  activeConfig = effective
  if (!effective.enabled) {
    console.warn(
      '[VideoHarvestScheduler] 已禁用（VIDEO_HARVEST_SCHEDULER_ENABLED=false），视频自动采集不会自动运行',
    )
    return { started: false, reason: 'disabled' }
  }

  const runner = options?.runner ?? defaultRunner

  const tick = () => {
    if (tickInFlight) {
      console.warn('[VideoHarvestScheduler] 上一轮采集尚未结束，跳过本次 tick')
      return
    }
    nextRunAt = Date.now() + effective.intervalMs
    lastRunAt = Date.now()
    tickInFlight = true
    void runner(effective)
      .then((res) => {
        lastOutcome = res.skipped ? res.summary : `完成：${res.summary}`
        console.warn(`[VideoHarvestScheduler] ${lastOutcome}`)
      })
      .catch((error: unknown) => {
        lastOutcome = `失败：${error instanceof Error ? error.message : String(error)}`
        console.error('[VideoHarvestScheduler] 采集失败（下一轮照常触发）:', error)
      })
      .finally(() => {
        tickInFlight = false
      })
  }

  nextRunAt = Date.now() + effective.initialDelayMs
  initialTimer = setTimeout(() => {
    initialTimer = null
    tick()
    intervalTimer = setInterval(tick, effective.intervalMs)
    intervalTimer.unref?.()
  }, effective.initialDelayMs)
  initialTimer.unref?.()

  started = true
  console.warn(
    `[VideoHarvestScheduler] 已启动：mode=${effective.mode}，每 ${Math.round(effective.intervalMs / 60000)} 分钟采集一次，` +
      `首轮在 ${Math.round(effective.initialDelayMs / 1000)}s 后`,
  )
  return { started: true }
}

export function stopVideoHarvestScheduler(): void {
  if (initialTimer) {
    clearTimeout(initialTimer)
    initialTimer = null
  }
  if (intervalTimer) {
    clearInterval(intervalTimer)
    intervalTimer = null
  }
  started = false
  activeConfig = null
  nextRunAt = null
}

export function resetVideoHarvestSchedulerForTest(): void {
  stopVideoHarvestScheduler()
  lastRunAt = null
  lastOutcome = null
  tickInFlight = false
}
