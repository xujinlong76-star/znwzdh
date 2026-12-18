'use client'

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { hubGet } from '@/lib/navhub-api/core'

const states: Record<string, string> = {
  pending: '排队', running: '运行', done: '成功', failed: '失败',
  cancelling: '正在取消', cancelled: '已取消', retrying: '待重试',
}

export function VisualJobDetail() {
  const key = useSearchParams().get('job')
  const id = key && /^[A-Za-z0-9_-]{1,100}$/.test(key) ? key : null
  const [detail, setDetail] = useState<{ id: string; status: string; durationMs?: number } | 'error' | null>(null)
  useEffect(() => {
    if (!id) return
    let live = true
    void hubGet<{ id: string; status: string; durationMs?: number }>('/api/jobs/' + id)
      .then(job => { if (live) setDetail(job ?? 'error') })
      .catch(() => { if (live) setDetail('error') })
    return () => { live = false }
  }, [id])
  if (!id) return null
  return <section className="border bg-card p-4 text-card-foreground" aria-label="任务详情">
    <h2 className="font-semibold">任务详情</h2>
    {detail === 'error' ? <p role="alert" className="text-sm">该任务不存在或暂不可读。</p> :
      detail?.id === id ? <p className="text-sm">状态：{Object.hasOwn(states, detail.status) ? states[detail.status] : '未分类'}{detail.durationMs ? ' · ' + detail.durationMs + ' ms' : ''}</p> :
      <p className="text-sm">正在读取任务详情…</p>}
  </section>
}
