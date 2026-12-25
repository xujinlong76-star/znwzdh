/**
 * Web 层健康探针。
 *
 * 旧实现的两处不诚实：
 *  1. 旧实现声明 edge 运行时却读 `process.uptime` —— Edge 运行时不提供
 *     Node 的 `process.uptime`，访问它直接抛错，结果是这个「健康探针」自己 500。
 *     本层要读环境变量、要服务端直连中枢、要真实 uptime，本来就没有任何 edge 诉求，
 *     因此如实声明 nodejs（与 /api/rss、/api/weather 同口径）。
 *  2. `status: 'ok'` 是写死的常量：中枢 (:8787) 挂了、搜索与收藏全废，这里照样
 *     报 ok —— 探针在唯一的用途上说谎，比没有探针更糟。
 *
 * 现在的口径（与中枢 health/ready 的分工一致）：
 *  - HTTP 200 + `ok: true` 只回答「web 进程活着」这一件事，永不因上游抖动而变，
 *    否则编排层会把「中枢慢」误读成「web 坏」而反复重启。
 *  - 上游事实一律进 `hub` 字段：拿不到就如实给 `ok: false` + 原因，测不到的字段给
 *    `null`，绝不用 `?? 0` / 上一次的值冒充实时值。
 *  - `status` 为 `degraded` 表示「web 活着但聚合面有问题」；带 `?strict=1` 时这种
 *    情况改答 503，给编排层一个真正的就绪探针（compose 里 web 的 healthcheck
 *    打的是 `/`，换成 `/api/health?strict=1` 才探得到中枢）。
 *  - 中枢探测结果缓存 15s（与中枢自身 `cache: {maxAge: 15}` 同频），并如实标注
 *    `fromCache`：监控轮询打到这个端点时不该每次都放大成一次上游请求。
 *
 * 公开面收敛（2026-12-14 成熟度评估 E 线收紧）：匿名调用只拿到 `ok` / `status`
 * 与构建标识 `build`（#682 部署核对，匿名可见）——uptime、hub 延迟/原因/探测
 * 时刻、app/tier/timestamp 一律不外泄。全部明细只回带给携带
 * `x-navhub-internal-token` 的调用方；未配置 `NAVHUB_INTERNAL_TOKEN` 时
 * **任何人**都拿不到明细（零豁免默认）。监控探活只依赖匿名面 ok/status。
 */
import { NextResponse } from 'next/server'
import { hubBaseUrl } from '@/lib/hub-base-url'
import { hubGetProbe, type HubProbe } from '@/lib/server/hub'

// Cache Components：runtime 段配置已移除（仅支持 Node 运行时，即默认）。
// Cache Components：段级 dynamic 已移除，未缓存数据本就于请求时运行。

/** 进程启动时刻：只作为 `process.uptime` 不可用时的回退，不参与任何业务判断 */
const START_TIME = Date.now()

/** 探针必须在有界时间内有结论：中枢连上但不回包时不能把端点一起挂死 */
const HUB_PROBE_TIMEOUT_MS = 3_000

/** 上游探测结果复用窗口；与中枢 /api/health 的 maxAge 同频 */
const HUB_CACHE_TTL_MS = 15_000

const INTERNAL_TOKEN_HEADER = 'x-navhub-internal-token'

/**
 * 构建标识（2026-12-14 部署断层拆雷）：部署时注入 NAVHUB_BUILD_SHA
 * （或 GIT_SHA / SOURCE_COMMIT）与 NAVHUB_VERSION，匿名可见——
 * 它只回答「线上跑的是哪一版」，结束靠行为指纹反推部署版本的排障方式。
 * SHA 严格校验为 7–40 位十六进制，注入了杂值时如实给 null，不回传原文。
 */
function buildInfo(): { sha: string | null; version: string | null } {
  const rawSha = (process.env.NAVHUB_BUILD_SHA ?? process.env.GIT_SHA ?? process.env.SOURCE_COMMIT ?? '').trim()
  const sha = /^[0-9a-f]{7,40}$/i.test(rawSha) ? rawSha.toLowerCase() : null
  const rawVersion = (process.env.NAVHUB_VERSION ?? '').trim()
  const version = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(rawVersion) ? rawVersion : null
  return { sha, version }
}

interface HubHealthBody {
  mode?: unknown
  db?: { ok?: unknown } | null
  capabilities?: { semantic?: unknown; fts?: unknown; llm?: unknown; notes?: unknown } | null
}

interface HubView {
  ok: boolean
  probe: 'ok' | 'miss' | 'failed'
  latencyMs: number
  reason: string | null
  probedAt: string
  fromCache: boolean
  /** 以下明细只对内部调用方可见 */
  base: string
  mode: string | null
  db: boolean | null
  capabilities: { semantic: boolean | null; fts: boolean | null; llm: boolean | null }
  notes: string[]
}

let cachedHubView: HubView | null = null
let cachedHubViewAt = 0

// 非布尔值转 null，用于健康能力位
function boolOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

// 进程运行秒数，取不到时用启动时刻估算
function uptimeSeconds(): number {
  const raw = typeof process === 'undefined' ? NaN : process.uptime()
  if (Number.isFinite(raw) && raw >= 0) return Math.floor(raw)
  return Math.floor((Date.now() - START_TIME) / 1000)
}

// 把中枢健康探针结果转成本服务的健康视图
function viewFromProbe(probe: HubProbe<HubHealthBody>, latencyMs: number, base: string): HubView {
  const probedAt = new Date().toISOString()
  const empty = { base, mode: null, db: null, capabilities: { semantic: null, fts: null, llm: null }, notes: [] }
  if (probe.status !== 'ok') {
    return {
      ...empty,
      ok: false,
      probe: probe.status,
      latencyMs,
      reason:
        probe.status === 'miss'
          ? '中枢可达但没有 /api/health（版本不匹配或被网关改写）'
          : `中枢不可达（HTTP 错误或超过 ${HUB_PROBE_TIMEOUT_MS}ms 未响应）`,
      probedAt,
      fromCache: false,
    }
  }
  const body = probe.data ?? {}
  const caps = body.capabilities ?? null
  const rawNotes = caps?.notes
  const db = body.db && typeof body.db.ok === 'boolean' ? body.db.ok : null
  // 中枢 /api/health 的 ok 只回答「进程活着」，DB 故障时仍 200 + db.ok:false；
  // Web 层必须把 db.ok:false 读成 degraded，否则 strict=1 探不到数据库故障。
  // db 缺失（null）保持「未知不判 degraded」，与下方能力位同口径。
  const dbDown = db === false
  return {
    ...empty,
    ok: !dbDown,
    probe: 'ok',
    latencyMs,
    mode: typeof body.mode === 'string' ? body.mode : null,
    db,
    capabilities: {
      semantic: boolOrNull(caps?.semantic),
      fts: boolOrNull(caps?.fts),
      llm: boolOrNull(caps?.llm),
    },
    notes: Array.isArray(rawNotes) ? rawNotes.filter((n): n is string => typeof n === 'string') : [],
    reason: dbDown ? '中枢数据库不可用（/api/health db.ok=false）' : null,
    probedAt,
    fromCache: false,
  }
}

/** 未配置 token = 零豁免：明细对所有人（含本机 curl）都关闭 */
function allowsDetail(request: Request): boolean {
  const expected = (process.env.NAVHUB_INTERNAL_TOKEN ?? '').trim()
  if (!expected) return false
  return (request.headers.get(INTERNAL_TOKEN_HEADER) ?? '').trim() === expected
}

/**
 * GET /api/health：返回本服务与中枢健康状态（带缓存）。
 * 中枢异常时降级，strict=1 时返回 503。
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams

  let hub = cachedHubView
  if (!hub || Date.now() - cachedHubViewAt > HUB_CACHE_TTL_MS) {
    const started = Date.now()
    const base = hubBaseUrl()
    const result = await hubGetProbe<HubHealthBody>('/api/health', 0, HUB_PROBE_TIMEOUT_MS)
    hub = viewFromProbe(result, Date.now() - started, base)
    cachedHubView = hub
    cachedHubViewAt = Date.now()
  } else {
    hub = { ...hub, fromCache: true }
  }

  const detail = allowsDetail(request)
  const degraded = !hub.ok

  const status = degraded ? 'degraded' : 'ok'
  return NextResponse.json(
    detail
      ? {
          ok: true,
          app: 'NavSphere',
          tier: 'web',
          status,
          timestamp: new Date().toISOString(),
          uptimeSeconds: uptimeSeconds(),
          build: buildInfo(),
          hub,
          node: process.version,
          detail: true,
        }
      : { ok: true, status, build: buildInfo() },
    {
      status: degraded && params.get('strict') === '1' ? 503 : 200,
      headers: { 'Cache-Control': 'no-store' },
    }
  )
}
