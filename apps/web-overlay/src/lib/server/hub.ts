/**
 * 服务端直连中枢的取数封装 —— 只可在 Server Component / Route Handler 里用。
 *
 * 为什么不能复用 `lib/navhub-api.ts`：那个模块是浏览器侧的，`BASE = '/api/hub'`
 * 是相对路径，在 RSC 里 fetch 会抛 `Failed to parse URL`。
 *
 * 为什么不能走 `:3000/api/sites`：web 侧没有这个路由（实测 404），rewrites 只
 * 代理 `/api/auth/*`，`/api/hub/*` 走运行时 route 转发。服务端应当直接访问中枢。
 */
import { HUB_CACHE_TAG } from '@/lib/server/hub-cache'
import { hubBaseUrl } from '@/lib/hub-base-url'
import { hubIdentitySecret, identitySignatureHeaders } from '@/lib/identity-signature'
import { buildHubUrl } from '@/lib/ssrf-guard'
import { decodeBody, MAX_UPSTREAM_RESPONSE_BYTES, readResponseLimited } from '@/lib/hub-proxy'

const HUB_BASE = hubBaseUrl()

/**
 * 内部限流豁免凭据（可选）—— 只有这一层「服务端直连中枢」可以用它。
 *
 * 为什么需要（docs/seo/ISR-ROUTES.md 5.9 实测）：中枢有全局按 IP 的 300 req/min，
 * 而本层所有取数在部署拓扑上共用同一个出口 IP。一次抓取式扫 1126 个收录页
 * ≈ 750 次/分钟，是额度的 2.5 倍 → 429 → `hubGetProbe` 判 `failed` → 详情页渲染成
 * 带 `noindex, follow` 的降级壳，而**这份壳正是会被 ISR 缓存的那一份**，
 * 等于一次全站抓取把近半数收录页刷成不可索引。
 *
 * 注意：浏览器侧的 `/api/hub/*` 代理**不得**附带这个头 —— 附上了就是把全站访客流量
 * 标成内部流量，按 IP 的限流形同虚设。这条边界由 `test/hub-internal-token.test.ts` 钉住。
 * 未配置 `NAVHUB_INTERNAL_TOKEN` 时本头不发，中枢侧零豁免，行为与历史逐字一致。
 */
const INTERNAL_TOKEN = (process.env.NAVHUB_INTERNAL_TOKEN ?? '').trim()
const BASE_HEADERS: Record<string, string> = INTERNAL_TOKEN
  ? { accept: 'application/json', 'x-navhub-internal-token': INTERNAL_TOKEN }
  : { accept: 'application/json' }

/**
 * 页面取数的默认超时。
 *
 * 为什么必须有：中枢 TCP 连上但不回包时（进程卡死、半开连接、机房黑洞），
 * 没有超时的 fetch 会一直挂着，把 RSC 渲染连同 ISR 后台再生一起拖死——
 * 运维看到的不是「降级页」而是整个详情页无响应。有界失败才能走到既有的
 * null 降级路径（`hubGetProbe` 判 failed → 渲染降级/notFound 由调用方决定）。
 *
 * 10s 是经验值：正常取数是毫秒级，10s 远大于任何健康中枢的响应时间；
 * 同时小于用户的放弃阈值，不会让一次抖动变成「页面转圈半分钟」。
 * 实时读传 `timeoutMs <= 0` 时内部 fetch 界回落到本值（限并发规格
 * 2026-12-24 唯一行为收紧点：此前挂死实时读无限等，此后 10s 判失败，
 * 与既有 null/failed 降级语义一致）；缓存读的 race 等待界仍由
 * `timeoutMs > 0` 才启用，口径不变。
 */
const DEFAULT_READ_TIMEOUT_MS = 10_000

/**
 * 有界等待：promise 在 ms 内未结算则返回 null（不取消底层操作）。
 * 供缓存读在不带 AbortSignal 的前提下界定等待时长；导出供守卫测试直测。
 */
export async function raceWithTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * hubGet 在途单飞登记（2026-12-24 治慢小步 3）。
 *
 * 病灶：缓存读靠 race 界定等待、底层 fetch 不带 AbortSignal，race 超时后
 * 底层 fetch 成孤儿继续占 socket；降级结果 cacheLife 只有 5s，api 持续慢时
 * 每轮再生再发一批孤儿、无上限叠加。登记同键在途 promise 后：并发同键合并
 * 为一次 fetch；race 超时不清登记，底层结算前同键调用复用同一孤儿、不新发；
 * 底层结算（成功/失败）即清除，下一次调用正常新发。
 *
 * 键含一切影响结果的参数：path、revalidate、extraHeaders（可能带身份头，
 * 不同身份绝不合并，防跨用户串数据）。timeoutMs 分两档：实时读
 * （revalidate<=0）时它是 fetch 的 AbortSignal 界、入键；缓存读时它只是
 * 各调用方自己的 race 等待界、不入键（合并后各按自己的界 race）。
 * 同键并发调用方共享同一解析结果对象（只读使用，与 Data Cache 命中同口径）。
 * 登记只存 promise、不读请求数据，不影响 'use cache' 可缓存性。
 */
const inflightHubGets = new Map<string, Promise<unknown>>()
const inflightHubProbes = new Map<string, Promise<HubProbe<unknown>>>()

function hubGetInflightKey(
  path: string,
  revalidate: number,
  timeoutMs: number,
  extraHeaders?: Record<string, string>,
): string {
  const headers = Object.entries(extraHeaders ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )
  return JSON.stringify([path, revalidate, revalidate <= 0 ? timeoutMs : 0, headers])
}

/**
 * hubGet 出站限并发（2026-12-24，107 线规格实施）。
 *
 * 病灶：本层故意不用 guardedFetch（保 Data Cache），走 undici 默认
 * fetch、无并发上限，#1502 连接池不覆盖这里；#1501 单飞只封同键叠加，
 * 不同键在缓存过期再生与洪峰并发再生叠加时同时涌向 api——api 越慢、
 * 在途孤儿越多，正反馈自放大。hubGetProbe 单飞（#1552）只封同键叠加，
 * 不同键仍须与 hubGet 共用同一信号量，否则是绕过上限的旁路。
 *
 * 口径：leader-only 信号量（单飞 follower 不占槽不入队）+ FIFO 有界
 * 队列 + 等待上限，队满/等超时立即降级（last-good 旧值或既有
 * null/failed），不抛错、不改公开签名。默认并发 8：正常单页扇出 1-4，
 * 8 ≈ 2-3 个页面再生全并行不排队；api 退化时队列迅速触顶降级，形成
 * 「慢时少打」负反馈。env 可调（模块加载时读一次），非法值回落默认；
 * 构建期 generateStaticParams 并行度高时可在构建环境调大并发/队列。
 * 信号量界定的是 load() 执行并发：实时读即真实出站硬上限；缓存读的
 * Data Cache 在 fetch 内部，stale 后台再生的 socket 时序由 Next 决定。
 */
function hubGetEnvInt(name: string, fallback: number, min: number, max: number): number {
  const raw = (process.env[name] ?? '').trim()
  if (!raw) return fallback
  const value = Number(raw)
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.floor(value)))
}

const HUBGET_MAX_CONCURRENCY = hubGetEnvInt('NAVHUB_HUBGET_MAX_CONCURRENCY', 8, 1, 32)
const HUBGET_QUEUE_MAX = hubGetEnvInt('NAVHUB_HUBGET_QUEUE_MAX', 24, 0, 128)
const HUBGET_QUEUE_WAIT_MS = hubGetEnvInt('NAVHUB_HUBGET_QUEUE_WAIT_MS', 2_000, 100, 10_000)
const HUBGET_LEASE_MS = hubGetEnvInt('NAVHUB_HUBGET_LEASE_MS', 15_000, 100, 120_000)
const HUBGET_LAST_GOOD_ENABLED = process.env.NAVHUB_HUBGET_LAST_GOOD !== '0'
/** 同键排队拒绝后的冷却：防降级缓存过期轮次与洪峰同键反复冲击队列。 */
const HUBGET_REJECT_COOLDOWN_MS = 1_000
const HUBGET_COOLDOWN_MAX_ENTRIES = 256
/** last-good 双账上限（条数 + 字节，LRU 淘汰）与 TTL。 */
const HUBGET_LAST_GOOD_MAX_ENTRIES = 64
const HUBGET_LAST_GOOD_MAX_BYTES = 8 * 1024 * 1024
const HUBGET_LAST_GOOD_TTL_MS = 10 * 60_000

let hubGetActive = 0
let hubGetOrphans = 0
let hubGetRejected = 0
let hubGetWaitTimeouts = 0
let hubGetLastGoodHits = 0
let hubGetLastRejectLogAt = 0

type HubGetWaiter = {
  settled: boolean
  timer: ReturnType<typeof setTimeout> | undefined
  grant: () => void
  reject: () => void
}
const hubGetQueue: HubGetWaiter[] = []
/** 同键拒绝冷却表：key -> 冷却截止时刻。有界，超限清最旧。 */
const hubGetCooldowns = new Map<string, number>()
/** last-good 旧值表：path -> 成功值。仅无身份头的缓存读可存可取。 */
const hubGetLastGood = new Map<string, { value: unknown; at: number; bytes: number }>()
let hubGetLastGoodBytes = 0

/** 拒绝计数 + 节流日志（同分钟最多 1 条汇总，无 path/身份标签）。 */
function noteHubGetRejection(): void {
  hubGetRejected += 1
  const now = Date.now()
  if (now - hubGetLastRejectLogAt >= 60_000) {
    hubGetLastRejectLogAt = now
    console.warn(
      `[hub] 出站限并发降级累计 rejected=${hubGetRejected} waitTimeouts=${hubGetWaitTimeouts} ` +
        `active=${hubGetActive} queued=${hubGetQueue.length} orphans=${hubGetOrphans}`,
    )
  }
}

/**
 * 信号量 acquire：有空槽且队列空直接占槽；否则 FIFO 入队等 waitMs；
 * 队满立即拒绝、等超时摘除拒绝。acquire 与超时竞态 exactly-once：
 * settled 标记保证唤醒与超时只有一个生效。
 */
function acquireHubGetSlot(waitMs: number): Promise<boolean> {
  if (hubGetActive < HUBGET_MAX_CONCURRENCY && hubGetQueue.length === 0) {
    hubGetActive += 1
    return Promise.resolve(true)
  }
  if (hubGetQueue.length >= HUBGET_QUEUE_MAX) {
    noteHubGetRejection()
    return Promise.resolve(false)
  }
  return new Promise<boolean>((resolve) => {
    const waiter: HubGetWaiter = {
      settled: false,
      timer: undefined,
      grant: () => {
        if (waiter.settled) return
        waiter.settled = true
        if (waiter.timer !== undefined) clearTimeout(waiter.timer)
        resolve(true)
      },
      reject: () => {
        if (waiter.settled) return
        waiter.settled = true
        const idx = hubGetQueue.indexOf(waiter)
        if (idx >= 0) hubGetQueue.splice(idx, 1)
        hubGetWaitTimeouts += 1
        noteHubGetRejection()
        resolve(false)
      },
    }
    waiter.timer = setTimeout(waiter.reject, waitMs)
    hubGetQueue.push(waiter)
  })
}

/** 释放槽位：有排队者则槽位直接转交队首（active 不变，保 FIFO），否则 active-1。 */
function releaseHubGetSlot(): void {
  const next = hubGetQueue.shift()
  if (next) {
    next.grant()
    return
  }
  hubGetActive = Math.max(0, hubGetActive - 1)
}

function hubGetInCooldown(key: string): boolean {
  const until = hubGetCooldowns.get(key)
  if (until === undefined) return false
  if (until <= Date.now()) {
    hubGetCooldowns.delete(key)
    return false
  }
  return true
}

function noteHubGetCooldown(key: string): void {
  const now = Date.now()
  hubGetCooldowns.delete(key)
  hubGetCooldowns.set(key, now + HUBGET_REJECT_COOLDOWN_MS)
  // 有界：先清过期，仍超限清最旧（Map 插入序即新旧序）
  for (const [k, until] of hubGetCooldowns) {
    if (until <= now) hubGetCooldowns.delete(k)
  }
  while (hubGetCooldowns.size > HUBGET_COOLDOWN_MAX_ENTRIES) {
    const oldest = hubGetCooldowns.keys().next().value
    if (oldest === undefined) break
    hubGetCooldowns.delete(oldest)
  }
}

/** 取 last-good 旧值（TTL 内才取；命中刷新 LRU 序）。无值返回 undefined。 */
function takeHubGetLastGood(path: string): { value: unknown } | undefined {
  if (!HUBGET_LAST_GOOD_ENABLED) return undefined
  const entry = hubGetLastGood.get(path)
  if (!entry) return undefined
  if (Date.now() - entry.at > HUBGET_LAST_GOOD_TTL_MS) {
    hubGetLastGood.delete(path)
    hubGetLastGoodBytes -= entry.bytes
    return undefined
  }
  hubGetLastGood.delete(path)
  hubGetLastGood.set(path, entry)
  hubGetLastGoodHits += 1
  return { value: entry.value }
}

/** 存 last-good 旧值：双账（64 条 + 8MiB）LRU 淘汰，单值超账不存。 */
function storeHubGetLastGood(path: string, value: unknown, bytes: number): void {
  if (!HUBGET_LAST_GOOD_ENABLED || value === null || value === undefined) return
  if (bytes > HUBGET_LAST_GOOD_MAX_BYTES) return
  const prev = hubGetLastGood.get(path)
  if (prev) {
    hubGetLastGood.delete(path)
    hubGetLastGoodBytes -= prev.bytes
  }
  hubGetLastGood.set(path, { value, at: Date.now(), bytes })
  hubGetLastGoodBytes += bytes
  while (
    hubGetLastGood.size > HUBGET_LAST_GOOD_MAX_ENTRIES ||
    hubGetLastGoodBytes > HUBGET_LAST_GOOD_MAX_BYTES
  ) {
    const oldest = hubGetLastGood.keys().next().value
    if (oldest === undefined) break
    const evicted = hubGetLastGood.get(oldest)
    hubGetLastGood.delete(oldest)
    if (evicted) hubGetLastGoodBytes -= evicted.bytes
  }
}

/**
 * 在信号量内执行一次 leader 取数。冷却命中 / 孤儿封顶（仅缓存读）/
 * 队满 / 等超时都走 degrade（不发 fetch）；拿到槽后执行 execute，
 * 槽位租约到期未结算则释放槽并登记孤儿（防挂死 fetch 永久毒化
 * 信号量），底层结算时孤儿计数回收。诚实标注：租约后真实 socket
 * 数可超上限（软上限），但孤儿总量被封顶、不再无界叠加。
 */
async function runHubGetLimited<T>(opts: {
  cooldownKey: string
  isCachedRead: boolean
  waitMs: number
  degrade: () => T
  execute: () => Promise<T>
}): Promise<T> {
  if (hubGetInCooldown(opts.cooldownKey)) {
    noteHubGetRejection()
    return opts.degrade()
  }
  // 孤儿达上限：新的缓存读直接降级不再制造孤儿；实时读自带
  // AbortSignal 有界，不受此限。
  if (opts.isCachedRead && hubGetOrphans >= HUBGET_MAX_CONCURRENCY) {
    noteHubGetRejection()
    return opts.degrade()
  }
  const granted = await acquireHubGetSlot(opts.waitMs)
  if (!granted) {
    noteHubGetCooldown(opts.cooldownKey)
    return opts.degrade()
  }
  let settled = false
  let slotReleased = false
  let orphaned = false
  const releaseOnce = () => {
    if (slotReleased) return
    slotReleased = true
    releaseHubGetSlot()
  }
  const leaseTimer = setTimeout(() => {
    if (settled) return
    orphaned = true
    hubGetOrphans += 1
    releaseOnce()
  }, HUBGET_LEASE_MS)
  ;(leaseTimer as { unref?: () => void }).unref?.()
  try {
    return await opts.execute()
  } finally {
    settled = true
    clearTimeout(leaseTimer)
    if (orphaned) hubGetOrphans = Math.max(0, hubGetOrphans - 1)
    releaseOnce()
  }
}

/**
 * 限并发可观测计数器（无 path/身份标签，防基数与隐私问题）。
 * 供守卫测试断言与日后 health 内部引用；不新增公开路由。
 */
export function hubGetConcurrencyStats(): {
  active: number
  queued: number
  orphans: number
  rejected: number
  waitTimeouts: number
  lastGoodHits: number
} {
  return {
    active: hubGetActive,
    queued: hubGetQueue.length,
    orphans: hubGetOrphans,
    rejected: hubGetRejected,
    waitTimeouts: hubGetWaitTimeouts,
    lastGoodHits: hubGetLastGoodHits,
  }
}

/**
 * 失败一律返回 null，由调用方降级：sitemap / 页面元信息不该因为一次上游抖动
 * 把整站爬虫体验打穿。
 *
 * `revalidate <= 0` 表示**不加** `next.revalidate`（实时读）。Phase 6a 起
 * 爬虫面页面（/tags、/tags/[slug]、/sites、首页）显式传 60 走 Next Data
 * Cache——注意早期注释说的「带缓存会只剩 loading 骨架」是 loading.tsx
 * 时代的坑，两个 loading 已随 Batch B 删除，缓存与 SSR 直出不再冲突。
 * admin 系列继续用默认 0（后台要实时）。
 */
type HubGetOutcome<T> = {
  value: T | null
  reason: 'ok' | 'fetch-failed' | 'queue-rejected' | 'wait-timeout'
}

/**
 * hubGet 内部实现：区分失败原因供 hubGetWithRetry 判断是否重试
 * （排队拒绝不重试，避免饱和时把排队压力翻倍）。公开 hubGet 只透 value，
 * 签名与 null 降级语义零改动。
 */
async function hubGetInternal<T>(
  path: string,
  revalidate = 0,
  timeoutMs = DEFAULT_READ_TIMEOUT_MS,
  extraHeaders?: Record<string, string>,
): Promise<HubGetOutcome<T>> {
  // last-good 资格：仅缓存读、仅无身份头（身份请求绝不存/绝不取，
  // 防跨用户串数据，与单飞键含身份头同口径）。
  const lastGoodEligible =
    revalidate > 0 && Object.keys(extraHeaders ?? {}).length === 0
  const degrade = (): HubGetOutcome<T> => {
    const hit = lastGoodEligible ? takeHubGetLastGood(path) : undefined
    return { value: hit ? (hit.value as T) : null, reason: 'queue-rejected' }
  }
  try {
    const init: RequestInit & { next?: { revalidate: number; tags: string[] } } = {
      headers: { ...BASE_HEADERS, ...(extraHeaders ?? {}) },
      // 2026-12-05 R65：redirect 必须 manual——fetch 默认跟随最多 20 跳且不复验
      // 目标 host/IP/端口；实测（/tmp/r65-probe.mjs）证实 undici 跨源重定向时
      // 会剥离 Authorization/Cookie，但会原样带走 x-navhub-internal-token 等
      // 自定义头。302 一律按失败降级为 null（调用方已有降级路径），不跟随。
      redirect: 'manual',
    }
    // 打标签是写侧失效（/api/hub 代理成功写后 revalidateTag）的前提：
    // 没有 tags 的 Data Cache 条目只能等 revalidate 窗口自然过期。
    if (revalidate > 0) init.next = { revalidate, tags: [HUB_CACHE_TAG] }
    // Cache Components：带 AbortSignal 的 fetch 在预渲染期被判为运行时数据
    // （信号使请求不可缓存化）。缓存读不带信号；实时读（revalidate<=0，只
    // 出现在 Suspense/缓存作用域内）保留超时信号。信号在拿到信号量槽位
    // 后才创建（见 loadOutcome），排队不吃 fetch 预算。
    // SSRF 2026-11-25：path 至少一处调用方带用户污点（admin/audit 的 searchParams），
    // 拼之前先校验并钉死 host。故意不用 guardedFetch：这里依赖 Next Data Cache
    //（next.revalidate/tags），守卫的 redirect 循环不透传 next 选项，改走它会改 ISR 语义；
    // host 已由 buildHubUrl 钉死，path 只能改同 host 下的路径与查询串。
    const loadOutcome = async (): Promise<HubGetOutcome<T>> => {
      try {
        if (revalidate <= 0) {
          init.signal = AbortSignal.timeout(
            timeoutMs > 0 ? timeoutMs : DEFAULT_READ_TIMEOUT_MS,
          )
        }
        const res = await fetch(buildHubUrl(HUB_BASE, path).toString(), init)
        if (!res.ok) { void res.body?.cancel().catch(() => {}); return { value: null, reason: 'fetch-failed' } }
        // 有界读 body（32MB 上限，与 /api/hub 代理同口径，SSRF-26）：超限抛
        // UpstreamBodyTooLargeError，被 catch 收敛为 fetch-failed 降级；非法 JSON 同理。
        // fetch 本身失败不取 last-good，保持既有 null 语义与问题可见性。
        const bytes = await readResponseLimited(res, MAX_UPSTREAM_RESPONSE_BYTES)
        const value = JSON.parse(decodeBody(bytes)) as T
        if (lastGoodEligible) storeHubGetLastGood(path, value, bytes.byteLength)
        return { value, reason: 'ok' }
      } catch {
        return { value: null, reason: 'fetch-failed' }
      }
    }
    // 单飞：同键已有在途（含 race 已超时、底层未结算的孤儿）直接复用，
    // 不新发 fetch、不占槽不入队（follower 永不排队，否则同键并发把
    // 队列塞满且与单飞互打）。共享 promise 永不 reject（失败收敛
    // outcome，与既有降级口径一致），race 放弃等待后也不会有
    // unhandled rejection；底层结算即清登记（只清自己这一条）。
    const key = hubGetInflightKey(path, revalidate, timeoutMs, extraHeaders)
    let shared = inflightHubGets.get(key) as Promise<HubGetOutcome<T>> | undefined
    if (!shared) {
      shared = runHubGetLimited({
        cooldownKey: key,
        isCachedRead: revalidate > 0,
        // 等待预算不超过调用方自己的界（health 探针自带 3s 界同理，
        // 不被洪峰队列堵到假报 degraded）。
        waitMs: Math.min(
          HUBGET_QUEUE_WAIT_MS,
          timeoutMs > 0 ? timeoutMs : HUBGET_QUEUE_WAIT_MS,
        ),
        degrade,
        execute: loadOutcome,
      })
      inflightHubGets.set(key, shared)
      const clear = () => {
        if (inflightHubGets.get(key) === shared) inflightHubGets.delete(key)
      }
      void shared.then(clear, clear)
    }
    // 缓存读的有界等待（2026-12-11 构建事故）：不带信号的 fetch 在中枢
    // 地址被黑洞（TCP 连上不回包）时会无限挂住，generateStaticParams 与
    // 预渲染被拖到构建超时整站构建失败。Promise.race 只界定「等多久」、
    // 不给 fetch 加信号，Cache Components 的可缓存性不受影响；超时
    // 降级为 last-good 旧值或 null 走既有降级（页面 degraded、构建
    // 回落哨兵），底层 fetch 与 Data Cache 填充继续在后台完成。
    if (timeoutMs > 0 && revalidate > 0) {
      const raced = await raceWithTimeout(shared, timeoutMs)
      if (raced) return raced
      const hit = lastGoodEligible ? takeHubGetLastGood(path) : undefined
      return { value: hit ? (hit.value as T) : null, reason: 'wait-timeout' }
    }
    return await shared
  } catch {
    return { value: null, reason: 'fetch-failed' }
  }
}

export async function hubGet<T>(
  path: string,
  revalidate = 0,
  timeoutMs = DEFAULT_READ_TIMEOUT_MS,
  extraHeaders?: Record<string, string>,
): Promise<T | null> {
  return (await hubGetInternal<T>(path, revalidate, timeoutMs, extraHeaders)).value
}

/**
 * hubGet + 失败自动重试一次（首开可用，58q8 ①）。
 *
 * 冷缓存首访时中枢可能正冷启动/抖动（5xx、连接重置、瞬时超时），
 * 单次尝试失败就降级会让用户首开看到「数据暂时不可用」并被迫手动重试，
 * 且失败结果还会被上层 'use cache' 缓存到刷新窗口。重试一次把瞬时抖动
 * 吸收在服务端；两次都失败才返回 null 走既有降级（重试有界，不放大
 * 中枢压力：失败时多打一枪、间隔 retryDelayMs）。
 * 只用于首开关键路径（/hot 榜单、/brief 取数），不改变 hubGet 本身
 * 的语义——其余调用方（sitemap/metadata/admin）的失败口径不变。
 */
export async function hubGetWithRetry<T>(
  path: string,
  revalidate = 0,
  timeoutMs = DEFAULT_READ_TIMEOUT_MS,
  retryDelayMs = 250,
): Promise<T | null> {
  const first = await hubGetInternal<T>(path, revalidate, timeoutMs)
  if (first.value !== null) return first.value
  // 排队拒绝不重试：饱和时重试等于把排队压力翻倍，且同键已记冷却，
  // 第二枪只会再降级一次。fetch 失败 / race 等待超时维持既有重试口径
  // （等待超时重试时单飞复用同一在途，不新发 fetch）。
  if (first.reason === 'queue-rejected') return null
  if (retryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
  return (await hubGetInternal<T>(path, revalidate, timeoutMs)).value
}

/** hubGetProbe 的三态结果：ok=取到数据；miss=API 确认不存在；failed=取数失败 */
export type HubProbe<T> = { status: 'ok'; data: T } | { status: 'miss' } | { status: 'failed' }

/**
 * 与 hubGet 同源，但把「API 确认不存在（HTTP 404）」与「取数失败」分开——
 * 软 404 消灭战需要这个区别：失败要降级渲染，确认不存在才 notFound()。
 * hubGet 把两者都折叠成 null，用它做存在性判定会把中枢抖动误伤成 404。
 *
 * 口径与 navhub-api 的 isNotFound 对齐（客户端侧早有同样的三分法）。
 *
 * `timeoutMs > 0` 用于「探针」这类**必须在有界时间内有结论**的调用：中枢 TCP 连上
 * 但不回包时，没有超时的 fetch 会把探针一起挂死（运维看到的不是 degraded 而是无响应）。
 * 默认 0 时实时读内部 fetch 界回落 10s（限并发规格唯一行为收紧点：
 * 此前挂死 probe 无限等，此后 10s 判 failed，与既有降级语义一致）。
 */
export async function hubGetProbe<T>(
  path: string,
  revalidate = 0,
  timeoutMs = 0,
): Promise<HubProbe<T>> {
  try {
    const init: RequestInit & { next?: { revalidate: number; tags: string[] } } = {
      headers: { ...BASE_HEADERS },
      // 与 hubGet 同口径：redirect 必须 manual（2026-12-05 R65，见上）。
      // 302 按 failed 降级，不跟随。
      redirect: 'manual',
    }
    // 与 hubGet 同口径：Data Cache 条目必须打标签，否则写侧 revalidateTag(HUB_CACHE_TAG)
    // 对探针取数无效，四类页面（站点/插件详情/作者/场景）写后最长 stale 一个 revalidate 窗口。
    if (revalidate > 0) init.next = { revalidate, tags: [HUB_CACHE_TAG] }
    // SSRF 2026-11-25：同 hubGet，path 校验 + host 钉死（见上）；失败收敛为 failed。
    // probe 同键单飞（#1552），只有 leader 与 hubGet 共用同一信号量
    // （否则是绕过一切上限的旁路）；排队拒绝判 failed、绝不伪造 miss（防软 404
    // 误伤），永不取 last-good（存在性判定不许用旧数据）。实时读内部
    // fetch 界 timeoutMs>0 ? timeoutMs : 10s，信号拿到槽位后才创建。
    const loadOutcome = async (): Promise<HubProbe<T>> => {
      try {
        if (revalidate <= 0) {
          init.signal = AbortSignal.timeout(
            timeoutMs > 0 ? timeoutMs : DEFAULT_READ_TIMEOUT_MS,
          )
        }
        const res = await fetch(buildHubUrl(HUB_BASE, path).toString(), init)
        if (res.status === 404) { void res.body?.cancel().catch(() => {}); return { status: 'miss' } }
        if (!res.ok) { void res.body?.cancel().catch(() => {}); return { status: 'failed' } }
        // 有界读 body（32MB 上限，与 /api/hub 代理同口径，SSRF-26）：超限抛
        // UpstreamBodyTooLargeError，被 catch 收敛为 failed；非法 JSON 同理。
        const bytes = await readResponseLimited(res, MAX_UPSTREAM_RESPONSE_BYTES)
        return { status: 'ok', data: JSON.parse(decodeBody(bytes)) as T }
      } catch {
        return { status: 'failed' }
      }
    }
    // 冲突裁决（242 线 rebase 过内存修复 #1552）：两边双保留——#1552 的
    // 同键单飞登记（inflightHubProbes）套在限并发外层，只有 leader 的
    // runHubGetLimited 进信号量，follower 复用同一在途 promise、不占槽
    // 不入队（与 hubGet leader-only 口径一致）；race 超时不清登记，底层
    // 结算前同键调用复用同一在途请求，结算即清（只清自己这一条）。
    const key = hubGetInflightKey(path, revalidate, timeoutMs)
    let shared = inflightHubProbes.get(key) as Promise<HubProbe<T>> | undefined
    if (!shared) {
      shared = runHubGetLimited<HubProbe<T>>({
        cooldownKey: `probe:${JSON.stringify([path, revalidate, timeoutMs])}`,
        isCachedRead: revalidate > 0,
        waitMs: Math.min(
          HUBGET_QUEUE_WAIT_MS,
          timeoutMs > 0 ? timeoutMs : HUBGET_QUEUE_WAIT_MS,
        ),
        degrade: () => ({ status: 'failed' }),
        execute: loadOutcome,
      }).catch((): HubProbe<T> => ({ status: 'failed' }))
      inflightHubProbes.set(key, shared as Promise<HubProbe<unknown>>)
      const clear = () => {
        if (inflightHubProbes.get(key) === shared) inflightHubProbes.delete(key)
      }
      void shared.then(clear, clear)
    }
    // 与 hubGet 同口径：缓存读用 race 界定等待（不带信号），超时按 failed 降级。
    if (timeoutMs > 0 && revalidate > 0) {
      return (await raceWithTimeout(shared, timeoutMs)) ?? { status: 'failed' }
    }
    return await shared
  } catch {
    return { status: 'failed' }
  }
}

/**
 * 会话吊销核对已拆到 `./hub-session-check`（edge 安全版）。
 *
 * 原因：本模块经 `@/lib/ssrf-guard` 静态 import 了 node:dns/promises、node:http、
 * node:https、node:net、node:stream、node:zlib 六个 native 模块（SSRF 钉扎与解压
 * 防护的本体）。而上游底座有 6 个 admin 页面声明 runtime='edge'，edge 页面会把
 * app/admin/layout.tsx 一起编进 edge，layout 经 auth.config 读会话又要核对吊销
 * 状态——那条链一旦经过本文件，生产构建就在 Collecting page data 阶段报
 * "Failed to load external module node:dns/promises" 直接失败。
 *
 * 这里保留再导出，是为了让既有 import 点（api/hub/[...path]/route.ts、lib/auth.ts
 * 与 6 个测试）一个字都不用改。
 */
export { hubSessionRevoked } from './hub-session-check'
