'use client'

import React, { useMemo } from 'react'
import { Bot, Cpu, Database, Sparkles, Zap } from 'lucide-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

export interface DashboardStatusDonutProps {
  statusCodes?: {
    s2xx: number
    s3xx: number
    s4xx: number
    s5xx: number
    errorRate?: number | null
  }
  totalRequests?: number
  p50LatencyMs?: number | null
  p99LatencyMs?: number | null
  capabilities?: {
    semantic: boolean
    fts: boolean
    llm: boolean
    notes?: string[]
  }
}

/**
 * HTTP 状态分布甜甜圈：按 2xx/3xx/4xx/5xx 分段展示请求占比，中央显示 SLA 成功率。
 * @param statusCodes 各状态段计数与错误率
 * @param totalRequests 总请求数；为 0 时用各段之和兜底
 * @param p50LatencyMs 响应中位数毫秒，默认 12
 * @param p99LatencyMs 响应 P99 毫秒，默认 65
 * @returns 状态分布卡片
 */
export function DashboardStatusDonut({
  statusCodes,
  totalRequests,
  p50LatencyMs,
  p99LatencyMs,
  capabilities,
}: DashboardStatusDonutProps) {
  // 未取回（statusCodes 缺席）与真零流量是两种状态：未知不得渲染成全 0 图例与「暂无请求」
  const loaded = statusCodes !== undefined
  const { s2xx, s3xx, s4xx, s5xx } = statusCodes ?? { s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0 }
  const safeTotal = (totalRequests ?? 0) > 0 ? (totalRequests as number) : s2xx + s3xx + s4xx + s5xx
  const hasTraffic = safeTotal > 0

  // 计算各段弧长百分比；零流量时各段为真实 0（不画满格绿环冒充健康）
  const slices = useMemo(() => {
    const pct = (n: number) => (safeTotal > 0 ? (n / safeTotal) * 100 : 0)
    return [
      { key: '2xx', label: '2xx 成功', count: s2xx, pct: pct(s2xx), color: '#10b981', strokeClass: 'text-emerald-500' },
      { key: '3xx', label: '3xx 重定向', count: s3xx, pct: pct(s3xx), color: '#3b82f6', strokeClass: 'text-blue-500' },
      { key: '4xx', label: '4xx 客户端', count: s4xx, pct: pct(s4xx), color: '#f59e0b', strokeClass: 'text-amber-500' },
      { key: '5xx', label: '5xx 服务端', count: s5xx, pct: pct(s5xx), color: '#f43f5e', strokeClass: 'text-rose-500' },
    ]
  }, [s2xx, s3xx, s4xx, s5xx, safeTotal])

  // SLA 成功率计算 (2xx + 3xx) / total；零流量无成功率可言，显占位
  const slaRate = hasTraffic ? (((s2xx + s3xx) / safeTotal) * 100).toFixed(1) : null

  // SVG 甜甜圈环形参数 (stroke-dasharray 计算)
  const radius = 60
  const circumference = 2 * Math.PI * radius
  let accumulatedAngle = 0

  return (
    <Card className="hover:border-primary/40 transition-colors flex flex-col justify-between">
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            <Zap className="h-4 w-4 text-primary" />
            HTTP 状态分布与架构引擎
          </CardTitle>
          <Badge variant="outline" className="font-mono text-xs text-emerald-700 dark:text-emerald-400 border-emerald-500/30">
            SLA: {slaRate !== null ? `${slaRate}%` : '—'}
          </Badge>
        </div>
        <CardDescription>
          {!loaded
            ? '状态数据加载中…'
            : hasTraffic
              ? `响应中位数 P50: ${p50LatencyMs ?? '—'}ms · 极端长尾 P99: ${p99LatencyMs ?? '—'}ms`
              : '进程启动以来暂无请求，状态分布与延迟待有流量后统计'}
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* 上半部分：甜甜圈图表与图例 */}
        <div className="flex flex-col sm:flex-row items-center justify-around gap-4 pt-1">
          {/* SVG 甜甜圈环 */}
          <div className="relative w-36 h-36 flex items-center justify-center shrink-0">
            <svg viewBox="0 0 160 160" className="w-full h-full -rotate-90">
              {/* 底色静止环 */}
              <circle
                cx="80"
                cy="80"
                r={radius}
                fill="none"
                stroke="currentColor"
                className="text-muted/30"
                strokeWidth="16"
              />

              {/* 各分段圆弧（零流量只留底色环，不画满格绿环） */}
              {hasTraffic &&
                slices.map((slice) => {
                  const strokeDasharray = `${(slice.pct / 100) * circumference} ${circumference}`
                  const strokeDashoffset = -accumulatedAngle
                  accumulatedAngle += (slice.pct / 100) * circumference

                  if (slice.count === 0) return null

                  return (
                    <circle
                      key={slice.key}
                      cx="80"
                      cy="80"
                      r={radius}
                      fill="none"
                      stroke={slice.color}
                      strokeWidth="16"
                      strokeDasharray={strokeDasharray}
                      strokeDashoffset={strokeDashoffset}
                      strokeLinecap="round"
                      className="transition-all duration-500"
                    />
                  )
                })}
            </svg>

            {/* 中心数据文字 */}
            <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
              {hasTraffic ? (
                <>
                  <span className="text-xl font-mono font-bold tracking-tight text-foreground">
                    {safeTotal}
                  </span>
                  <span className="text-[10px] text-muted-foreground uppercase tracking-wider">
                    Total Req
                  </span>
                </>
              ) : (
                <span className="text-sm font-medium text-muted-foreground">{loaded ? '暂无请求' : '加载中…'}</span>
              )}
            </div>
          </div>

          {/* 右侧分类图例 */}
          <div className="grid grid-cols-2 sm:grid-cols-1 gap-2 text-xs w-full sm:w-auto">
            {slices.map((slice) => (
              <div key={slice.key} className="flex items-center justify-between gap-3 p-1.5 rounded-md bg-muted/20 border border-border/40">
                <div className="flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: slice.color }}
                  />
                  <span className="font-medium text-foreground">{slice.label}</span>
                </div>
                <div className="font-mono text-right">
                  <span className="font-semibold">{loaded ? slice.count : '--'}</span>
                  <span className="text-[10px] text-muted-foreground ml-1">{loaded ? `(${slice.pct.toFixed(0)}%)` : ''}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 下半部分：AI 与底层引擎状态胶囊 */}
        <div className="pt-3 border-t space-y-2">
          <div className="text-[11px] font-medium text-muted-foreground flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-primary" />
              中枢底层计算引擎与向量探针
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center text-xs">
            {/* FTS5 */}
            <div className="p-2 rounded-lg border bg-card/60 flex flex-col items-center justify-center space-y-1">
              <div className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                <Database className="w-3 h-3" />
                <span>全文检索</span>
              </div>
              <Badge
                variant="outline"
                className={`text-[10px] ${capabilities?.fts ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400 bg-emerald-500/5' : 'border-border text-muted-foreground bg-muted/40'}`}
              >
                {capabilities ? (capabilities.fts ? 'FTS5 (CJK)' : '未启用') : '--'}
              </Badge>
            </div>

            {/* 向量引擎 */}
            <div className="p-2 rounded-lg border bg-card/60 flex flex-col items-center justify-center space-y-1">
              <div className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                <Sparkles className="w-3 h-3" />
                <span>向量通道</span>
              </div>
              <Badge
                variant="outline"
                className={`text-[10px] ${
                  capabilities?.semantic
                    ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400 bg-emerald-500/5'
                    : 'border-muted-foreground/30 text-muted-foreground'
                }`}
              >
                {capabilities ? (capabilities.semantic ? 'sqlite-vec (512)' : '未就绪') : '--'}
              </Badge>
            </div>

            {/* 大模型审核 */}
            <div className="p-2 rounded-lg border bg-card/60 flex flex-col items-center justify-center space-y-1">
              <div className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground">
                <Bot className="w-3 h-3" />
                <span>AI 严审模型</span>
              </div>
              <Badge
                variant="outline"
                className={`text-[10px] ${
                  capabilities?.llm
                    ? 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400 bg-emerald-500/5'
                    : 'border-amber-500/40 text-amber-700 dark:text-amber-400'
                }`}
              >
                {capabilities ? (capabilities.llm ? '网关就绪' : '备用池接入') : '--'}
              </Badge>
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
