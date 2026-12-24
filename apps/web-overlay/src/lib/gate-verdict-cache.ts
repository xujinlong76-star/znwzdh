/**
 * gate verdict 进程内缓存（线61 设计 §2 路径 A，线69 实施）。
 *
 * 背景：detail-gate 的 site/probe/category/tags/marketplace-catalog
 * 五类探针此前零缓存，每请求 cache:'no-store' 打 hub，串行挡在
 * proxy TTFB 前；hub 抖动时 fail-open 成软 200 壳 / 旧 UUID 301
 * 缺席。本模块把 similar/video 两处已上线先例的模式（只缓存 hub
 * 确认判定、fail-open 不缓存、inflight 合并）推广为通用实现，并
 * 升级为 LRU + stale-if-error + 熔断：
 *
 * - 只缓存 GateVerdict，不缓存 hub 响应体（无易变字段串话，
 *   页面 status/noindex 自判口径不受影响）；
 * - hub 确认判定才入缓存，TTL 按 verdict 分档（见常量）；
 * - 过期条目保留 stale 窗口，探针失败（传输/超时/5xx/形状异常）
 *   时回 last-known verdict 顶住抖动；无条目或 stale 过期才
 *   fail-open（绝不 fail-closed 把真实页打成真 404）；
 * - fail-open 结果永不入缓存，故障恢复后下一请求立即回真判定；
 * - 同键并发 miss 只发一次探针（inflight 合并）；
 * - 连续传输失败熔断，期间不发探针、直接回 stale/fail-open，
 *   避免超时叠加放大 API 负载；
 * - 分池上限 + LRU 淘汰，爬虫随机段污染不挤掉热站 verdict。
 *
 * 纯逻辑 + 可注入 clock（测试用），不起定时器（proxy 进程不加
 * 常驻任务），过期清理惰性进行。
 */

export type GateVerdict = 'pass' | 'notfound' | { redirect: string }

/**
 * redirect TTL 24h 的前提是 slug 冻结：update 忽略 patch.slug，
 * 改名/改 URL 不重写 slug，复活保留旧 slug（线61 §0），故
 * uuid/别名→slug 映射不可变。**若将来 slug 允许变更（推翻冻结），
 * 本常量必须同步降到 pass 档（300s）**——守卫 G11 钉住此耦合。
 */
export const GATE_REDIRECT_TTL_MS = 86_400_000
/** site pass TTL：与页面 metadata revalidate 300s 同档 */
export const GATE_SITE_PASS_TTL_MS = 300_000
/** 负缓存 TTL：新建/批准站最长 30s 后可达 */
export const GATE_NOTFOUND_TTL_MS = 30_000
/** category/tags/probe/mpcat pass TTL：与 similar/video 先例 60s 同档 */
export const GATE_SHORT_PASS_TTL_MS = 60_000
/** stale 窗口（自入缓存起算 stale 上限 = TTL + 窗口） */
export const GATE_STALE_MS = 3_600_000
export const GATE_NOTFOUND_STALE_MS = 300_000
/** 探针超时（线61 §2.3：4000 → 2500；similar/video 显式超时不变） */
export const GATE_PROBE_TIMEOUT_MS = 2_500
/** 键段长帽：segment/path 超过此长度不入缓存（仍走探针判定） */
export const GATE_MAX_KEY_SEGMENT_LENGTH = 256

/** 熔断参数：10s 窗口内连续传输失败 ≥5 次 → 打开 15s，之后 half-open 试探 1 个 */
export const GATE_BREAKER_FAILURE_THRESHOLD = 5
export const GATE_BREAKER_WINDOW_MS = 10_000
export const GATE_BREAKER_OPEN_MS = 15_000

export type GateCachePool = 'site' | 'probe' | 'category' | 'tags' | 'mpcat' | 'similar'

/** 分池上限：site 4096 > 全站约 1.3k 站 uuid+slug 双键需求，正常流量不触发淘汰 */
export const GATE_CACHE_POOL_MAX: Record<GateCachePool, number> = {
  site: 4_096,
  probe: 1_024,
  category: 512,
  tags: 1_024,
  mpcat: 64,
  similar: 512,
}

export interface GateCachePolicy {
  ttlMs(verdict: GateVerdict): number
  staleMs(verdict: GateVerdict): number
}

function isRedirect(verdict: GateVerdict): boolean {
  return typeof verdict === 'object'
}

/** site 分档：redirect 24h（slug 冻结）/ pass 300s / notfound 30s */
export const SITE_GATE_POLICY: GateCachePolicy = {
  ttlMs: (verdict) =>
    isRedirect(verdict)
      ? GATE_REDIRECT_TTL_MS
      : verdict === 'notfound'
        ? GATE_NOTFOUND_TTL_MS
        : GATE_SITE_PASS_TTL_MS,
  staleMs: (verdict) => (verdict === 'notfound' ? GATE_NOTFOUND_STALE_MS : GATE_STALE_MS),
}

/** category/tags/probe/mpcat 分档：pass 60s / notfound 30s */
export const SHORT_GATE_POLICY: GateCachePolicy = {
  ttlMs: (verdict) =>
    isRedirect(verdict)
      ? GATE_REDIRECT_TTL_MS
      : verdict === 'notfound'
        ? GATE_NOTFOUND_TTL_MS
        : GATE_SHORT_PASS_TTL_MS,
  staleMs: (verdict) => (verdict === 'notfound' ? GATE_NOTFOUND_STALE_MS : GATE_STALE_MS),
}

/**
 * similar 迁入通用实现：TTL 60s/上限 512 保持先例口径；stale 窗口
 * 给 0——lookup 失败时维持既有 fail-open 行为不变（线61 §4）。
 */
export const SIMILAR_GATE_POLICY: GateCachePolicy = {
  ttlMs: () => GATE_SHORT_PASS_TTL_MS,
  staleMs: () => 0,
}

export interface GateLoadResult {
  verdict: GateVerdict
  /** hub 是否明确确认该判定（只有确认判定入缓存；fail-open 永不缓存） */
  confirmed: boolean
  /** 传输失败/超时/5xx（计入熔断）；hub 明确回 200/404 不算 */
  transportFailure?: boolean
}

export interface GateLoadContext {
  /** 是否有 stale 条目兜底（有则探针不重试，一次失败即回 stale） */
  hasStale: boolean
}

interface CacheEntry {
  verdict: GateVerdict
  /** 入缓存时刻 */
  at: number
  /** 新鲜期截止（at + TTL） */
  freshUntil: number
  /** stale 上限截止（at + TTL + stale 窗口），超过即删除 */
  staleUntil: number
}

const pools: Record<GateCachePool, Map<string, CacheEntry>> = {
  site: new Map(),
  probe: new Map(),
  category: new Map(),
  tags: new Map(),
  mpcat: new Map(),
  similar: new Map(),
}

const inflight = new Map<string, Promise<GateVerdict>>()

export interface GateCacheStats {
  hit: number
  miss: number
  staleServed: number
  failOpen: number
  breakerOpened: number
  breakerServed: number
}

const stats: GateCacheStats = {
  hit: 0,
  miss: 0,
  staleServed: 0,
  failOpen: 0,
  breakerOpened: 0,
  breakerServed: 0,
}

export function gateCacheStats(): Readonly<GateCacheStats> {
  return { ...stats }
}

/** 测试/量测用：某池当前条目数 */
export function gateCachePoolSize(pool: GateCachePool): number {
  return pools[pool].size
}

let nowFn: () => number = () => Date.now()

/** 测试注入假时钟；传 null 恢复真实时钟 */
export function setGateCacheClockForTests(fn: (() => number) | null): void {
  nowFn = fn ?? (() => Date.now())
}

// 熔断状态（全池共享：hub 是同一个上游，抖动不分探针类型）
let failureTimes: number[] = []
let breakerOpenUntil = 0
let halfOpenProbeInFlight = false

/** 测试隔离：清空全部池/inflight/熔断/计数器 */
export function resetGateVerdictCacheForTests(): void {
  for (const pool of Object.values(pools)) pool.clear()
  inflight.clear()
  failureTimes = []
  breakerOpenUntil = 0
  halfOpenProbeInFlight = false
  stats.hit = 0
  stats.miss = 0
  stats.staleServed = 0
  stats.failOpen = 0
  stats.breakerOpened = 0
  stats.breakerServed = 0
}

function touch(pool: Map<string, CacheEntry>, key: string, entry: CacheEntry): void {
  // LRU 触碰：delete+set 把条目移到 Map 尾部（最近使用）
  pool.delete(key)
  pool.set(key, entry)
}

function insertEntry(
  poolName: GateCachePool,
  key: string,
  verdict: GateVerdict,
  policy: GateCachePolicy,
  now: number,
): void {
  const pool = pools[poolName]
  const max = GATE_CACHE_POOL_MAX[poolName]
  if (!pool.has(key) && pool.size >= max) {
    // 池满先清已过 stale 上限的条目，再 LRU 淘汰最旧
    for (const [k, entry] of pool) {
      if (now >= entry.staleUntil) pool.delete(k)
    }
    while (pool.size >= max) {
      const oldest = pool.keys().next().value
      if (oldest === undefined) break
      pool.delete(oldest)
    }
  }
  const ttl = policy.ttlMs(verdict)
  pool.delete(key)
  pool.set(key, {
    verdict,
    at: now,
    freshUntil: now + ttl,
    staleUntil: now + ttl + policy.staleMs(verdict),
  })
}

function recordTransportFailure(now: number): void {
  failureTimes = failureTimes.filter((t) => now - t < GATE_BREAKER_WINDOW_MS)
  failureTimes.push(now)
  if (failureTimes.length >= GATE_BREAKER_FAILURE_THRESHOLD) {
    failureTimes = []
    breakerOpenUntil = now + GATE_BREAKER_OPEN_MS
    stats.breakerOpened += 1
    console.warn(
      `[gate-cache] breaker opened for ${GATE_BREAKER_OPEN_MS}ms after ` +
        `${GATE_BREAKER_FAILURE_THRESHOLD} transport failures`,
    )
  }
}

function recordProbeSuccess(wasHalfOpen: boolean): void {
  failureTimes = []
  if (wasHalfOpen) {
    breakerOpenUntil = 0
    console.warn('[gate-cache] breaker closed (half-open probe succeeded)')
  }
}

/**
 * 经缓存执行一次 gate 判定。
 *
 * - 新鲜命中直接回 verdict，零探针；
 * - miss/过期走 loader（同键并发合并为一次）；
 * - loader 确认判定入缓存并回该判定；
 * - loader 未确认（fail-open）不入缓存：有 stale 回 stale，
 *   无 stale 回 loader 的 fail-open verdict；
 * - 熔断打开期间不发探针：有 stale 回 stale，无则回 fallback。
 */
export async function cachedGateVerdict(
  poolName: GateCachePool,
  key: string,
  policy: GateCachePolicy,
  loader: (ctx: GateLoadContext) => Promise<GateLoadResult>,
  options?: { fallback?: GateVerdict; bypassCache?: boolean },
): Promise<GateVerdict> {
  const fallback = options?.fallback ?? 'pass'

  if (options?.bypassCache) {
    // 键段超长帽：不入缓存、仍走探针判定（防随机长段污染池），
    // 但仍受熔断约束——hub 宕机时随机长段不该绕过熔断继续打探针
    if (nowFn() < breakerOpenUntil) {
      stats.breakerServed += 1
      stats.failOpen += 1
      return fallback
    }
    let result: GateLoadResult
    try {
      result = await loader({ hasStale: false })
    } catch {
      result = { verdict: fallback, confirmed: false, transportFailure: true }
    }
    if (result.transportFailure) {
      recordTransportFailure(nowFn())
    } else {
      recordProbeSuccess(breakerOpenUntil > 0)
    }
    if (!result.confirmed) stats.failOpen += 1
    return result.verdict
  }

  const pool = pools[poolName]
  const now = nowFn()
  let entry = pool.get(key)
  if (entry && now >= entry.staleUntil) {
    pool.delete(key)
    entry = undefined
  }
  if (entry && now < entry.freshUntil) {
    touch(pool, key, entry)
    stats.hit += 1
    return entry.verdict
  }
  const staleEntry = entry

  // 同键探针已在飞：合并等待同一结果（熔断判定之前，避免 half-open
  // 试探期间同键请求被误挡成 fail-open）
  const inflightKey = poolName + '\0' + key
  const existing = inflight.get(inflightKey)
  if (existing) return existing

  // 熔断：打开期间（或 half-open 试探已在飞）不发探针
  const breakerOpen = now < breakerOpenUntil
  const halfOpenDue = !breakerOpen && breakerOpenUntil > 0
  if (breakerOpen || (halfOpenDue && halfOpenProbeInFlight)) {
    stats.breakerServed += 1
    if (staleEntry) {
      touch(pool, key, staleEntry)
      stats.staleServed += 1
      return staleEntry.verdict
    }
    stats.failOpen += 1
    return fallback
  }

  stats.miss += 1
  const isHalfOpenProbe = halfOpenDue
  if (isHalfOpenProbe) halfOpenProbeInFlight = true

  const promise = (async (): Promise<GateVerdict> => {
    let result: GateLoadResult
    try {
      result = await loader({ hasStale: staleEntry !== undefined })
    } catch {
      // loader 按约定不应抛（hubFetch 吞传输错误）；抛了按传输失败处理
      result = { verdict: fallback, confirmed: false, transportFailure: true }
    }
    const settledAt = nowFn()
    if (result.transportFailure) {
      if (isHalfOpenProbe) {
        // half-open 试探失败：再开一个窗口
        breakerOpenUntil = settledAt + GATE_BREAKER_OPEN_MS
        stats.breakerOpened += 1
        console.warn('[gate-cache] breaker re-opened (half-open probe failed)')
      } else {
        recordTransportFailure(settledAt)
      }
    } else {
      recordProbeSuccess(isHalfOpenProbe)
    }

    if (result.confirmed) {
      insertEntry(poolName, key, result.verdict, policy, settledAt)
      return result.verdict
    }
    // 未确认（fail-open）永不入缓存；有 stale 顶住抖动
    if (staleEntry && settledAt < staleEntry.staleUntil) {
      touch(pool, key, staleEntry)
      stats.staleServed += 1
      if (stats.staleServed % 100 === 1) {
        console.warn(`[gate-cache] stale verdict served pool=${poolName} (sampled)`)
      }
      return staleEntry.verdict
    }
    stats.failOpen += 1
    return result.verdict
  })()

  inflight.set(inflightKey, promise)
  try {
    return await promise
  } finally {
    inflight.delete(inflightKey)
    if (isHalfOpenProbe) halfOpenProbeInFlight = false
  }
}
