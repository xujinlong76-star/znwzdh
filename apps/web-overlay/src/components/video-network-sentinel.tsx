'use client'

import React from 'react'
import type { QoEMetrics } from '@/lib/video-qoe-telemetry'
import { Popover, PopoverContent, PopoverTrigger } from '@/registry/new-york/ui/popover'
import { Button } from '@/registry/new-york/ui/button'
import { Activity, Wifi, ShieldAlert, CheckCircle2, RefreshCw } from 'lucide-react'
import { cn } from '@/lib/utils'

interface VideoNetworkSentinelProps {
  metrics: QoEMetrics
  onFailoverTrigger?: () => void
  className?: string
}

/**
 * 视频网络哨兵：展示网络质量状态，劣化时触发故障转移。
 * @param metrics 网络质量指标
 * @param onFailoverTrigger 故障转移触发回调
 * @param className 追加类名
 * @returns 网络哨兵
 */
export function VideoNetworkSentinel({
  metrics,
  onFailoverTrigger,
  className,
}: VideoNetworkSentinelProps) {
  const statusStyles: Record<QoEMetrics['status'], { badge: string; dot: string; text: string }> = {
    excellent: {
      badge: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/20',
      dot: 'bg-emerald-500',
      text: '网络极佳',
    },
    good: {
      badge: 'bg-blue-500/10 text-blue-400 border-blue-500/20 hover:bg-blue-500/20',
      dot: 'bg-blue-500',
      text: '网络稳定',
    },
    degraded: {
      badge: 'bg-amber-500/10 text-amber-400 border-amber-500/20 hover:bg-amber-500/20',
      dot: 'bg-amber-500 animate-pulse',
      text: '网络轻微抖动',
    },
    unknown: {
      badge: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20 hover:bg-zinc-500/20',
      dot: 'bg-zinc-500',
      text: '暂无样本',
    },
    critical: {
      badge: 'bg-red-500/10 text-red-400 border-red-500/20 hover:bg-red-500/20',
      dot: 'bg-red-500 animate-ping',
      text: '弱网高延迟',
    },
  }

  const currentStyle = (Object.hasOwn(statusStyles, metrics.status) ? statusStyles[metrics.status] : undefined) || statusStyles.unknown

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          className={cn(
            "flex items-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-mono border transition-all select-none cursor-pointer",
            currentStyle.badge,
            className
          )}
          title={metrics.sampled ? '查看实时流媒体传输质量 (QoE)' : '暂无真实网络样本，播放后开始统计'}
        >
          <span className={cn("w-1.5 h-1.5 rounded-full shrink-0", currentStyle.dot)} />
          <Activity className="w-3 h-3" />
          <span>{metrics.healthScore !== null ? `${metrics.healthScore}分` : '暂无样本'}</span>
        </button>
      </PopoverTrigger>

      <PopoverContent
        side="bottom"
        align="end"
        className="w-72 p-3 bg-zinc-950/95 border border-zinc-800 text-zinc-200 text-xs shadow-2xl backdrop-blur space-y-3"
      >
        <div className="flex items-center justify-between border-b border-zinc-800/80 pb-2">
          <div className="flex items-center gap-1.5 font-semibold text-zinc-100">
            <Wifi className="w-4 h-4 text-primary" />
            <span>QoE 播放体验遥测</span>
          </div>
          <span className={cn("text-[10px] px-1.5 py-0.5 rounded border font-medium", metrics.sampled ? currentStyle.badge : 'bg-zinc-800/60 text-zinc-400 border-zinc-700/60')}>
            {metrics.sampled ? currentStyle.text : '暂无样本'}
          </span>
        </div>

        {/* Telemetry Metrics Grid */}
        <div className="grid grid-cols-2 gap-2 text-[11px] font-mono">
          <div className="p-2 rounded bg-zinc-900/60 border border-zinc-800/50 space-y-0.5">
            <span className="text-[10px] text-zinc-400">估算下行带宽</span>
            <div className="font-bold text-zinc-100 text-sm">
              {metrics.estimatedBandwidthMbps !== null ? <>{metrics.estimatedBandwidthMbps} <span className="text-[10px] font-normal text-zinc-400">Mbps</span></> : '—'}
            </div>
          </div>

          <div className="p-2 rounded bg-zinc-900/60 border border-zinc-800/50 space-y-0.5">
            <span className="text-[10px] text-zinc-400">首帧缓冲 (TTFB)</span>
            <div className="font-bold text-zinc-100 text-sm">
              {metrics.ttfbMs !== null ? <>{metrics.ttfbMs} <span className="text-[10px] font-normal text-zinc-400">ms</span></> : '—'}
            </div>
          </div>

          <div className="p-2 rounded bg-zinc-900/60 border border-zinc-800/50 space-y-0.5">
            <span className="text-[10px] text-zinc-400">卡顿重缓冲次数</span>
            <div className="font-bold text-zinc-100 text-sm">
              {metrics.rebufferCount} <span className="text-[10px] font-normal text-zinc-400">次</span>
            </div>
          </div>

          <div className="p-2 rounded bg-zinc-900/60 border border-zinc-800/50 space-y-0.5">
            <span className="text-[10px] text-zinc-400">网络连接制式</span>
            <div className={`font-bold text-sm uppercase ${metrics.networkType === 'unknown' ? 'text-zinc-400' : 'text-emerald-400'}`}>
              {metrics.networkType === 'unknown' ? '未知' : metrics.networkType}
            </div>
          </div>
        </div>

        {/* Protection / Failover action */}
        {metrics.status === 'critical' ? (
          <div className="p-2 rounded bg-red-950/40 border border-red-800/60 text-red-300 text-[11px] space-y-1.5">
            <div className="flex items-center gap-1 font-semibold">
              <ShieldAlert className="w-3.5 h-3.5" />
              <span>检测到卡顿滞后，建议切换低延迟线路</span>
            </div>
            {onFailoverTrigger && (
              <Button
                size="sm"
                variant="destructive"
                className="w-full h-7 text-xs gap-1"
                onClick={onFailoverTrigger}
              >
                <RefreshCw className="w-3 h-3" /> 立即熔断切换镜像线路
              </Button>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-[10px] text-zinc-400 pt-1 border-t border-zinc-900">
            {metrics.sampled && metrics.status === 'degraded'
              ? <Activity className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              : metrics.sampled
                ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                : <Activity className="w-3.5 h-3.5 text-zinc-500 shrink-0" />}
            <span>{!metrics.sampled ? '暂无真实网络样本，播放后开始统计' : metrics.status === 'degraded' ? '网络轻微抖动，码率自适应调整中' : '自适应码率平稳，缓存健康度良好'}</span>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
