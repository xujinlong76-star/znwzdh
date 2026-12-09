'use client'

import { useState } from 'react'
import { Activity, Radar, SearchCheck, AlertTriangle, CheckCircle2, XCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { hubSend } from '@/lib/navhub-api'
import { safeHref } from '@/lib/safe-url'

export type CrawlHealthSummary = {
  ok: boolean
  generatedAt: number
  siteCrawl: {
    totalSources: number
    enabledSources: number
    failedSources: number
    lastRunAt: number | null
  }
  hotlist: {
    coveredCount: number
    okCount: number
    unconfiguredCount: number
    failedCount: number
    sources: Array<{
      id: string
      name: string
      covered: boolean
      status: string
      itemCount: number
      fetchedAt: number | null
      lastError: string | null
    }>
  }
  drama: {
    calendarEntries: number
    calendarFetchedAt: number | null
    rankingsFetchedAt: number | null
    rankingsLists: Record<string, number>
  }
  latestJobs: Record<string, { status: string; error: string | null; updatedAt: number }>
}

type ProbeResult = {
  ok: boolean
  url: string
  finalUrl: string | null
  status: number | null
  contentType: string | null
  charset: string | null
  durationMs: number
  ssrfBlocked: boolean
  robotsAllowed: boolean
  detectedKind: 'sitemap' | 'rss' | 'page'
  metadata: {
    title: string | null
    description: string | null
    icon: string | null
    canonicalUrl: string | null
    lang: string | null
  } | null
  excerpt: string
  tokenCount: number
  discoveredCount: number
  discoveredSample: Array<{ url: string; title?: string; description?: string }>
  discoveredFeeds?: Array<{ url: string; title?: string; type: 'rss' | 'atom' }>
  error: string | null
}

function fmtTime(ms: number | null): string {
  if (!ms) return '尚未运行'
  return new Date(ms).toLocaleString('zh-CN', { hour12: false })
}

export function CrawlProbePanel({
  health,
  onRegisterSource,
}: {
  health: CrawlHealthSummary | null
  onRegisterSource?: (url: string, kind: 'sitemap' | 'rss' | 'page') => void | Promise<void>
}) {
  const [probeUrl, setProbeUrl] = useState('')
  const [skipRobots, setSkipRobots] = useState(false)
  const [probing, setProbing] = useState(false)
  const [probeError, setProbeError] = useState<string | null>(null)
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null)

  const runProbe = async () => {
    const target = probeUrl.trim()
    if (!target || probing) return
    setProbing(true)
    setProbeError(null)
    try {
      const res = await hubSend<{ ok: boolean; probe: ProbeResult }>(
        '/api/hub/admin/crawl/probe-preview',
        'POST',
        { url: target, skipRobots },
      )
      setProbeResult(res.probe)
    } catch (e) {
      setProbeError(e instanceof Error ? e.message : '试采诊断请求失败')
      setProbeResult(null)
    } finally {
      setProbing(false)
    }
  }

  return (
    <div className="space-y-4">
      {health && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Activity className="h-4 w-4" />
              全站四路采集健康总览
            </CardTitle>
            <CardDescription>
              统一汇总站点发现、热榜、短剧与后台采集任务状态（快照：{fmtTime(health.generatedAt)}）
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border p-3 text-sm">
                <div className="text-xs text-muted-foreground">站点发现源</div>
                <div className="mt-1 text-lg font-semibold tabular-nums">
                  {health.siteCrawl.enabledSources} / {health.siteCrawl.totalSources} 启用
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  失败 {health.siteCrawl.failedSources} · 最近：{fmtTime(health.siteCrawl.lastRunAt)}
                </div>
              </div>
              <div className="rounded-lg border p-3 text-sm">
                <div className="text-xs text-muted-foreground">热榜 6 源</div>
                <div className="mt-1 text-lg font-semibold tabular-nums">
                  {health.hotlist.okCount} / {health.hotlist.coveredCount} 正常
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  未配密钥 {health.hotlist.unconfiguredCount} · 故障 {health.hotlist.failedCount}
                </div>
              </div>
              <div className="rounded-lg border p-3 text-sm">
                <div className="text-xs text-muted-foreground">短剧日历与榜单</div>
                <div className="mt-1 text-lg font-semibold tabular-nums">
                  日历 {health.drama.calendarEntries} 部
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  榜单 {Object.values(health.drama.rankingsLists).reduce((a, b) => a + b, 0)} 条 · {fmtTime(health.drama.calendarFetchedAt)}
                </div>
              </div>
              <div className="rounded-lg border p-3 text-sm">
                <div className="text-xs text-muted-foreground">近期采集定时任务</div>
                <div className="mt-1 text-lg font-semibold tabular-nums">
                  {Object.keys(health.latestJobs).length} 类已留痕
                </div>
                <div className="mt-1 truncate text-xs text-muted-foreground">
                  crawl_sources：{health.latestJobs.crawl_sources?.status ?? '未触发'}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {health.hotlist.sources.map((s) => (
                <span
                  key={s.id}
                  title={s.lastError ?? `${s.name}：${s.itemCount} 条`}
                  className="inline-flex items-center gap-1 rounded-md border bg-muted/40 px-2.5 py-1 text-xs"
                >
                  <span className="font-medium">{s.name}</span>
                  <span className="text-muted-foreground">
                    {s.status === 'ok'
                      ? `${s.itemCount}条`
                      : s.status === 'unconfigured'
                        ? '待配密钥'
                        : s.status === 'uncovered'
                          ? '未覆盖'
                          : s.status === 'never_run'
                            ? '未刷新'
                            : '失败'}
                  </span>
                </span>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Radar className="h-4 w-4" />
            一键试采诊断器
          </CardTitle>
          <CardDescription>
            输入任意网页、Sitemap XML 或 RSS/Atom 链接，实时检测 SSRF、robots.txt、字符集（含 GB18030）、元数据与可发现外链，不写入数据库。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              value={probeUrl}
              onChange={(e) => setProbeUrl(e.target.value)}
              placeholder="https://example.com/sitemap.xml 或 https://example.com/feed.xml"
              aria-label="一键试采诊断 URL"
              className="h-10 min-w-0 flex-1 rounded-md border bg-background px-3 text-sm"
            />
            <label className="flex min-h-10 items-center gap-2 px-1 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={skipRobots}
                onChange={(e) => setSkipRobots(e.target.checked)}
                aria-label="试采时跳过 robots 检查"
              />
              跳过 robots
            </label>
            <Button onClick={() => void runProbe()} disabled={!probeUrl.trim() || probing}>
              <SearchCheck className="mr-1.5 h-4 w-4" />
              {probing ? '诊断中…' : '试采诊断'}
            </Button>
          </div>
          {probeError && (
            <p className="flex items-center gap-2 rounded-md border border-destructive/40 p-3 text-sm text-destructive-text">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {probeError}
            </p>
          )}
          {probeResult && (
            <div className="space-y-3 rounded-lg border bg-muted/30 p-4 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                {probeResult.ok ? (
                  <span className="inline-flex items-center gap-1 font-medium text-foreground">
                    <CheckCircle2 className="h-4 w-4" /> 抓取成功
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 font-medium text-destructive-text">
                    <XCircle className="h-4 w-4" /> 抓取失败
                  </span>
                )}
                <span className="rounded bg-background px-2 py-0.5 text-xs">HTTP {probeResult.status ?? '—'}</span>
                <span className="rounded bg-background px-2 py-0.5 text-xs">类型 {probeResult.detectedKind.toUpperCase()}</span>
                <span className="rounded bg-background px-2 py-0.5 text-xs">编码 {probeResult.charset ?? '—'}</span>
                <span className="rounded bg-background px-2 py-0.5 text-xs">robots：{probeResult.robotsAllowed ? '允许' : '禁止'}</span>
                {probeResult.ssrfBlocked && (
                  <span className="rounded bg-destructive/15 px-2 py-0.5 text-xs text-destructive-text">SSRF 已拦截</span>
                )}
                <span className="rounded bg-background px-2 py-0.5 text-xs tabular-nums">{probeResult.durationMs}ms</span>
                {probeResult.ok && onRegisterSource && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="ml-auto h-7 px-2.5 text-xs"
                    onClick={() => void onRegisterSource(probeResult.finalUrl || probeResult.url, probeResult.detectedKind)}
                  >
                    一键登记为 {probeResult.detectedKind.toUpperCase()} 采集源
                  </Button>
                )}
              </div>
              {probeResult.error && <p className="text-xs text-destructive-text">{probeResult.error}</p>}
              {probeResult.metadata && (
                <div className="space-y-1 text-xs">
                  <div><strong>标题：</strong>{probeResult.metadata.title || '—'}</div>
                  <div><strong>描述：</strong>{probeResult.metadata.description || '—'}</div>
                  <div><strong>Canonical：</strong>{probeResult.metadata.canonicalUrl || '—'} · 正文词元 {probeResult.tokenCount}</div>
                </div>
              )}
              {probeResult.discoveredFeeds && probeResult.discoveredFeeds.length > 0 && (
                <div className="space-y-1.5 border-t pt-2">
                  <div className="text-xs font-medium">
                    自动发现官方 RSS / Atom 订阅源（{probeResult.discoveredFeeds.length} 个）：
                  </div>
                  <div className="space-y-1">
                    {probeResult.discoveredFeeds.map((feed) => (
                      <div key={feed.url} className="flex flex-wrap items-center justify-between gap-2 rounded bg-background px-2.5 py-1.5 text-xs">
                        <span className="min-w-0 flex-1 truncate">
                          <span className="mr-1.5 rounded bg-muted px-1 py-0.5 text-[10px] uppercase">{feed.type}</span>
                          {feed.title ? `${feed.title} — ` : ''}
                          {feed.url}
                        </span>
                        {onRegisterSource && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-[11px]"
                            onClick={() => void onRegisterSource(feed.url, 'rss')}
                          >
                            登记此 Feed
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {probeResult.discoveredCount > 0 && (
                <div className="space-y-1 border-t pt-2">
                  <div className="text-xs font-medium">发现链接 {probeResult.discoveredCount} 条（展示前 {probeResult.discoveredSample.length} 条）：</div>
                  <ul className="space-y-1 text-xs text-muted-foreground">
                    {probeResult.discoveredSample.map((link) => (
                      <li key={link.url} className="truncate">
                        <a href={safeHref(link.url)} target="_blank" rel="noopener noreferrer" className="underline">
                          {link.title ? `${link.title} — ${link.url}` : link.url}
                        </a>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
