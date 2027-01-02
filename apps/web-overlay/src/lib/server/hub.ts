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
 * 传 `timeoutMs <= 0` 可显式关闭（与 hubGetProbe 的口径一致）。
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
const inflightHubGets = new Map<string, Promise<HubResult<unknown>>>()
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
 * hubGetDetailed 的失败原因分类（2026-12-26 F1 feed 可观测）。
 *
 * hubGet 把所有失败折叠成 null，调用方降级够用、排障不够：/feed.xml 503 时
 * 线上分不清超时/限流/5xx/404。hubGetDetailed 是纯加法——同一取数路径、
 * 同一单飞登记，只把折叠点的原因透传出来；hubGet 语义逐字不变（27 个
 * 调用方文件零改动）。detail 只带 err.name / cause code，绝不带 URL 全串、
 * headers 或 token。
 */
export type HubFailureReason =
  | 'timeout'
  | 'rate_limited'
  | 'upstream_5xx'
  | 'not_found'
  | 'http_other'
  | 'network'
  | 'invalid_json'
  | 'body_too_large'
  | 'invalid_path'

export type HubResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: HubFailureReason; status?: number; detail?: string }

function classifyHubError(err: unknown): { reason: HubFailureReason; detail?: string } {
  const name = err instanceof Error ? err.name : ''
  if (name === 'TimeoutError' || name === 'AbortError') return { reason: 'timeout' }
  if (name === 'UpstreamBodyTooLargeError') return { reason: 'body_too_large' }
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause
  const code = typeof cause?.code === 'string' ? cause.code : undefined
  return { reason: 'network', detail: code ? `${name || 'Error'}:${code}` : name || 'Error' }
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
export async function hubGetDetailed<T>(
  path: string,
  revalidate = 0,
  timeoutMs = DEFAULT_READ_TIMEOUT_MS,
  extraHeaders?: Record<string, string>,
): Promise<HubResult<T>> {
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
    // 出现在 Suspense/缓存作用域内）保留超时信号。
    if (timeoutMs > 0 && revalidate <= 0) init.signal = AbortSignal.timeout(timeoutMs)
    // SSRF 2026-11-25：path 至少一处调用方带用户污点（admin/audit 的 searchParams），
    // 拼之前先校验并钉死 host。故意不用 guardedFetch：这里依赖 Next Data Cache
    //（next.revalidate/tags），守卫的 redirect 循环不透传 next 选项，改走它会改 ISR 语义；
    // host 已由 buildHubUrl 钉死，path 只能改同 host 下的路径与查询串。
    const load = async (): Promise<HubResult<T>> => {
      let url: string
      try {
        url = buildHubUrl(HUB_BASE, path).toString()
      } catch (err) {
        return { ok: false, reason: 'invalid_path', detail: err instanceof Error ? err.name : 'Error' }
      }
      const res = await fetch(url, init)
      if (!res.ok) {
        void res.body?.cancel().catch(() => {
          /* 上游非 2xx 已被归类为具体失败原因，响应体清理失败不改变降级结果 */
        })
        const reason: HubFailureReason =
          res.status === 429
            ? 'rate_limited'
            : res.status >= 500
              ? 'upstream_5xx'
              : res.status === 404
                ? 'not_found'
                : 'http_other'
        return { ok: false, reason, status: res.status }
      }
      // 有界读 body（32MB 上限，与 /api/hub 代理同口径，SSRF-26）：超限抛
      // UpstreamBodyTooLargeError，被单飞 catch 分类为 body_too_large；
      // JSON.parse 单独包住，非法 JSON 分类为 invalid_json（与网络错分开）。
      const bytes = await readResponseLimited(res, MAX_UPSTREAM_RESPONSE_BYTES)
      try {
        return { ok: true, data: JSON.parse(decodeBody(bytes)) as T }
      } catch {
        return { ok: false, reason: 'invalid_json' }
      }
    }
    // 单飞：同键已有在途（含 race 已超时、底层未结算的孤儿）直接复用，
    // 不新发 fetch。共享 promise 永不 reject（失败收敛 null，与既有降级
    // 口径一致），race 放弃等待后也不会有 unhandled rejection；
    // 底层结算即清登记（只清自己这一条，防误删后发登记）。
    const key = hubGetInflightKey(path, revalidate, timeoutMs, extraHeaders)
    let shared = inflightHubGets.get(key) as Promise<HubResult<T>> | undefined
    if (!shared) {
      shared = load().catch((err): HubResult<T> => ({ ok: false, ...classifyHubError(err) }))
      inflightHubGets.set(key, shared as Promise<HubResult<unknown>>)
      const clear = () => {
        if (inflightHubGets.get(key) === shared) inflightHubGets.delete(key)
      }
      void shared.then(clear, clear)
    }
    // 缓存读的有界等待（2026-12-11 构建事故）：不带信号的 fetch 在中枢
    // 地址被黑洞（TCP 连上不回包）时会无限挂住，generateStaticParams 与
    // 预渲染被拖到构建超时整站构建失败。Promise.race 只界定「等多久」、
    // 不给 fetch 加信号，Cache Components 的可缓存性不受影响；超时收敛
    // 为 null 走既有降级（页面 degraded、构建回落哨兵），底层 fetch 与
    // Data Cache 填充继续在后台完成，下一次请求即自愈。单飞后「下一次
    // 请求」在底层结算前复用同一孤儿（等自己的界），不再叠加新孤儿。
    if (timeoutMs > 0 && revalidate > 0) {
      // shared 永不结算为 null，race 返回 null 只可能是等待超时——
      // 与底层失败（HubResult ok:false）可分辨，不再混同。
      return (await raceWithTimeout(shared, timeoutMs)) ?? { ok: false, reason: 'timeout' }
    }
    return await shared
  } catch (err) {
    return { ok: false, reason: 'invalid_path', detail: err instanceof Error ? err.name : 'Error' }
  }
}

/** hubGetDetailed 的折叠版：失败一律 null，语义与历史逐字一致。 */
export async function hubGet<T>(
  path: string,
  revalidate = 0,
  timeoutMs = DEFAULT_READ_TIMEOUT_MS,
  extraHeaders?: Record<string, string>,
): Promise<T | null> {
  const result = await hubGetDetailed<T>(path, revalidate, timeoutMs, extraHeaders)
  return result.ok ? result.data : null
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
  const first = await hubGet<T>(path, revalidate, timeoutMs)
  if (first !== null) return first
  if (retryDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
  return hubGet<T>(path, revalidate, timeoutMs)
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
 * 默认 0 = 不加超时，页面取数路径行为与历史逐字一致。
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
    if (timeoutMs > 0 && revalidate <= 0) init.signal = AbortSignal.timeout(timeoutMs)
    // SSRF 2026-11-25：同 hubGet，path 校验 + host 钉死（见上）；失败收敛为 failed。
    const load = async (): Promise<HubProbe<T>> => {
      const res = await fetch(buildHubUrl(HUB_BASE, path).toString(), init)
      if (res.status === 404) {
        void res.body?.cancel().catch(() => {
          /* 404 已确认资源不存在并返回 miss，响应体清理失败不改变该结论 */
        })
        return { status: 'miss' }
      }
      if (!res.ok) {
        void res.body?.cancel().catch(() => {
          /* 非 2xx 探针结果统一降级为 failed，响应体清理失败不改变该状态 */
        })
        return { status: 'failed' }
      }
      // 有界读 body（32MB 上限，与 /api/hub 代理同口径，SSRF-26）：超限抛
      // UpstreamBodyTooLargeError，被外层 catch 收敛为 failed；非法 JSON 同理。
      const bytes = await readResponseLimited(res, MAX_UPSTREAM_RESPONSE_BYTES)
      return { status: 'ok', data: JSON.parse(decodeBody(bytes)) as T }
    }
    // 与 hubGet 同口径：同键单飞合并并封顶孤儿 fetch；race 超时不清登记，
    // 底层结算前同键调用复用同一在途请求，结算即清（只清自己这一条）。
    const key = hubGetInflightKey(path, revalidate, timeoutMs)
    let shared = inflightHubProbes.get(key) as Promise<HubProbe<T>> | undefined
    if (!shared) {
      shared = load().catch((): HubProbe<T> => ({ status: 'failed' }))
      inflightHubProbes.set(key, shared as Promise<HubProbe<unknown>>)
      const clear = () => {
        if (inflightHubProbes.get(key) === shared) inflightHubProbes.delete(key)
      }
      void shared.then(clear, clear)
    }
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
