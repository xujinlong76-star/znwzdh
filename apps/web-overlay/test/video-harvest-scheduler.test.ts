import { afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  afterAll } from 'vitest'

vi.mock('@/lib/github', () => ({
  getFileContent: vi.fn(),
  commitFile: vi.fn(),
  getStorageVersion: vi.fn(),
  readStorageFresh: vi.fn(),
}))

import { isLongRunningPath } from '../src/lib/hub-proxy'
import {
  DEFAULT_VIDEO_HARVEST_SCHEDULE,
  getVideoHarvestSchedulerStatus,
  readVideoHarvestScheduleConfig,
  resetVideoHarvestSchedulerForTest,
  startVideoHarvestScheduler,
  stopVideoHarvestScheduler,
} from '../src/lib/video-harvest-scheduler'
import { parseTedRssItems, resetTedRssCacheForTest } from '../src/lib/video-multi-platform-harvester'

// mock 卫生兜底：isolate:false 下同 worker 的后续文件会看到本文件留下的
// 跨模块 mock 与 process.env 改写，这里统一清掉。
afterAll(() => {
  vi.resetModules();
});

describe('video-harvest-scheduler 自动采集进程内调度器', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    resetVideoHarvestSchedulerForTest()
    resetTedRssCacheForTest()
  })

  afterEach(() => {
    stopVideoHarvestScheduler()
    vi.useRealTimers()
  })

  it('环境变量读取与上下界钳制正确', () => {
    expect(readVideoHarvestScheduleConfig({})).toEqual(DEFAULT_VIDEO_HARVEST_SCHEDULE)

    const custom = readVideoHarvestScheduleConfig({
      VIDEO_HARVEST_SCHEDULER_ENABLED: 'false',
      VIDEO_HARVEST_INTERVAL_MS: '1000', // 低于 15min 下限
      VIDEO_HARVEST_INITIAL_DELAY_MS: '999999999', // 高于 2h 上限
      VIDEO_HARVEST_MODE: 'policy',
      VIDEO_HARVEST_MAX_ADDITIONS: '999', // 高于 50 上限
    })
    expect(custom.enabled).toBe(false)
    expect(custom.intervalMs).toBe(15 * 60 * 1000)
    expect(custom.initialDelayMs).toBe(2 * 60 * 60 * 1000)
    expect(custom.mode).toBe('policy')
    expect(custom.maxAdditionsPerCycle).toBe(50)
  })

  it('enabled=false 时不启动定时器', () => {
    const runner = vi.fn()
    const res = startVideoHarvestScheduler({
      config: { ...DEFAULT_VIDEO_HARVEST_SCHEDULE, enabled: false },
      runner,
    })
    expect(res).toEqual({ started: false, reason: 'disabled' })
    expect(getVideoHarvestSchedulerStatus().started).toBe(false)
    vi.advanceTimersByTime(60 * 60 * 1000)
    expect(runner).not.toHaveBeenCalled()
  })

  it('按首轮延迟与周期真实触发 runner，且单飞护栏阻止并发叠加', async () => {
    const gate: { resolve: (() => void) | null } = { resolve: null }
    const runner = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            gate.resolve = () => resolve({ ok: true, addedCount: 3, summary: '策略采集 +3' })
          }),
      )
      .mockResolvedValue({ ok: true, addedCount: 2, summary: '策略采集 +2' })

    const res = startVideoHarvestScheduler({
      config: {
        enabled: true,
        initialDelayMs: 1000,
        intervalMs: 5000,
        mode: 'hybrid',
        maxAdditionsPerCycle: 10,
      },
      runner,
    })
    expect(res.started).toBe(true)

    // 首轮触发
    await vi.advanceTimersByTimeAsync(1000)
    expect(runner).toHaveBeenCalledTimes(1)
    expect(getVideoHarvestSchedulerStatus().running).toBe(true)

    // 第一轮未完成时再过一个周期，单飞跳过
    await vi.advanceTimersByTimeAsync(5000)
    expect(runner).toHaveBeenCalledTimes(1)

    // 完成第一轮，刷新 Promise 链（then -> catch -> finally）后下一周期正常触发第二轮
    gate.resolve?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(getVideoHarvestSchedulerStatus().running).toBe(false)
    expect(getVideoHarvestSchedulerStatus().lastOutcome).toContain('策略采集 +3')

    await vi.advanceTimersByTimeAsync(5000)
    expect(runner).toHaveBeenCalledTimes(2)
  })
})

describe('BFF hub-proxy 长耗时白名单与 TED 官方 CDN RSS 解析', () => {
  it('采集立即执行与试采探针命中 120s 长耗时白名单，普通列表保持默认超时', () => {
    expect(isLongRunningPath(['admin', 'crawl-sources', 'src-123', 'run'], 'POST')).toBe(true)
    expect(isLongRunningPath(['admin', 'crawl', 'probe-preview'], 'POST')).toBe(true)
    expect(isLongRunningPath(['admin', 'crawl-sources'], 'GET')).toBe(false)
    expect(isLongRunningPath(['admin', 'crawl', 'health-summary'], 'GET')).toBe(false)
  })

  it('parseTedRssItems 准确提取标题、演讲者、时长、封面与 HTTPS 链接', () => {
    const sampleXml = `<?xml version="1.0" encoding="utf-8"?>
      <rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">
        <channel>
          <item>
            <title><![CDATA[The future of AI governance | Vitalik Buterin]]></title>
            <pubDate>Mon, 07 Dec 2026 16:00:00 GMT</pubDate>
            <itunes:duration>18:13</itunes:duration>
            <guid isPermaLink="false">abc123</guid>
            <link>http://go.ted.com/vitalikbuterin</link>
            <itunes:image href="https://assets.pippa.io/cover.png"/>
            <description><![CDATA[<p>Exploring AI and open governance.</p>]]></description>
          </item>
        </channel>
      </rss>`
    const items = parseTedRssItems(sampleXml, 10)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      slug: 'vitalikbuterin',
      title: 'The future of AI governance',
      speaker: 'Vitalik Buterin',
      canonicalUrl: 'https://go.ted.com/vitalikbuterin',
      duration: 18 * 60 + 13,
      thumbnail: 'https://assets.pippa.io/cover.png',
      description: 'Exploring AI and open governance.',
    })
    expect(items[0]?.publishedAt).toBe('2026-12-07T16:00:00.000Z')
  })
})
