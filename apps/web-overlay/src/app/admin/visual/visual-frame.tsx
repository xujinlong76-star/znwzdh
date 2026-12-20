'use client'

import Link from 'next/link'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'

export function VisualFrame({ title, description, paused, setPaused, loading, error, sampledAt, children }: {
  title: string
  description: string
  paused: boolean
  setPaused: (next: boolean) => void
  loading: boolean
  error: string
  sampledAt?: number
  children?: ReactNode
}) {
  const sample = sampledAt === undefined ? null : new Date(sampledAt).toLocaleString('zh-CN')
  return (
    <section className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">管理台 / 运维可视化</p>
          <h1 className="text-2xl font-semibold text-foreground">{title}</h1>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        <Button type="button" variant="outline" onClick={() => setPaused(!paused)}>
          {paused ? '继续更新' : '暂停更新'}
        </Button>
      </header>
      <nav aria-label="运维可视化" className="flex flex-wrap gap-3">
        <Button variant="outline" asChild><Link href="/admin/visual/health">系统健康</Link></Button>
        <Button variant="outline" asChild><Link href="/admin/visual/jobs">任务流水线</Link></Button>
      </nav>
      <p role="status" className="text-sm text-muted-foreground">
        {paused ? '已暂停' : '可见时每 30 秒更新'}{sample ? ' · 最近采样 ' + sample : ''}
      </p>
      {loading && !children && <p role="status" className="text-sm text-muted-foreground">正在读取后台数据…</p>}
      {error && <p role="alert" className="border p-3 text-sm text-foreground">{error}{children ? ' 以下是上次成功的快照。' : ''}</p>}
      {!children && !loading && !error && <p className="border p-3 text-muted-foreground">暂时没有可显示的数据。</p>}
      {children}
    </section>
  )
}
