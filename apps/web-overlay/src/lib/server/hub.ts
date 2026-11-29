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
import { hubIdentitySecret, identitySignatureHeaders } from '@/lib/identity-signature'
import { buildHubUrl } from '@/lib/ssrf-guard'

const HUB_BASE = (
  process.env.NAVHUB_STORAGE_BASE_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  'http://localhost:8787'
).replace(/\/+$/, '')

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
 * 失败一律返回 null，由调用方降级：sitemap / 页面元信息不该因为一次上游抖动
 * 把整站爬虫体验打穿。
 *
 * `revalidate <= 0` 表示**不加** `next.revalidate`（实时读）。Phase 6a 起
 * 爬虫面页面（/tags、/tags/[slug]、/sites、首页）显式传 60 走 Next Data
 * Cache——注意早期注释说的「带缓存会只剩 loading 骨架」是 loading.tsx
 * 时代的坑，两个 loading 已随 Batch B 删除，缓存与 SSR 直出不再冲突。
 * admin 系列继续用默认 0（后台要实时）。
 */
export async function hubGet<T>(
  path: string,
  revalidate = 0,
  timeoutMs = DEFAULT_READ_TIMEOUT_MS,
): Promise<T | null> {
  try {
    const init: RequestInit & { next?: { revalidate: number; tags: string[] } } = {
      headers: { ...BASE_HEADERS },
    }
    // 打标签是写侧失效（/api/hub 代理成功写后 revalidateTag）的前提：
    // 没有 tags 的 Data Cache 条目只能等 revalidate 窗口自然过期。
    if (revalidate > 0) init.next = { revalidate, tags: [HUB_CACHE_TAG] }
    if (timeoutMs > 0) init.signal = AbortSignal.timeout(timeoutMs)
    // SSRF 2026-11-25：path 至少一处调用方带用户污点（admin/audit 的 searchParams），
    // 拼之前先校验并钉死 host。故意不用 guardedFetch：这里依赖 Next Data Cache
    //（next.revalidate/tags），守卫的 redirect 循环不透传 next 选项，改走它会改 ISR 语义；
    // host 已由 buildHubUrl 钉死，path 只能改同 host 下的路径与查询串。
    const res = await fetch(buildHubUrl(HUB_BASE, path).toString(), init)
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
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
    }
    // 与 hubGet 同口径：Data Cache 条目必须打标签，否则写侧 revalidateTag(HUB_CACHE_TAG)
    // 对探针取数无效，四类页面（站点/插件详情/作者/场景）写后最长 stale 一个 revalidate 窗口。
    if (revalidate > 0) init.next = { revalidate, tags: [HUB_CACHE_TAG] }
    if (timeoutMs > 0) init.signal = AbortSignal.timeout(timeoutMs)
    // SSRF 2026-11-25：同 hubGet，path 校验 + host 钉死（见上）；失败收敛为 failed。
    const res = await fetch(buildHubUrl(HUB_BASE, path).toString(), init)
    if (res.status === 404) return { status: 'miss' }
    if (!res.ok) return { status: 'failed' }
    return { status: 'ok', data: (await res.json()) as T }
  } catch {
    return { status: 'failed' }
  }
}

/**
 * 已确认吊销的 sid 短 TTL 本地缓存（P2-4）。
 *
 * 中枢 sessions/check 不可用时核对返回 null，认证调用方对所有已登录会话
 * （含 OAuth）fail-closed。缓存让「已明确吊销」在随后的中枢抖动窗口内继续
 * 返回 true；未确认吊销的会话不会因缓存被误杀。TTL 到期后重新核对，sid
 * 本身随机且带 issuedAt，缓存上限有界，不会随请求无界增长。
 */
const REVOKED_SID_TTL_MS = 15 * 60_000
const revokedSidCache = new Map<string, number>()
/** 同参数并发 sessions/check 合并：只合并在飞 Promise，结算后即移除，不缓存 false/null。 */
const inflightSessionChecks = new Map<string, Promise<boolean | null>>()

function isKnownRevoked(sid: string): boolean {
  const expiresAt = revokedSidCache.get(sid)
  if (expiresAt === undefined) return false
  if (expiresAt < Date.now()) {
    revokedSidCache.delete(sid)
    return false
  }
  return true
}

function rememberRevoked(sid: string): void {
  if (revokedSidCache.size >= 2000) {
    // 有界：淘汰最早到期的一条，避免长期运行下无界增长
    let oldest: string | null = null
    let min = Infinity
    for (const [key, exp] of revokedSidCache) {
      if (exp < min) { min = exp; oldest = key }
    }
    if (oldest) revokedSidCache.delete(oldest)
  }
  revokedSidCache.set(sid, Date.now() + REVOKED_SID_TTL_MS)
}

/** 会话吊销核对（P0-2）：调中枢 sessions/check。true=已吊销，false=未吊销，null=核对不可用。 */
export async function hubSessionRevoked(
  sid: string,
  identity: string,
  issuedAt?: number,
  passwordVersion?: number,
): Promise<boolean | null> {
  // 命中「已确认吊销」缓存：即便此刻中枢不可达也要 fail-closed 拦住。
  if (isKnownRevoked(sid)) return true
  const inflightKey = `${sid}\0${identity}\0${issuedAt ?? ''}\0${passwordVersion ?? ''}`
  const existing = inflightSessionChecks.get(inflightKey)
  if (existing) return existing

  const checkPromise = (async (): Promise<boolean | null> => {
    const secret = hubIdentitySecret()
    const headers: Record<string, string> = {
      accept: "application/json",
      "content-type": "application/json",
      "x-navhub-user-id": identity,
      ...(INTERNAL_TOKEN ? { "x-navhub-internal-token": INTERNAL_TOKEN } : {}),
    }
    if (secret) {
      Object.assign(headers, await identitySignatureHeaders(secret, identity))
    }
    const token = process.env.NAVHUB_ADMIN_TOKEN || process.env.NAVHUB_BOOTSTRAP_TOKEN || process.env.NAVHUB_STORAGE_TOKEN
    if (token) headers.authorization = "Bearer " + token
    const payload: { sid: string; issuedAt?: number; passwordVersion?: number } = { sid }
    if (typeof issuedAt === "number") payload.issuedAt = issuedAt
    if (typeof passwordVersion === "number") payload.passwordVersion = passwordVersion
    try {
      const res = await fetch(HUB_BASE + "/api/me/sessions/check", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; revoked?: boolean }
        if (data.ok) {
          const revoked = data.revoked === true
          if (revoked) rememberRevoked(sid)
          return revoked
        }
      }
      return null
    } catch {
      return null
    }
  })().finally(() => {
    inflightSessionChecks.delete(inflightKey)
  })

  inflightSessionChecks.set(inflightKey, checkPromise)
  return checkPromise
}
