import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HealthPanel } from '../src/app/admin/visual/health/components/health-panel'
import { JobsPanel } from '../src/app/admin/visual/jobs/components/jobs-panel'

const fake = vi.hoisted(() => ({ data: null as unknown, error: '', loading: false, paused: false }))
vi.mock('../src/app/admin/visual/use-visual-snapshot', () => ({
  useVisualSnapshot: () => ({
    snapshot: fake.data, error: fake.error, loading: fake.loading, paused: fake.paused, setPaused: () => {},
  }),
}))
vi.mock('next/dynamic', () => ({ default: () => () => null }))

afterEach(() => { vi.resetModules() })

describe('管理台运维可视化：渲染真实接口形状', () => {
  it('没有上游样本就显示原因和未采集，而不是 0% 误报', () => {
    const unknown = { state: 'unknown', latencyMs: null, errorRate: null, note: '没有外部源样本' }
    fake.data = {
      sampledAt: 1, engine: 'SQLite',
      db: { state: 'ok', latencyMs: 3, errorRate: null, note: '只读探测成功' },
      hot: unknown, crawl: unknown, ai: unknown, audit: null,
    }
    const html = renderToStaticMarkup(createElement(HealthPanel))
    expect(html).toContain('系统健康拓扑')
    expect(html).toContain('没有外部源样本')
    expect(html).toContain('3 ms')
    expect(html).toContain('未采集')
    expect(html).toContain('当前无法读取巡检统计')
    expect(html).not.toContain('0.0%')
  })

  it('有样本时显示失败泳道、真实执行耗时与下钻路径', () => {
    fake.data = {
      sampledAt: 1, sample: { jobs: 1, crawl: 0 }, capped: true,
      groups: [{ key: 'probe', label: '站点巡检', queued: 0, running: 0, succeeded: 0, failed: 1 }],
      durations: [{ group: 'probe', ms: 36 }], failures: [{ label: '站点巡检', href: '/admin/jobs?job=job-1' }],
    }
    const html = renderToStaticMarkup(createElement(JobsPanel))
    expect(html).toContain('已达采样上限')
    expect(html).toContain('36 ms')
    expect(html).toContain('/admin/jobs?job=job-1')
    expect(html).toContain('失败下钻')
  })

  it('空态、错误态、暂停状态均有可读说明', () => {
    fake.data = {
      sampledAt: 1, sample: { jobs: 0, crawl: null }, capped: false, groups: [], durations: [], failures: [],
    }
    fake.paused = true
    let html = renderToStaticMarkup(createElement(JobsPanel))
    expect(html).toContain('暂无任务样本')
    expect(html).toContain('已暂停')
    fake.data = null
    fake.error = '当前会话无管理员权限，请重新登录。'
    html = renderToStaticMarkup(createElement(HealthPanel))
    expect(html).toContain('role="alert"')
    expect(html).toContain('当前会话无管理员权限')
    expect(html).not.toContain('API → 外部来源')
  })
})
