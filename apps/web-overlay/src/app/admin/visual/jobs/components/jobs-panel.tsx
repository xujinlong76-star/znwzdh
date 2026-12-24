'use client'

import dynamic from 'next/dynamic'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { safeHref } from '@/lib/safe-url'
import { VisualFrame } from '../../visual-frame'
import { useVisualSnapshot } from '../../use-visual-snapshot'

const DurationChart = dynamic(() => import('./duration-chart'), { ssr: false })
const lanes = [['queued', '排队'], ['running', '运行'], ['succeeded', '成功'], ['failed', '失败']] as const
type Group = { key: string; label: string; queued: number; running: number; succeeded: number; failed: number }
type Snapshot = {
  sampledAt: number
  sample: { jobs: number; crawl: number | null }
  capped: boolean
  groups: Group[]
  durations: { group: string; ms: number }[]
  failures: { label: string; href: string }[]
}

export function JobsPanel() {
  const state = useVisualSnapshot<Snapshot>('jobs')
  const d = state.snapshot
  const runs = d?.durations.map((item, i) => ({
    run: (d.groups.find(group => group.key === item.group)?.label ?? '任务') + ' ' + (i + 1),
    ms: item.ms,
  })) ?? []
  return <VisualFrame title="任务流水线" description="最近队列样本与有记录的执行耗时。不含排队时间，不发送任务载荷和错误明细。"
    {...state} sampledAt={d?.sampledAt}>
    {d && <>
      <section className="space-y-2" aria-label="状态泳道">
        <h2 className="font-semibold">状态泳道</h2>
        <p className="text-sm text-muted-foreground">
          队列样本 {d.sample.jobs} 条 · 采集样本 {d.sample.crawl === null ? '不可用' : d.sample.crawl + ' 条'}
          {d.capped ? ' · 已达采样上限；不是全量库存' : ''}
        </p>
        {d.sample.jobs === 0 && !d.sample.crawl
          ? <p className="border p-3 text-sm text-muted-foreground">暂无任务样本。视频临时采集和导入探针没有持久运行记录。</p>
          : <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {lanes.map(([key, label]) => <section key={key} className="min-w-0 border bg-card p-3 text-card-foreground">
              <h3 className="mb-2 font-semibold">{label}</h3>
              <dl className="space-y-1 text-sm">{d.groups.map(item => <div key={item.key} className="flex flex-wrap justify-between gap-1">
                <dt>{item.label}</dt><dd className="tabular-nums">{item[key]}</dd>
              </div>)}</dl>
            </section>)}
          </div>}
        <p className="text-sm text-muted-foreground">视频是队列中的短剧维护，探针是持久化的站点巡检。取消状态不计入上述四条泳道。</p>
      </section>
      <section className="space-y-2 border bg-card p-4 text-card-foreground" aria-label="最近执行耗时">
        <h2 className="font-semibold">最近执行耗时</h2>
        {runs.length ? <>
          <DurationChart runs={runs} />
          <details>
            <summary className="cursor-pointer text-sm">查看耗时数据（毫秒）</summary>
            <ul className="text-sm text-muted-foreground">{runs.map(item => <li key={item.run}>{item.run}：{item.ms} ms</li>)}</ul>
          </details>
        </> : <p className="text-sm text-muted-foreground">暂无保存了执行耗时的已结束任务。</p>}
      </section>
      <section className="space-y-2" aria-label="失败下钻">
        <h2 className="font-semibold">失败下钻</h2>
        {d.failures.length
          ? <ul className="flex flex-wrap gap-2">{d.failures.map((failure, i) => <li key={failure.href + i}>
            <Button variant="outline" asChild><Link href={safeHref(failure.href)}>查看{failure.label} {i + 1}</Link></Button>
          </li>)}</ul>
          : <p className="text-sm text-muted-foreground">当前样本没有失败任务。</p>}
      </section>
    </>}
  </VisualFrame>
}
