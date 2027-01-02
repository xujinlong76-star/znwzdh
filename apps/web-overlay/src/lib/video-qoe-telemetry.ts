export interface QoEMetrics {
  videoId: string
  mirrorId: string
  /** 无真实 TTFB 样本时为 null，不编造种子值 */
  ttfbMs: number | null
  rebufferCount: number
  totalStallDurationMs: number
  watchTimeMs: number
  rebufferRatio: number // 0.0 - 1.0 (stall / total watch)
  /** 无真实带宽样本时为 null，不编造种子样本 */
  estimatedBandwidthMbps: number | null
  networkType: string
  /** 无真实样本时为 null：无样本不得编造 100 分「网络极佳」 */
  healthScore: number | null // 0 - 100
  status: 'excellent' | 'good' | 'degraded' | 'critical' | 'unknown'
  /**
   * 是否收到过真实网络样本（TTFB/带宽/卡顿任一）。无样本时 TTFB 与带宽
   * 为 null、健康分为 null 且 status='unknown'，UI 必须显中性「暂无样本」态，
   * 不许把无样本渲染成「网络极佳」。
   */
  sampled: boolean
}

interface QoETracker {
  recordTTFB: (ms: number) => void
  recordStallStart: () => void
  recordStallEnd: () => void
  recordPlaybackTick: (durationMs: number) => void
  updateBandwidthSample: (bytes: number, durationMs: number) => void
  getMetrics: () => QoEMetrics
  shouldTriggerAutoFailover: () => boolean
}

/**
 * Initializes a client-side Quality of Experience (QoE) telemetry session.
 */
export function createQoETracker(
  videoId: string,
  initialMirrorId: string
): QoETracker {
  let ttfb: number | null = null
  let rebufferCount = 0
  let totalStallDurationMs = 0
  let watchTimeMs = 0
  let currentStallStart: number | null = null
  const bandwidthSamples: number[] = []

  let networkType = 'unknown'
  if (typeof navigator !== 'undefined' && 'connection' in navigator) {
    const conn = navigator.connection
    if (conn && typeof conn === 'object' && 'effectiveType' in conn) {
      const { effectiveType } = conn
      if (typeof effectiveType === 'string' && effectiveType) networkType = effectiveType
    }
  }

  // 按卡顿占比、重缓冲次数与首字节耗时算健康分：100 起扣，钳制到 10–100，并定档位
  function calculateHealthScore(): { score: number | null; status: QoEMetrics['status'] } {
    // 无真实样本：不给分、不定档，UI 显中性「暂无样本」
    if (!hasRealSample) return { score: null, status: 'unknown' }
    const ratio = totalStallDurationMs / Math.max(1000, watchTimeMs)

    // Formula: 100 - (stall ratio * 150) - (rebuffer count * 8) - (TTFB / 80)
    let score = 100 - (ratio * 150) - (rebufferCount * 8) - (ttfb === null ? 0 : Math.min(1000, ttfb) / 80)
    score = Math.max(10, Math.min(100, Math.round(score)))

    let status: QoEMetrics['status'] = 'excellent'
    if (score < 40 || ratio > 0.15 || rebufferCount >= 4) {
      status = 'critical'
    } else if (score < 65 || ratio > 0.06 || rebufferCount >= 2) {
      status = 'degraded'
    } else if (score < 85) {
      status = 'good'
    }

    return { score, status }
  }

  let hasRealSample = false

  return {
    // 记录首字节耗时（毫秒，至少记 10ms）并标记已有真实采样
    recordTTFB: (ms: number) => {
      ttfb = Math.max(10, ms)
      hasRealSample = true
    },
    // 记录一次卡顿开始：首次开始才计数，避免重复开始多算
    recordStallStart: () => {
      hasRealSample = true
      if (currentStallStart === null) {
        currentStallStart = Date.now()
        rebufferCount++
      }
    },
    // 记录卡顿结束：累计卡顿时长并清掉开始标记
    recordStallEnd: () => {
      if (currentStallStart !== null) {
        const stallMs = Date.now() - currentStallStart
        totalStallDurationMs += Math.max(0, stallMs)
        currentStallStart = null
      }
    },
    // 累计观看时长（毫秒，负值按 0 计）
    recordPlaybackTick: (durationMs: number) => {
      watchTimeMs += Math.max(0, durationMs)
    },
    // 记一笔带宽采样：算 Mbps 并保留最近 10 笔
    updateBandwidthSample: (bytes: number, durationMs: number) => {
      if (durationMs > 0 && bytes > 0) {
        hasRealSample = true
        const mbps = (bytes * 8) / (durationMs / 1000) / 1_000_000
        bandwidthSamples.push(mbps)
        if (bandwidthSamples.length > 10) bandwidthSamples.shift()
      }
    },
    // 返回当前 QoE 指标快照：健康分、卡顿占比、平均带宽与档位
    getMetrics: () => {
      const avgBw = bandwidthSamples.length > 0 ? bandwidthSamples.reduce((a, b) => a + b, 0) / bandwidthSamples.length : null
      const { score, status } = calculateHealthScore()
      const ratio = totalStallDurationMs / Math.max(1000, watchTimeMs)

      return {
        videoId,
        mirrorId: initialMirrorId,
        ttfbMs: ttfb,
        rebufferCount,
        totalStallDurationMs,
        watchTimeMs,
        rebufferRatio: Number(ratio.toFixed(4)),
        estimatedBandwidthMbps: avgBw === null ? null : Number(avgBw.toFixed(2)),
        networkType,
        healthScore: score,
        status,
        sampled: hasRealSample,
      }
    },
    // 是否应触发自动换源：健康档位为 critical 时返回 true
    shouldTriggerAutoFailover: () => {
      const { status } = calculateHealthScore()
      return status === 'critical'
    },
  }
}
