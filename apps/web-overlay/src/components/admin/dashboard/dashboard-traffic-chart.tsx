'use client'

import React, { useId, useMemo, useState } from 'react'
import { Activity, Clock } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

export interface TrafficPoint {
  /** 整点起始时间戳（中枢逐时采样，本地整点） */
  hourStart: number
  requests: number
  error5xx: number
  p50Ms: number | null
  p95Ms: number | null
  p99Ms: number | null
}

interface DashboardTrafficChartProps {
  totalRequests?: number
  avgLatencyMs?: number | null
  p95LatencyMs?: number | null
  p99LatencyMs?: number | null
  currentQps?: number
  /** 中枢逐时采样（最近 24 小时，进程启动以来）；缺席/全零时显空态 */
  points?: TrafficPoint[]
}

function hourLabel(hourStart: number): string {
  const d = new Date(hourStart)
  return `${d.getHours().toString().padStart(2, '0')}:00`
}

/**
 * 流量趋势图：吞吐量 / 延迟 / 5xx 异常三档切换的 SVG 折线面积图。
 *
 * 数据只来自中枢逐时采样（metrics.hourly，D-01）：进程内 24 桶真实
 * 计数，重启清零。没有采样（中枢未就绪或进程刚启动尚无流量）时显
 * 空态，绝不按总量合成曲线冒充时序。
 */
export function DashboardTrafficChart({
  totalRequests,
  avgLatencyMs,
  p95LatencyMs,
  p99LatencyMs,
  currentQps,
  points: rawPoints,
}: DashboardTrafficChartProps) {
  const [activeTab, setActiveTab] = useState<'throughput' | 'latency' | 'errors'>('throughput')
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const gradId1 = useId()

  const points = useMemo(() => rawPoints ?? [], [rawPoints])
  const sampledRequests = useMemo(() => points.reduce((sum, p) => sum + p.requests, 0), [points])
  const sampled5xx = useMemo(() => points.reduce((sum, p) => sum + p.error5xx, 0), [points])
  const error5xxRate = sampledRequests > 0 ? Math.round((sampled5xx / sampledRequests) * 1000) / 10 : null
  const hasSamples = points.length > 0 && sampledRequests > 0

  // SVG 画布尺寸参数
  const W = 760
  const H = 200
  const padLeft = 45
  const padRight = 20
  const padTop = 18
  const padBottom = 30
  const effW = W - padLeft - padRight
  const effH = H - padTop - padBottom

  // 计算当前指标域的最大值
  const maxVal = useMemo(() => {
    if (!hasSamples) return 1
    if (activeTab === 'throughput') {
      return Math.max(10, ...points.map((p) => p.requests)) * 1.15
    }
    if (activeTab === 'latency') {
      return Math.max(50, ...points.map((p) => p.p99Ms ?? 0)) * 1.2
    }
    // errors
    return Math.max(5, ...points.map((p) => p.error5xx)) * 1.3
  }, [activeTab, points, hasSamples])

  // 坐标映射辅助函数
  const xOf = (idx: number) => padLeft + (points.length > 1 ? idx / (points.length - 1) : 0.5) * effW
  // 数值映射到 SVG 纵坐标，超过当前最大值时按最大值截断
  const yOf = (val: number) => padTop + effH - (Math.min(maxVal, val) / maxVal) * effH

  // 生成折线与面积路径
  const { linePath, areaPath } = useMemo(() => {
    if (!hasSamples) return { linePath: '', areaPath: '' }
    // 延迟空小时为 null：断线跳点，不以 0 落底冒充实测
    const pts = points.map((p, idx) => {
      let val: number | null = p.requests
      if (activeTab === 'latency') val = p.p95Ms
      if (activeTab === 'errors') val = p.error5xx
      return { x: xOf(idx), y: val === null ? null : yOf(val) }
    })

    let line = ''
    let prevY: number | null = null
    for (const p of pts) {
      if (p.y === null) {
        prevY = null
        continue
      }
      line += prevY === null ? `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}` : ` L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`
      prevY = p.y
    }

    const solid = pts.filter((p): p is { x: number; y: number } => p.y !== null)
    const bottomY = (padTop + effH).toFixed(1)
    const area = solid.length > 0 ? `${line} L ${solid[solid.length - 1].x.toFixed(1)} ${bottomY} L ${solid[0].x.toFixed(1)} ${bottomY} Z` : ''

    return { linePath: line, areaPath: area }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, activeTab, maxVal, hasSamples])

  // 次轴（如 P50）折线
  const secondaryLinePath = useMemo(() => {
    if (!hasSamples || activeTab !== 'latency') return null
    let line = ''
    let prevY: number | null = null
    points.forEach((p, idx) => {
      if (p.p50Ms === null) {
        prevY = null
        return
      }
      const y = yOf(p.p50Ms)
      line += prevY === null ? `M ${xOf(idx).toFixed(1)} ${y.toFixed(1)}` : ` L ${xOf(idx).toFixed(1)} ${y.toFixed(1)}`
      prevY = y
    })
    return line
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, activeTab, maxVal, hasSamples])

  // 悬浮点信息
  const activePoint = hoverIndex !== null && hoverIndex >= 0 && hoverIndex < points.length ? points[hoverIndex] : null

  // 主色系选择
  const themeColor = useMemo(() => {
    if (activeTab === 'latency') return { stroke: '#f59e0b', fillStart: 'rgba(245, 158, 11, 0.35)', fillEnd: 'rgba(245, 158, 11, 0.0)' }
    if (activeTab === 'errors') return { stroke: '#f43f5e', fillStart: 'rgba(244, 63, 94, 0.35)', fillEnd: 'rgba(244, 63, 94, 0.0)' }
    return { stroke: '#10b981', fillStart: 'rgba(16, 185, 129, 0.35)', fillEnd: 'rgba(16, 185, 129, 0.0)' }
  }, [activeTab])

  return (
    <Card className="hover:border-primary/40 transition-colors">
      <CardHeader className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 gap-2">
        <div className="space-y-1">
          <CardTitle className="text-base flex items-center gap-2">
            <Activity className="h-4 w-4 text-primary" />
            24小时全链路性能与流量时序态势
          </CardTitle>
          <CardDescription>
            {activeTab === 'throughput' && `逐时采样（进程启动以来）· 当前 QPS: ${currentQps ?? '—'} req/s · 总计 ${totalRequests ?? '—'} 请求`}
            {activeTab === 'latency' && `逐时分位延迟 · 均值: ${avgLatencyMs ?? '—'}ms · P95: ${p95LatencyMs ?? '—'}ms · P99: ${p99LatencyMs ?? '—'}ms`}
            {activeTab === 'errors' && `5xx 异常脉冲监测 · 采样窗内 5xx 错误率 ${error5xxRate != null ? `${error5xxRate}%` : '—'}（${sampled5xx}/${sampledRequests}）`}
          </CardDescription>
        </div>

        {/* Tab 切换栏 */}
        <div className="flex items-center gap-1 p-1 bg-muted/60 rounded-lg border border-border/80 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setActiveTab('throughput')}
            className={`px-2.5 py-1 text-xs font-medium rounded-md transition-all ${
              activeTab === 'throughput'
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            请求吞吐
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('latency')}
            className={`px-2.5 py-1 text-xs font-medium rounded-md transition-all ${
              activeTab === 'latency'
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            响应延迟
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('errors')}
            className={`px-2.5 py-1 text-xs font-medium rounded-md transition-all ${
              activeTab === 'errors'
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            异常脉冲
          </button>
        </div>
      </CardHeader>

      <CardContent>
        {!hasSamples ? (
          <div className="flex h-[200px] flex-col items-center justify-center gap-2 text-center">
            <p className="text-sm font-medium text-foreground">暂无逐时采样</p>
            <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
              中枢逐时采样随进程运行积累（重启清零）；进程刚启动或采样窗内尚无请求时这里为空，
              有流量后按整点真实计数出图。
            </p>
          </div>
        ) : (
        <div className="relative w-full">
          {/* SVG 主图表 */}
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="w-full h-auto select-none overflow-visible"
            onMouseLeave={() => setHoverIndex(null)}
          >
            <defs>
              <linearGradient id={gradId1} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={themeColor.fillStart} />
                <stop offset="100%" stopColor={themeColor.fillEnd} />
              </linearGradient>
            </defs>

            {/* 背景参考水平网格线 */}
            {[0, 0.25, 0.5, 0.75, 1].map((pct, idx) => {
              const y = padTop + effH * (1 - pct)
              const labelVal = Math.round(maxVal * pct)
              return (
                <g key={idx}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={W - padRight}
                    y2={y}
                    stroke="currentColor"
                    className="text-border/50"
                    strokeDasharray="3 3"
                    strokeWidth="0.75"
                  />
                  <text
                    x={padLeft - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    className="fill-muted-foreground text-[10px] font-mono select-none"
                  >
                    {labelVal}
                  </text>
                </g>
              )
            })}

            {/* 渐变面积 */}
            <path d={areaPath} fill={`url(#${gradId1})`} />

            {/* 主折线 */}
            <path
              d={linePath}
              fill="none"
              stroke={themeColor.stroke}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {/* 辅助折线（延迟模式下的 P50） */}
            {secondaryLinePath && (
              <path
                d={secondaryLinePath}
                fill="none"
                stroke="#10b981"
                strokeWidth="1.5"
                strokeDasharray="4 3"
                className="opacity-75"
              />
            )}

            {/* X 轴时间标签 */}
            {points.map((p, idx) => {
              // 每 4 个点显示一个时间标签，避免重叠
              if (idx % 4 !== 0 && idx !== points.length - 1) return null
              const x = xOf(idx)
              return (
                <text
                  key={idx}
                  x={x}
                  y={H - 8}
                  textAnchor="middle"
                  className="fill-muted-foreground text-[10px] font-mono select-none"
                >
                  {hourLabel(p.hourStart)}
                </text>
              )
            })}

            {/* 交互感知捕获区 */}
            {points.map((p, idx) => {
              const x = xOf(idx)
              const colW = effW / points.length
              return (
                <rect
                  key={idx}
                  x={x - colW / 2}
                  y={padTop}
                  width={colW}
                  height={effH}
                  fill="transparent"
                  className="cursor-crosshair focus:outline-none focus-visible:stroke-primary"
                  role="button"
                  tabIndex={0}
                  aria-label={`${hourLabel(p.hourStart)} 时段：请求 ${p.requests}，P95 ${p.p95Ms != null ? `${p.p95Ms}ms` : '—'}，5xx ${p.error5xx}`}
                  onMouseEnter={() => setHoverIndex(idx)}
                  onFocus={() => setHoverIndex(idx)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setHoverIndex(idx) }}
                />
              )
            })}

            {/* Hover 竖向指示基准线与高亮点 */}
            {activePoint && hoverIndex !== null && (
              <g>
                <line
                  x1={xOf(hoverIndex)}
                  y1={padTop}
                  x2={xOf(hoverIndex)}
                  y2={padTop + effH}
                  stroke="currentColor"
                  className="text-foreground/40"
                  strokeWidth="1"
                  strokeDasharray="2 2"
                />
                {!(activeTab === 'latency' && activePoint.p95Ms === null) && (
                <circle
                  cx={xOf(hoverIndex)}
                  cy={yOf(
                    activeTab === 'throughput'
                      ? activePoint.requests
                      : activeTab === 'latency'
                      ? (activePoint.p95Ms ?? 0)
                      : activePoint.error5xx
                  )}
                  r="4"
                  fill={themeColor.stroke}
                  stroke="#ffffff"
                  strokeWidth="2"
                />
                )}
              </g>
            )}
          </svg>

          {/* 交互式浮动数据面板 (Glassmorphic Tooltip) */}
          {activePoint && hoverIndex !== null && (
            <div
              role="tooltip"
              className="absolute pointer-events-none z-10 px-3 py-2 rounded-lg border border-border/80 bg-background/95 backdrop-blur-md shadow-xl text-xs space-y-1 transition-all duration-75"
              style={{
                left: `${Math.min(80, Math.max(15, (xOf(hoverIndex) / W) * 100))}%`,
                top: '8px',
                transform: 'translateX(-50%)',
              }}
            >
              <div className="flex items-center gap-1.5 font-bold border-b pb-1 text-foreground">
                <Clock className="w-3 h-3 text-muted-foreground" />
                <span>时段 {hourLabel(activePoint.hourStart)}</span>
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] pt-0.5">
                <span className="text-muted-foreground">请求总量:</span>
                <span className="font-mono font-semibold text-right text-emerald-700 dark:text-emerald-400">
                  {activePoint.requests} 次
                </span>

                <span className="text-muted-foreground">小时均值 QPS:</span>
                <span className="font-mono font-semibold text-right">
                  {(() => {
                    // 当前未完小时按已流逝秒数折算，避免整小时分母稀释当前速率
                    const elapsed = Math.min(3600, Math.max(1, Math.floor((Date.now() - activePoint.hourStart) / 1000)))
                    const denom = activePoint.hourStart + 3600000 > Date.now() ? elapsed : 3600
                    return `${(activePoint.requests / denom).toFixed(2)} r/s`
                  })()}
                </span>

                <span className="text-muted-foreground">P95 延迟:</span>
                <span className="font-mono font-semibold text-right text-amber-700 dark:text-amber-400">
                  {activePoint.p95Ms != null ? `${activePoint.p95Ms} ms` : '—'}
                </span>

                <span className="text-muted-foreground">5xx 异常:</span>
                <span className={`font-mono font-semibold text-right ${activePoint.error5xx > 0 ? 'text-rose-700 dark:text-rose-400' : 'text-muted-foreground'}`}>
                  {activePoint.error5xx} 次
                </span>
              </div>
            </div>
          )}
        </div>
        )}
      </CardContent>
    </Card>
  )
}
