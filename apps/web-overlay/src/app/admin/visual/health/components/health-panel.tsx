'use client'

import { Badge } from '@/components/ui/badge'
import { VisualFrame } from '../../visual-frame'
import { useVisualSnapshot } from '../../use-visual-snapshot'

type Signal = {
  state: 'ok' | 'issue' | 'unknown'
  note: string
  latencyMs: number | null
  errorRate: number | null
}
type Snapshot = {
  sampledAt: number
  engine: string
  db: Signal
  hot: Signal
  crawl: Signal
  ai: Signal
  audit: { totalLive: number; activeCount: number; brokenCount: number; lastPatrolAt: number | null } | null
}

function Node({ label, signal }: { label: string; signal: Signal }) {
  const labels = { ok: '已观察正常', issue: '发现异常', unknown: '没有数据' }
  return <li className="min-w-0 space-y-2 border bg-card p-3 text-card-foreground">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>{label}</strong>
      <Badge variant={signal.state === 'issue' ? 'destructive' : signal.state === 'ok' ? 'default' : 'outline'}>
        {labels[signal.state]}
      </Badge>
    </div>
    <p className="text-sm text-muted-foreground">{signal.note}</p>
    <p className="text-xs text-muted-foreground">
      延迟：{signal.latencyMs === null ? '未采集' : signal.latencyMs + ' ms'} ·
      样本失败率：{signal.errorRate === null ? '未采集' : (signal.errorRate * 100).toFixed(1) + '%'}
    </p>
  </li>
}

const healthyNode = (note: string): Signal => ({ state: 'ok', note, latencyMs: null, errorRate: null })

export function HealthPanel() {
  const state = useVisualSnapshot<Snapshot>('health')
  const d = state.snapshot
  return <VisualFrame title="系统健康拓扑" description="Web、API 与数据库的最近状态，以及热榜、采集和 AI 已采集的样本。无数据不等于健康。"
    {...state} sampledAt={d?.sampledAt}>
    {d && <>
      <figure className="space-y-3">
        <figcaption className="text-sm text-muted-foreground">链路：Web → API → 数据库。外部源指标来自已记录的样本，不发起新探测。</figcaption>
        <ol aria-label="内部链路" className="grid gap-2 md:grid-cols-[1fr_auto_1fr_auto_1fr] md:items-stretch">
          <Node label="Web" signal={healthyNode('当前管理台已加载')} />
          <li aria-hidden="true" className="self-center text-muted-foreground"><span className="hidden md:inline">→</span><span className="md:hidden">↓</span></li>
          <Node label="API" signal={healthyNode('最近一次聚合接口有回应')} />
          <li aria-hidden="true" className="self-center text-muted-foreground"><span className="hidden md:inline">→</span><span className="md:hidden">↓</span></li>
          <Node label={d.engine} signal={d.db} />
        </ol>
        <p className="text-sm text-muted-foreground">API → 外部来源（历史采样）</p>
        <ul className="grid gap-2 md:grid-cols-3">
          <Node label="热榜来源" signal={d.hot} />
          <Node label="采集来源" signal={d.crawl} />
          <Node label="AI 服务" signal={d.ai} />
        </ul>
      </figure>
      <section className="space-y-2 border bg-card p-4 text-card-foreground" aria-label="链接巡检">
        <h2 className="font-semibold">链接巡检</h2>
        {d.audit && d.audit.totalLive > 0
          ? <p>站点 {d.audit.totalLive} · 活跃 {d.audit.activeCount} · 失效 {d.audit.brokenCount}</p>
          : <p className="text-sm text-muted-foreground">{d.audit ? '尚无存活站点。' : '当前无法读取巡检统计。'}</p>}
      </section>
    </>}
  </VisualFrame>
}
