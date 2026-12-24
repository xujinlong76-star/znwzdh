'use client';

/**
 * 卡片决策信号（首页/分类卡 + /sites 目录卡回填）：按站点 id 批量取
 * 价格分面 + 分类名次分位 + 健康趋势摘要 + 服务端单源信任徽标子集
 * （POST /api/sites/decision-batch），
 * 口径与详情页单站 decision 逐字一致。
 *
 * 为什么客户端批量取而不是 SSR 全量下发：全站 6000+ 站点的信号进
 * flight 会打穿首屏 HTML 预算（见 sites-directory 的 4.6MB 教训）；
 * 客户端按「当前真正渲染的卡」取数，HTML 零增量、JS 只多一个 hook。
 * 无数据诚实无信号：signals 里没有的 id、为 null 的字段一律不渲染。
 */
import { useEffect, useState } from 'react'
import { anonHeaders, hubUrl } from './navhub-api/core';
import { getAnonId } from './identity'
import type { SiteDecisionBatchResponse } from './rest-contracts.generated'
import { clampRank, rankPercentile } from './site-counts'
import type { SiteSignalsStatus } from './trust-badge'
import { resolveHealthFreshness } from './site-health'

export type { SiteSignalsStatus }

export type SiteCardSignal = SiteDecisionBatchResponse['signals'][string]

const BATCH_LIMIT = 200

/** 模块级缓存：同一站点在首页多分类/目录筛选间复用，不重复请求 */
const cache = new Map<string, SiteCardSignal>()
const inflight = new Map<string, Promise<boolean>>()

async function fetchChunk(ids: string[]): Promise<boolean> {
  const res = await fetch(hubUrl('/api/sites/decision-batch'), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...anonHeaders(getAnonId()) },
    body: JSON.stringify({ ids }),
  })
  if (!res.ok) return false
  const body = (await res.json().catch(() => {
    // 响应体不是合法 JSON 时按无信号处理：与下方 body 为空的回落同路
    return null
  })) as SiteDecisionBatchResponse | null
  if (!body || typeof body !== 'object' || !body.signals) return false
  for (const [id, signal] of Object.entries(body.signals)) {
    cache.set(id, signal)
  }
  return true
}

/**
 * 批量取信号（去重 + 分片 200 + 在途合并）。返回是否全部成功，调用方
 * 据此区分加载中/就绪/失败（筛选竞态 G01：未 ready 不得判定空列表）。
 * 取数失败卡片照常渲染、只是没有信号行，不放大成页面错误。
 */
export async function fetchSiteSignals(ids: string[]): Promise<boolean> {
  const missing = [...new Set(ids.filter(Boolean))].filter((id) => !cache.has(id))
  if (missing.length === 0) return true
  const chunks: string[][] = []
  for (let i = 0; i < missing.length; i += BATCH_LIMIT) {
    chunks.push(missing.slice(i, i + BATCH_LIMIT))
  }
  const results = await Promise.all(
    chunks.map((chunk) => {
      const key = chunk.join(',')
      let p = inflight.get(key)
      if (!p) {
        p = fetchChunk(chunk)
          .catch(() => {
            // 取数失败：卡片照常渲染、只是没有信号行（见函数头注释）
            return false
          })
          .finally(() => inflight.delete(key))
        inflight.set(key, p)
      }
      return p
    }),
  )
  return results.every(Boolean)
}

function snapshot(ids: string[]): Map<string, SiteCardSignal> {
  const out = new Map<string, SiteCardSignal>()
  for (const id of ids) {
    const s = cache.get(id)
    if (s) out.set(id, s)
  }
  return out
}

/**
 * 带加载/就绪/失败状态的批量信号 hook（供信任筛选时序保护使用）：
 * 区分 loading / ready / error，信号未到时点击「有信任依据」不得误现
 * 空列表（G01，判定走 isTrustFilterSettled）。seed 为服务端已下发的
 * 信号（/sites 当前页），先渲染 seed、取数回来后以批量结果为准。
 */
export function useSiteSignalsWithStatus(
  ids: string[],
  options: { enabled?: boolean; seed?: Record<string, SiteCardSignal> } = {},
): { signals: Map<string, SiteCardSignal>; status: SiteSignalsStatus; retry: () => void } {
  const enabled = options.enabled ?? true
  const seed = options.seed
  const [reloadTick, setReloadTick] = useState(0)
  const [signals, setSignals] = useState<Map<string, SiteCardSignal>>(() => {
    const out = snapshot(ids)
    if (seed) {
      for (const [id, s] of Object.entries(seed)) {
        if (!out.has(id)) out.set(id, s)
      }
    }
    return out
  })
  const [status, setStatus] = useState<SiteSignalsStatus>(() => {
    if (!enabled || ids.length === 0) return 'idle'
    return ids.every((id) => cache.has(id)) ? 'ready' : 'loading'
  })
  const idsKey = ids.join(',')

  useEffect(() => {
    if (!enabled || ids.length === 0) {
      setStatus('idle')
      return
    }
    if (ids.every((id) => cache.has(id))) {
      setSignals(snapshot(ids))
      setStatus('ready')
      return
    }
    let cancelled = false
    setStatus('loading')
    void fetchSiteSignals(ids).then((ok) => {
      if (cancelled) return
      setSignals((prev) => {
        const next = snapshot(ids)
        // seed 中批量未返回的（不可见等）保留 seed 展示，不闪退
        if (seed) {
          for (const [id, s] of Object.entries(seed)) {
            if (!next.has(id) && prev.has(id)) next.set(id, s)
          }
        }
        return next
      })
      setStatus(ok ? 'ready' : 'error')
    })
    return () => {
      cancelled = true
    }
    // idsKey 是 ids 的内容指纹；seed 只作首帧种子，不参与重取
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, idsKey, reloadTick])

  const retry = () => setReloadTick((n) => n + 1)
  return { signals, status, retry }
}

/**
 * 信号 hook：enabled 为 false 时不取数（首页分类区用视口可见性门控，
 * 避免首屏为屏外分类发请求）。
 */
export function useSiteSignals(
  ids: string[],
  options: { enabled?: boolean; seed?: Record<string, SiteCardSignal> } = {},
): Map<string, SiteCardSignal> {
  return useSiteSignalsWithStatus(ids, options).signals
}

export interface SignalHealthDisplay {
  label: string
  tone: 'ok' | 'warn' | 'error'
}

/**
 * T3-INC 健康分层展示（2026-12-18，内容质量审计 §1 冻结口径）。
 *
 * 为什么独立于 signalHealthDisplay：既有 A-11 趋势文案（稳定可达/持续不可达）
 * 只看 ok+trend，无法区分「本地拦截/站点拒抓/服务端异常/未巡检」——
 * 它们同为 health.ok=false，但产品语义完全不同。§1 明确 health_ok=0
 * 不是死链证据，B/C/D/E 一律不得显示「已失效/不可用」。
 *
 * 判据按 error 文本 + health_ok 组合：
 * - B：error 含「受保护地址/受保护网段/本地拦截」→「巡检受限，未验证」
 * - C：error 含 BOT_BLOCKED →「站点在线，拒绝巡检」
 * - D/E：其它 error 或无 error →「巡检异常」
 * - A（ok=true）：不套用受限文案，返回 null（由 trendDisplay 呈现）
 */
export function healthLayerDisplay(
  health: { ok: boolean; error?: string | null },
): SignalHealthDisplay | null {
  if (health.ok) return null
  const err = health.error ?? ''
  if (/受保护地址|受保护网段|本地拦截/.test(err)) {
    return { label: '巡检受限，未验证', tone: 'warn' }
  }
  if (/BOT_BLOCKED/.test(err)) {
    return { label: '站点在线，拒绝巡检', tone: 'warn' }
  }
  return { label: '巡检异常', tone: 'warn' }
}

/**
 * 健康点展示：未巡检（ok=null）不渲染；有趋势报趋势词（与详情页
 * trendDisplay 同词），趋势不足只报当前可达状态，不造趋势。
 */
export function signalHealthDisplay(
  health: SiteCardSignal['health'],
  now: number = Date.now(),
): SignalHealthDisplay | null {
  if (health.ok === null) return null
  // 新鲜度降级（线226 D4）：stale 必须在 trend 判断之前——含 seed 形
  // （checks:0/trend:null）与 stale+down/flaky，统一「巡检已过期」warn，
  // 不报绿「稳定可达/可访问」；unchecked+ok 无巡检事实，不渲染。
  // freshness 取契约字段，缺失按 lastCheckedAt+now 自算（与详情同口径）。
  const freshness = resolveHealthFreshness(health, now)
  if (freshness === 'unchecked') return null
  if (freshness === 'stale') return { label: '巡检已过期', tone: 'warn' }
  // 并集口径（A-11 × 健康口径统一）：最新一次结果为准——最新成功+历史差
  // 报「历史可达率低 · 最近已恢复」（不是持续不可达）；最新失败+历史稳
  // 报「最近一次异常」（不是稳定可达）。
  if (health.trend === 'stable') {
    return health.ok ? { label: '稳定可达', tone: 'ok' } : { label: '最近一次异常', tone: 'warn' }
  }
  if (health.trend === 'flaky') return { label: '时好时坏', tone: 'warn' }
  if (health.trend === 'down') {
    return health.ok
      ? { label: '历史可达率低 · 最近已恢复', tone: 'warn' }
      : { label: '持续不可达', tone: 'error' }
  }
  return health.ok ? { label: '可访问', tone: 'ok' } : { label: '检测异常', tone: 'error' }
}

/** 排序位文案：分位只在服务端给了（分类总数>=10）时才拼；编辑排序口径（A-11） */
export function rankSignalText(rank: SiteCardSignal['categoryRank']): string | null {
  // 排名不超总量 + 分位唯一公式（与详情页 rankDisplay 同源）。
  const clamped = clampRank(rank)
  if (!clamped) return null
  const base = `本分类排序第 ${clamped.rank} 位`
  const percentile = rankPercentile(clamped.rank, clamped.total)
  if (percentile === null) return base
  return `${base} · 排在 ${percentile.toFixed(1)}% 之前`
}
