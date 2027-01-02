'use client'

/**
 * 声明式微组件沙箱 (Declarative Widget Sandbox)
 *
 * 安全纪律：
 * 1. 严格 0-eval：永不执行动态 JavaScript / eval / new Function；
 * 2. 纯声明式 JSON Schema 布局：通过 UI 布局描述符（kpi-grid / key-value / progress-bar / feed-list / status-badge）安全渲染；
 * 3. 安全端点取数：仅允许 relative path 或 http(s) 安全地址，具备超时中断与并发退避保护。
 */

import React, { useState, useEffect, useCallback, useRef } from 'react'
import {
  Layers,
  RefreshCw,
  AlertCircle,
  TrendingUp,
  TrendingDown,
  CheckCircle2,
  ShieldCheck,
} from 'lucide-react'
import { Button } from '@/registry/new-york/ui/button'
import { Badge } from '@/components/ui/badge'

interface DeclarativeWidgetKpiItem {
  label: string
  value: string | number
  unit?: string
  trend?: 'up' | 'down' | 'neutral'
  trendValue?: string
}

interface DeclarativeWidgetKeyValueItem {
  key: string
  value: string | number
  highlight?: boolean
}

interface DeclarativeWidgetProgressItem {
  title: string
  current: number
  total: number
  unit?: string
}

interface DeclarativeWidgetFeedItem {
  title: string
  url?: string
  date?: string
  tag?: string
}

type DeclarativeWidgetItem =
  | DeclarativeWidgetKpiItem
  | DeclarativeWidgetKeyValueItem
  | DeclarativeWidgetProgressItem
  | DeclarativeWidgetFeedItem
  | { status: string }

interface DeclarativeWidgetConfig {
  title?: string
  description?: string
  layout?: 'kpi-grid' | 'key-value' | 'progress-bar' | 'feed-list' | 'status-badge'
  endpoint?: string
  refreshIntervalSeconds?: number
  items?: DeclarativeWidgetItem[]
  status?: 'operational' | 'degraded' | 'maintenance' | 'unknown'
}

interface DeclarativeWidgetProps {
  config?: DeclarativeWidgetConfig
  /** 外框标题（种子 customTitle 透传）；无则用 config.title，兜底通用名 */
  title?: string
  /** 空态「配置数据源」按钮回调；未传入时按钮不渲染（不留点不开的死按钮） */
  onConfigure?: () => void
}

/**
 * 无数据空态：只做引导，不显示示例数字、不填假值。
 *
 * props 用具名接口而非内联类型：check-component-contracts.mjs 按 props
 * 类型名去查声明，内联 `{ onConfigure?: … }` 它解析不到，会把
 * 第 204 行的 <WidgetEmptyState onConfigure={...}/> 误报成「未声明 onConfigure」。
 * 具名接口既让门禁能判，也便于将来加字段。
 */
// 必须带 export：check-component-contracts.mjs 的正则锚定
// `export interface XProps {`（见其 parsePropsInterface）。
// 注意别在接口前放 /* */ 块注释：该解析器按花括号深度取属性，
// 块注释里的 { } 会被计入深度，导致 onConfigure 被判成嵌套字段而漏报。
interface WidgetEmptyStateProps {
  /** 空态「配置数据源」按钮回调；未传入时按钮不渲染（不留点不开的死按钮） */
  onConfigure?: () => void
}

// 声明式小组件空态：暂无数据提示，附配置数据源入口
function WidgetEmptyState({ onConfigure }: WidgetEmptyStateProps) {
  return (
    <div className="h-full flex flex-col items-center justify-center gap-2 px-4 text-center">
      <h5 className="text-sm font-semibold text-foreground">暂无数据</h5>
      <p className="text-[11px] text-muted-foreground">此卡片尚未连接数据源，不会显示示例数字</p>
      {onConfigure && (
        <Button variant="outline" size="sm" onClick={onConfigure}>
          配置数据源
        </Button>
      )}
    </div>
  )
}

/** 校验微组件外链 href 是否安全（站内相对路径或 http/https，阻断 javascript:/data: 伪协议） */
function isSafeWidgetUrl(raw?: string): boolean {
  if (!raw || typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true
  try {
    const parsed = new URL(trimmed)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * D-12：微组件取数端点只许站内相对路径（单斜杠开头、非 //）。
 * 绝对 http(s) 第三方地址会让访客浏览器持续向外发请求（IP/UA 暴露、流量消耗），
 * 第三方数据应走站内服务端代理接口。外链 href 仍走 isSafeWidgetUrl 伪协议拦截。
 */
function isSameOriginWidgetEndpoint(raw?: string): boolean {
  if (!raw || typeof raw !== 'string') return false
  const trimmed = raw.trim()
  return trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')
}

/** D-12：微组件响应字节上限，超限拒绝解析（防大响应打爆标签页内存） */
const MAX_WIDGET_RESPONSE_BYTES = 256 * 1024

function isWidgetRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function widgetText(value: unknown): string | number | null | undefined {
  // 进度计算中 Number(null) 为 0，不能把显式 null 与缺字段合并。
  return value === null || typeof value === 'string' || typeof value === 'number' ? value : undefined
}

// 远端行可缺字段，保留条目顺序和数量；只把可展示的标量送入 JSX。
function readWidgetRow(value: unknown) {
  const row = isWidgetRecord(value) ? value : {}
  return {
    label: widgetText(row.label),
    key: widgetText(row.key),
    value: widgetText(row.value),
    unit: widgetText(row.unit),
    trend: typeof row.trend === 'string' ? row.trend : undefined,
    trendValue: widgetText(row.trendValue),
    highlight: Boolean(row.highlight),
    title: widgetText(row.title),
    current: widgetText(row.current),
    total: widgetText(row.total),
    url: typeof row.url === 'string' ? row.url : undefined,
    date: widgetText(row.date),
    tag: widgetText(row.tag),
    status: typeof row.status === 'string' ? row.status : undefined,
  }
}

type WidgetRow = Partial<ReturnType<typeof readWidgetRow>>
type WidgetData = WidgetRow[] | { items: WidgetRow[]; status?: string }

function normalizeWidgetData(json: unknown): WidgetData {
  if (Array.isArray(json)) return json.map(readWidgetRow)
  if (json === null) throw new Error('invalid-widget-response')
  if (isWidgetRecord(json) && Array.isArray(json.items)) {
    return {
      items: json.items.map(readWidgetRow),
      status: typeof json.status === 'string' ? json.status : undefined,
    }
  }
  return [readWidgetRow(json)]
}

/** 有界读 JSON：先看 content-length，再流式累计字节，超限抛错 */
async function readWidgetJsonLimited(res: Response): Promise<unknown> {
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (Number.isFinite(declared) && declared > MAX_WIDGET_RESPONSE_BYTES) {
    throw new Error('response-too-large')
  }
  if (!res.body) {
    const text = await res.text()
    if (text.length > MAX_WIDGET_RESPONSE_BYTES) throw new Error('response-too-large')
    return JSON.parse(text) as unknown
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > MAX_WIDGET_RESPONSE_BYTES) {
        await reader.cancel().catch(() => { /* 取消失败无碍：下行即抛超限错误终止读取 */ return undefined })
        throw new Error('response-too-large')
      }
      chunks.push(value)
    }
  }
  const merged = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    merged.set(c, offset)
    offset += c.byteLength
  }
  return JSON.parse(new TextDecoder().decode(merged)) as unknown
}

/**
 * 声明式微组件：按配置从接口或静态条目取数渲染 KPI 网格等布局，定时刷新。
 * @param config 小组件配置
 * @param titleProp 标题
 * @param onConfigure 配置回调
 * @returns 声明式微组件
 */
export function DeclarativeWidget({ config, title: titleProp, onConfigure }: DeclarativeWidgetProps) {
  const title = titleProp || config?.title || '声明式微组件'
  const layout = config?.layout || 'kpi-grid'
  const endpoint = config?.endpoint
  const items = config?.items
  const intervalSec = Math.max(10, config?.refreshIntervalSeconds || 60)

  const [loading, setLoading] = useState(false)
  const [data, setData] = useState<WidgetData>(config?.items || [])
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)

  // 包装形态 {status, items:[...]}：items 作数据列，顶层 status 供 status-badge 读取
  const wrapperStatus = !Array.isArray(data) && typeof data.status === 'string' ? data.status : undefined
  const dataList = Array.isArray(data) ? data : Array.isArray(data.items) ? data.items : []
  // 空态门控：无数据、非加载中、无错误时才显示空态（取数中不闪烁）
  // status-badge 有状态报告时不走空态（items 为空也要显状态）
  const isEmpty = !loading && !errorMsg && dataList.length === 0 && !(layout === 'status-badge' && (wrapperStatus || config?.status))

  const abortRef = useRef<AbortController | null>(null)
  // D-12：连续失败计数，驱动轮询退避（间隔 ×2^n，上限 5 分钟）
  const failureStreakRef = useRef(0)
  const [failureStreak, setFailureStreak] = useState(0)

  const fetchData = useCallback(async () => {
    if (!endpoint) {
      if (items) setData(items)
      return
    }

    if (!isSameOriginWidgetEndpoint(endpoint)) {
      setErrorMsg('仅支持站内数据源：第三方接口请先经站内代理')
      return
    }

    abortRef.current?.abort()
    const ctrl = new AbortController()
    abortRef.current = ctrl
    const timeoutId = setTimeout(() => ctrl.abort(), 10_000)
    setLoading(true)
    setErrorMsg(null)

    try {
      const res = await fetch(endpoint, { cache: 'no-store', signal: ctrl.signal })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = await readWidgetJsonLimited(res)
      setData(normalizeWidgetData(json))
      setLastUpdated(new Date())
      failureStreakRef.current = 0
      setFailureStreak(0)
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError') {
        failureStreakRef.current += 1
        setFailureStreak(failureStreakRef.current)
        setErrorMsg((err as Error)?.message === 'response-too-large' ? '数据源响应过大，已拒绝加载' : '数据拉取失败')
      }
    } finally {
      clearTimeout(timeoutId)
      setLoading(false)
    }
  }, [endpoint, items])

  useEffect(() => {
    fetchData()
    if (!endpoint) return
    // D-12：页面不可见时暂停轮询（切回可见立即补拉一次）；连续失败指数退避，
    // 间隔 ×2^failureStreak，上限 5 分钟，避免对故障源持续打点。
    let timer: ReturnType<typeof setTimeout> | null = null
    const schedule = () => {
      const backoffSec = Math.min(intervalSec * 2 ** failureStreakRef.current, 300)
      timer = setTimeout(() => {
        if (!document.hidden) fetchData()
        schedule()
      }, backoffSec * 1000)
    }
    schedule()
    const onVisibility = () => {
      if (!document.hidden) fetchData()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      abortRef.current?.abort()
    }
  }, [fetchData, endpoint, intervalSec, failureStreak])

  return (
    <div className="h-full w-full flex flex-col p-4 bg-card/60 backdrop-blur-md rounded-2xl border border-border/80 text-card-foreground select-none overflow-hidden group">
      {/* 头部 */}
      <div className="flex items-center justify-between pb-3 border-b border-border/60">
        <div className="flex items-center gap-2">
          <div className="h-7 w-7 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
            <Layers className="h-4 w-4" />
          </div>
          <div>
            <h4 className="text-xs font-semibold tracking-tight text-foreground line-clamp-1">
              {title}
            </h4>
            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <ShieldCheck className="h-2.5 w-2.5 text-emerald-500" />
              <span>声明式安全沙箱</span>
            </div>
          </div>
        </div>

        {endpoint && (
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6 rounded-md text-muted-foreground hover:text-foreground"
            onClick={fetchData}
            disabled={loading}
            title="刷新数据"
            aria-label="刷新数据"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin text-primary' : ''}`} />
          </Button>
        )}
      </div>

      {/* 内容区域 */}
      <div className="flex-1 overflow-y-auto py-3">
        {errorMsg ? (
          <div className="h-full flex items-center justify-center gap-1.5 text-xs text-destructive-text">
            <AlertCircle className="h-4 w-4" />
            <span>{errorMsg}</span>
          </div>
        ) : isEmpty ? (
          <WidgetEmptyState onConfigure={onConfigure} />
        ) : layout === 'kpi-grid' ? (
          <div className="grid grid-cols-2 gap-2.5 h-full items-center">
            {dataList.map((kpi, idx) => (
              <div
                key={idx}
                className="p-2.5 rounded-xl border border-border/60 bg-muted/40 flex flex-col justify-between"
              >
                <span className="text-[11px] font-medium text-muted-foreground line-clamp-1">
                  {kpi.label}
                </span>
                <div className="flex items-baseline gap-1 my-1">
                  <span className="text-lg font-bold text-foreground tracking-tight">
                    {kpi.value}
                  </span>
                  {kpi.unit && <span className="text-[10px] text-muted-foreground">{kpi.unit}</span>}
                </div>
                {kpi.trendValue && (
                  <div
                    className={`flex items-center gap-0.5 text-[10px] font-medium ${
                      kpi.trend === 'up'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : kpi.trend === 'down'
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-muted-foreground'
                    }`}
                  >
                    {kpi.trend === 'up' && <TrendingUp className="h-2.5 w-2.5" />}
                    {kpi.trend === 'down' && <TrendingDown className="h-2.5 w-2.5" />}
                    <span>{kpi.trendValue}</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : layout === 'key-value' ? (
          <div className="space-y-2">
            {dataList.map((kv, idx) => (
              <div
                key={idx}
                className="flex items-center justify-between p-2 rounded-lg bg-muted/30 border border-border/40 text-xs"
              >
                <span className="text-muted-foreground font-medium">{kv.key}</span>
                <span
                  className={`font-semibold ${
                    kv.highlight ? 'text-primary' : 'text-foreground'
                  }`}
                >
                  {kv.value}
                </span>
              </div>
            ))}
          </div>
        ) : layout === 'progress-bar' ? (
          <div className="space-y-3">
            {dataList.map((prog, idx) => {
              const pct = Math.min(100, Math.round((Number(prog.current) / Math.max(1, Number(prog.total))) * 100))
              return (
                <div key={idx} className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="font-medium text-foreground">{prog.title}</span>
                    <span className="text-muted-foreground">
                      {prog.current} / {prog.total} {prog.unit || ''} ({pct}%)
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-muted rounded-full overflow-hidden">
                    <div
                      className="h-full bg-primary rounded-full transition-all duration-500"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        ) : layout === 'feed-list' ? (
          <div className="space-y-2">
            {dataList.map((item, idx) => {
              const safeHref = isSafeWidgetUrl(item.url) ? item.url! : '#'
              return (
                <a
                  key={idx}
                  href={safeHref}
                  target={safeHref !== '#' ? '_blank' : undefined}
                  rel="noopener noreferrer"
                  className="block p-2 rounded-lg bg-muted/30 hover:bg-accent border border-border/40 hover:border-primary/30 transition-all text-xs group/item"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-foreground group-hover/item:text-primary transition-colors line-clamp-1">
                      {item.title}
                    </span>
                    {item.tag && (
                      <Badge variant="outline" className="text-[10px] px-1 py-0 h-4">
                        {item.tag}
                      </Badge>
                    )}
                  </div>
                  {item.date && (
                    <span className="text-[10px] text-muted-foreground mt-0.5 block">
                      {item.date}
                    </span>
                  )}
                </a>
              )
            })}
          </div>
        ) : dataList.length > 0 || (layout === 'status-badge' && (wrapperStatus || config?.status)) ? (
          // status-badge：状态断言必须有数据源支撑——取 config.status 或数据首项的
          // status 字段；degraded/maintenance 如实呈现，未知/缺失显中性态，
          // 绝不因「有数据」就断言运行正常
          (() => {
            // 实时 payload 优先于静态配置：顶层状态 → 首项状态 → config.status。
            const firstStatus = dataList[0]?.status
            const payloadStatus = wrapperStatus ?? (typeof firstStatus === 'string' ? firstStatus : undefined)
            const effectiveStatus = payloadStatus ?? config?.status
            const view = effectiveStatus === 'operational'
              ? { title: '系统运行正常', desc: '数据源报告状态正常', cls: 'bg-success/10 border-success/20 text-success-foreground' }
              : effectiveStatus === 'degraded'
                ? { title: '系统降级运行', desc: '数据源报告部分功能降级', cls: 'bg-pinned/10 border-pinned/20 text-pinned-foreground' }
                : effectiveStatus === 'maintenance'
                  ? { title: '系统维护中', desc: '数据源报告正在维护', cls: 'bg-info/10 border-info/20 text-info-foreground' }
                  : { title: '状态未知', desc: '数据源未报告运行状态', cls: 'bg-muted/40 border-border text-muted-foreground' }
            return (
              <div className="h-full flex flex-col items-center justify-center space-y-2">
                <div className={`h-10 w-10 rounded-full border flex items-center justify-center ${view.cls}`}>
                  {effectiveStatus === 'operational' ? <CheckCircle2 className="h-5 w-5" /> : <AlertCircle className="h-5 w-5" />}
                </div>
                <div className="text-center">
                  <h5 className="text-sm font-semibold text-foreground">{view.title}</h5>
                  <p className="text-[11px] text-muted-foreground">{view.desc}</p>
                </div>
              </div>
            )
          })()
        ) : (
          // 取数中且无数据：不断言运行正常，也不闪空态，给中性加载态
          <div className="h-full flex items-center justify-center">
            <span className="text-xs text-muted-foreground">正在加载…</span>
          </div>
        )}
      </div>

      {/* 底部更新状态 */}
      {lastUpdated && (
        <div className="pt-2 text-[10px] text-muted-foreground text-right border-t border-border/40">
          已更新于 {lastUpdated.toLocaleTimeString(undefined, { timeZone: 'Asia/Shanghai' })}
        </div>
      )}
    </div>
  )
}
