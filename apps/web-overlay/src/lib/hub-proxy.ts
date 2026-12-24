/**
 * `/api/hub/*` 反向代理的纯逻辑。
 *
 * 与 `app/api/hub/[...path]/route.ts` 分开的原因：路由文件 import 了 `@/lib/auth`
 * （next-auth），在单测里拉起整套鉴权栈既慢又脆。这里只放"给定输入返回输出"的判定，
 * 路由负责 I/O，单测直接覆盖判定 —— 这几条判定恰恰是**用户能感知正确性**的地方：
 *
 *  1. **上游超时**：没有上限的 `fetch` 会让一个卡死的中枢（SQLite 锁等待、慢查询、
 *     挂住的 embedding 请求）把前端请求无限期挂住 —— 用户看到永远转圈，
 *     Node 侧每条悬挂请求还占着连接。仓库既有约定就是"网络调用必须有上限"
 *     （scripts/vendor-web.mjs 的 AbortSignal.timeout、Dockerfile 的 curl --max-time）。
 *     上限分两档：默认 30 秒，`isLongRunningPath` 列出的大模型/探活端点 120 秒。
 *     SSE 例外：事件流是**长连接**，拿到响应头后必须解除定时器，否则推流会被掐断。
 *  2. **缓存语义**：中枢的只读路由声明了 `cache: { maxAge, etag }` 并据此发
 *     `cache-control` / `etag`，但代理此前只透传 `content-type` —— 浏览器既拿不到
 *     ETag 做条件请求，也看不到 `no-store`，只能对 JSON 响应走启发式缓存
 *     （正是中枢 onSend 注释里点名的那类"静默正确性风险"）。
 *  3. **空体状态码**：`304/204/205` 不允许带 body。此前代理无条件回 `text || '{}'`，
 *     一旦上游真的返回 304（条件请求生效时就会发生），构造 Response 会直接抛错。
 *     修复后按 RFC 必须返回 null body。
 */

/** 可以转发给上游的请求头白名单（其余一律丢弃，避免把宿主头带进中枢） */


/** 写侧 __proto__ 安全赋值：普通赋值对 __proto__ 只触发原型 setter、不建 own 属性，
 * 外部键为原型名时数据会静默丢失；defineProperty 恒建 own 属性。 */
function setOwnRecordValue<T>(obj: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}
export const FORWARD_REQUEST_HEADERS = [
  'content-type',
  'accept',
  // 条件请求：透传 ETag 校验值，上游才能回 304 省掉重复传输
  'if-none-match',
  'authorization',
  // 终端身份头：由 proxy 统一签名后转发（此前 header-only 身份会被丢弃，
  // 导致 publish 等只带头的调用在开了 NAVHUB_IDENTITY_SECRET 后丢失归属）
  'x-navhub-user-id',
  'x-user-id',
  'x-navhub-anon-id',
  'x-anon-id',
  // 请求关联头：中枢 onRequest 认 x-request-id（截 128 字符）并回传同值、
  // traceparent 进日志子字段；不转发则客户端 trace 与中枢日志永远对不上账
  'x-request-id',
  'traceparent',
] as const

/**
 * 可以回传给浏览器的响应头白名单。
 * 除缓存/校验语义外，必须含退避与关联头（2026-12-20 P1）：中枢 429/202
 * 下发的 retry-after 与 x-ratelimit-* 是客户端唯一的退避依据，每响应都带的
 * x-request-id 是与中枢日志对账的钥匙——此前白名单只有缓存类四头，
 * 经代理的 429 到了浏览器只剩状态码、报错也无 id 可查。
 * content-disposition 同理：下载类响应（备份/导出）的文件名靠它，
 * /api/me 此前已手工透传、/api/hub 却丢弃，两入口口径须一致。
 * 不透传 location：中枢给的是中枢路径（/api/backup/...），经 /api/hub
 * 隧道后该路径在 Web 层不存在，原样回传只会把调用方领去 404。
 */
export const FORWARD_RESPONSE_HEADERS = [
  'content-type',
  'cache-control',
  'etag',
  'vary',
  'retry-after',
  'x-request-id',
  'x-ratelimit-limit',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
  'content-disposition',
] as const

/** 代理不带缓存头时的兜底值：宁可少缓存，也不要启发式缓存管理面数据 */
export const DEFAULT_RESPONSE_CACHE_CONTROL = 'no-store'

/** 上游响应上限，可用 NAVHUB_HUB_TIMEOUT_MS 覆盖（毫秒） */
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 30_000

/** 复杂 AI 规划/生成场景响应上限，可用 NAVHUB_AI_TIMEOUT_MS 覆盖（毫秒） */
export const DEFAULT_AI_UPSTREAM_TIMEOUT_MS = 120_000

/** BFF 单个上游响应（含 SSE 累计字节）的内存与带宽上限。 */
export const MAX_UPSTREAM_RESPONSE_BYTES = 32 * 1024 * 1024

export class UpstreamBodyTooLargeError extends Error {
  // 构造响应体超限错误：消息里带字节上限
  constructor(readonly maxBytes: number) {
    super(`响应体超过上限（${maxBytes} bytes）`)
    this.name = 'UpstreamBodyTooLargeError'
  }
}

// 校验上游声明的 content-length：超过上限直接抛超限错误（流式读之前先拦）
function assertDeclaredLength(headers: Headers, maxBytes: number): void {
  const declared = Number(headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) throw new UpstreamBodyTooLargeError(maxBytes)
}

/** 有界读取请求或非流式响应；chunked 请求也在读取过程中逐块计量。 */
export async function readBodyLimited(
  body: ReadableStream<Uint8Array> | null | undefined,
  maxBytes: number,
  headers?: Headers,
): Promise<Uint8Array> {
  if (headers) assertDeclaredLength(headers, maxBytes)
  if (!body) return new Uint8Array()
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {
          // 尽力而为的附带操作：已判定超限，取消失败不影响抛错结果（上游连接由运行时回收）。
        })
        throw new UpstreamBodyTooLargeError(maxBytes)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/**
 * 有界读 Response（SSRF-26 补丁）：首选流式有界读；无 body 流时按 arrayBuffer /
 * json 兜底——测试 mock 与部分实现只提供 json/arrayBuffer，没有 ReadableStream。
 * 生产路径（undici）恒走流式分支，上限始终生效；兜底分支读后按字节数卡上限，
 * 仍抛 UpstreamBodyTooLargeError。json 兜底只对 JSON 响应有意义（调用方随后
 * JSON.parse），非 JSON 响应不要走这条分支。
 */
export async function readResponseLimited(res: Response, maxBytes: number): Promise<Uint8Array> {
  if (res.body) return readBodyLimited(res.body, maxBytes, res.headers)
  if (typeof res.arrayBuffer === 'function') {
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength > maxBytes) throw new UpstreamBodyTooLargeError(maxBytes)
    return buf
  }
  if (typeof res.json === 'function') {
    const buf = new TextEncoder().encode(JSON.stringify(await res.json()))
    if (buf.byteLength > maxBytes) throw new UpstreamBodyTooLargeError(maxBytes)
    return buf
  }
  return new Uint8Array()
}

/** SSE 有界透传：不缓冲全文，但累计字节超限时终止下游并取消上游。 */
export function limitResponseStream(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  headers?: Headers,
): ReadableStream<Uint8Array> {
  if (headers) assertDeclaredLength(headers, maxBytes)
  if (!body) return new ReadableStream<Uint8Array>({ start: (controller) => controller.close() })
  const reader = body.getReader()
  let total = 0
  return new ReadableStream<Uint8Array>({
    // 限流读取上游响应体：累计超限时报错并取消上游读取，未超限时原样转发数据块
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) {
          controller.close()
          return
        }
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {
            // 尽力而为的附带操作：流已按超限报错，取消失败不影响结果（上游连接由运行时回收）。
          })
          controller.error(new UpstreamBodyTooLargeError(maxBytes))
          return
        }
        controller.enqueue(value)
      } catch (error) {
        controller.error(error)
      }
    },
    // 取消上游响应体读取（把取消原因透传给上游 reader）
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}

// 字节数组按 UTF-8 解码为字符串
export function decodeBody(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes)
}

/**
 * 长耗时端点白名单 —— **逐段精确匹配**。
 *
 * 上一版的判据是 `pathStr.includes('ai')`，两处都错：
 *  - 放宽错了地方：任何单词里含 `ai` 的路径（`sites/detail`、`plugins/validate`…）
 *    都被放到 120 秒，等于把卡死的普通查询也一起挂两分钟；
 *  - 收紧了真正需要时间的地方：真正的对话入口 `copilot/chat` 一个 `ai` 都不含，
 *    仍按 30 秒掐断 —— 用户问一句话只看到「中枢无响应」，而那其实是代理提前 abort。
 * 所以这里按**路径段**列举已知会打大模型 / 并发探活 / 全库读写的端点，
 * 宁可漏列（走默认 30 秒）也不要靠子串猜。
 *
 * `backup`（export / restore）与 `me/{import,export}` 是**全库读写**：
 * 实测 1 万站点恢复 7.4 秒，5 万条上限线性外推约 37 秒，超过默认 30 秒。
 * 后果不是「慢」而是**假失败**：代理先 504，中枢实际上已经提交事务，
 * 用户以为失败而重试（恢复幂等，但会白等一次）。
 */
const LONG_RUNNING_ROOTS = new Set(['copilot', 'enrich', 'backup', 'recipes', 'comparisons', 'intent'])
// 注意：`ask` 不在这里——问答 POST（SSE）与状态 GET 共用首段，按首段匹配会把
// 快接口 /api/ask/status 也划入 120 秒；见 isLongRunningPath 内的单列处理。
const LONG_RUNNING_PLUGIN_ACTIONS = new Set(['ai-audit', 'pre-audit', 'auto-fix', 'check-urls', 'ai-heal'])
/**
 * 站点详情里的 AI 动作（末段，中间夹着 id）：
 * `radar` 打大模型，中枢实测 60 秒才回；`visual` 走图像生成，
 * 单次 30 秒上限 × 密钥池 4 把逐个重试，最坏 120 秒。
 * 留在默认 30 秒里就是「每次必 504」——弹窗拿到的永远是超时而不是结果。
 */
const LONG_RUNNING_SITE_ACTIONS = new Set(['radar', 'visual', 'batch-classify'])

/**
 * 判断是否为长耗时路径：问答 POST、导入导出、批量写入、视频 Copilot 等走 120 秒超时，其余走默认 30 秒。
 * @param path 路径段数组或路径字符串
 * @param method 请求方法（不传时按路径收窄判断）
 * @returns 是否长耗时
 */
export function isLongRunningPath(path: string[] | string, method?: string): boolean {
  const segments = (Array.isArray(path) ? path : path.split('/')).filter(Boolean)
  if (segments.length === 0) return false
  // 问问我的收藏：只有 POST /api/ask（SSE 问答，打大模型）走 120 秒；
  // GET /api/ask/status 是快接口（只读收藏条数 + 模型就绪），走默认 30 秒。
  // 没传 method 时按路径收窄：仅裸 /api/ask 算长耗时，带第二段的一律不算。
  if (segments[0] === 'ask') {
    if (segments.length !== 1) return false
    return method === undefined || method.toUpperCase() === 'POST'
  }
  if (LONG_RUNNING_ROOTS.has(segments[0])) return true
  if (segments[0] === 'sites' && segments[1] === 'auto') return true
  if (segments[0] === 'submissions' && segments[1] === 'prefill') return true
  if (segments[0] === 'videos' && segments[1] === 'copilot') return true
  // 全库导入/导出：`me` 根下绝大多数端点都是毫秒级，只认这两个动作
  if (segments[0] === 'me' && (segments[1] === 'import' || segments[1] === 'export')) return true
  // 批量写入：上限 200 条、每条都要算索引字段并做向量化，属于秒级端点
  if (segments[0] === 'sites' && segments[1] === 'batch') return true
  // `/sites/:id/radar` 的动作在末段（中间夹着 id），与插件动作同样只看末段名
  if (segments[0] === 'sites' && LONG_RUNNING_SITE_ACTIONS.has(segments[segments.length - 1])) return true
  // `/plugins/:slug/ai-audit` 的动作在末段，`/plugins/pre-audit` 在第二段 → 统一看是否命中动作名
  if (segments[0] === 'plugins' && LONG_RUNNING_PLUGIN_ACTIONS.has(segments[segments.length - 1])) return true
  // 精确的 `ai` 段：/user/ai/config、/admin/ai/config、/user/ai/plugin/generate
  return segments.includes('ai')
}

/**
 * 判断是否为 SSE 流式长连接路径（2026-12-24 连接池分池用）。
 *
 * hub 路由事前不知道响应 content-type（拿到响应头才知道），只能按路径段
 * 白名单标记流式路走独立连接池，避免长流占满普通中枢池。清单与 api 侧
 * setupSseStream 调用方一一对应（apps/api/src/routes/{ask,copilot,jobs,stats}.ts）：
 * POST /api/ask、POST /api/copilot/chat、GET /api/jobs/stream、
 * GET /api/jobs/:id/events、GET /api/admin/dashboard/stream。
 * 新增 SSE 端点须同步登记此处；漏登记只是回落普通池（旧行为），不破安全。
 * @param path 路径段数组（不含 api 前缀，与 hub 路由 cleanPath 同口径）
 * @param method 请求方法
 */
export function isHubStreamingPath(path: string[], method: string): boolean {
  const m = method.toUpperCase()
  if (path.length === 1 && path[0] === 'ask') return m === 'POST'
  if (path.length === 2 && path[0] === 'copilot' && path[1] === 'chat') return m === 'POST'
  if (path.length === 2 && path[0] === 'jobs' && path[1] === 'stream') return m === 'GET'
  if (path.length === 3 && path[0] === 'jobs' && path[2] === 'events') return m === 'GET'
  if (
    path.length === 3 &&
    path[0] === 'admin' &&
    path[1] === 'dashboard' &&
    path[2] === 'stream'
  ) {
    return m === 'GET'
  }
  return false
}

/** 解析超时配置：非法/缺省时回落到默认值，不放大也不缩小到 0。长耗时端点自动放宽超时 */
export function upstreamTimeoutMs(
  raw: string | undefined = process.env.NAVHUB_HUB_TIMEOUT_MS,
  path?: string[] | string,
  method?: string,
): number {
  const n = Number(raw)
  if (Number.isFinite(n) && n > 0) return n

  if (path !== undefined && isLongRunningPath(path, method)) {
    const aiTimeout = Number(process.env.NAVHUB_AI_TIMEOUT_MS)
    return Number.isFinite(aiTimeout) && aiTimeout > 0 ? aiTimeout : DEFAULT_AI_UPSTREAM_TIMEOUT_MS
  }

  return DEFAULT_UPSTREAM_TIMEOUT_MS
}

/**
 * 创建一个带期限的中断信号。
 * 调用 `clear()` 解除定时器（拿到响应头之后必须调用，否则长连接会被掐断）。
 */
export function createDeadline(timeoutMs: number): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  return {
    signal: controller.signal,
    // 清除长耗时兜底定时器
    clear: () => clearTimeout(timer),
  }
}

/** SSE 等长连接响应：必须流式透传，不能 `.text()` 缓冲 */
export function isStreamingContentType(contentType: string | null | undefined): boolean {
  return (contentType ?? '').includes('text/event-stream')
}

/**
 * 是否按文本读取再做 JSON 兜底。
 * 二进制响应（图片/字体等）走 `arrayBuffer`，否则 `.text()` 会按 UTF-8 解码把内容解码坏。
 */
export function isTextContentType(contentType: string | null | undefined): boolean {
  const ct = (contentType ?? '').toLowerCase()
  return (
    ct.includes('json') ||
    ct.includes('text/') ||
    ct.includes('xml') ||
    ct.includes('javascript') ||
    ct.includes('urlencoded')
  )
}

/** HTTP 规定不允许携带响应体的状态码 */
export function isNullBodyStatus(status: number): boolean {
  return status === 204 || status === 205 || status === 304
}

/** 转发给中枢的 X-Forwarded-For 最多保留几个条目（防头部膨胀） */
export const MAX_FORWARDED_FOR_ENTRIES = 8

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/
const IPV6_RE = /^[0-9a-fA-F:]+$/

/**
 * 规范化客户端传来的 `X-Forwarded-For` 之后再转给中枢。
 *
 * 为什么不能原样透传（此前就是原样透传）：该头由客户端可控。
 *  1. 可以塞任意字符串/超长内容进中枢的日志与限流键；
 *  2. 「按 IP 分桶」的限流可被伪造值直接绕过（换个假 IP 就换一个桶）。
 *
 * 这里只做**规范与瘦身**：逐个校验形状（IPv4 / IPv4:port / 裸 IPv6 / unknown），
 * 上限 8 个条目，其余一律丢弃。
 *
 * ⚠️ 诚实边界：这**不能**阻止伪造 —— 没有可信边缘时无法区分来源真假。
 * 要真正防伪造必须同时满足：前置反向代理**覆写**该头，且中枢按跳数正确配置
 * `NAVHUB_TRUST_PROXY`（见 docs/security-notes.md）。
 */
export function sanitizeForwardedFor(raw: string | null | undefined): string | null {
  if (!raw) return null
  const out: string[] = []
  for (const part of raw.split(',')) {
    const value = part.trim()
    if (!value) continue

    let host: string | null = null
    if (value === 'unknown') {
      host = 'unknown'
    } else if (IPV4_RE.test(value)) {
      host = value
    } else if (value.includes('.')) {
      // 带端口/杂质的 IPv4：仅当去掉 `:port` 后是合法 IPv4 才接受
      const stripped = value.replace(/:\d+$/, '')
      if (IPV4_RE.test(stripped)) host = stripped
    } else if (value.includes(':') && IPV6_RE.test(value)) {
      // 裸 IPv6 原样保留；`[v6]:port` 这类形式无法与内容区分，保守丢弃
      host = value
    }

    if (host) {
      out.push(host)
      if (out.length >= MAX_FORWARDED_FOR_ENTRIES) break
    }
  }
  return out.length > 0 ? out.join(', ') : null
}

/**
 * 挑出要回传给浏览器的响应头。
 * 缺 `cache-control` 时补 `no-store`：代理层不做启发式缓存的赌注。
 */
export function pickResponseHeaders(upstream: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of FORWARD_RESPONSE_HEADERS) {
    const value = upstream.get(name)
    if (value) setOwnRecordValue(out, name, value)
  }
  if (!out['cache-control']) out['cache-control'] = DEFAULT_RESPONSE_CACHE_CONTROL
  return out
}

/**
 * 把客户端请求关联头（x-request-id / traceparent）抄进上游请求头。
 * 手工组装请求头的代理入口（公开只读、/api/me、/api/search）共用这一份，
 * 与 /api/hub 的 FORWARD_REQUEST_HEADERS 白名单同口径，避免各入口各抄一份
 * 再漏掉某个头（2026-12-20 P1 同型问题正是三处手工组装各丢各的）。
 */
export function forwardCorrelationHeaders(
  source: Headers,
  target: Record<string, string>,
): Record<string, string> {
  const requestId = source.get('x-request-id')
  if (requestId) target['x-request-id'] = requestId
  const traceparent = source.get('traceparent')
  if (traceparent) target['traceparent'] = traceparent
  return target
}

// ---------------------------------------------------------------------------
// CSRF：写请求的集中式 Origin / Referer 校验（R06，2026-12-05 安全审计 W3）。
//
// 背景：全部非认证写端点此前没有任何 Origin 校验，唯一屏障是会话 Cookie 的
// SameSite=Lax。本校验是第一道集中防线，落点是两个 BFF 入口（`/api/hub/*` 的
// forward 与 `/api/navigation/restore`），一次覆盖经代理可达的全部写路由与
// 该直连高危端点；敏感写操作再叠加一次性 token（见 `csrf-token.ts`）。
//
// 判定规则（按强度排序，先命中的为准）：
//   1. `Sec-Fetch-Site: cross-site` → 拒绝。现代浏览器对所有跨站请求都发这个头，
//      是最强的信号；同站/同源请求发 `same-origin`/`same-site`，不受影响。
//   2. `Origin` 存在 → 必须等于本次请求的源或已配置的可信源，否则拒绝。
//      浏览器对 POST/PUT/PATCH/DELETE 一律发 Origin，跨站表单同样会发，
//      所以「存在即校验」就能挡住经典 CSRF；`Origin: null`（沙箱 iframe 等
//      序列化出的 null 源）不在允许集里，同样拒绝。
//      回环等价：Next.js 会把回环 hostname（127.0.0.1 / ::1 / localhost）统一
//      改写成 `localhost`，故 `new URL(request.url).origin` 在本地恒为 localhost，
//      而浏览器按真实源发 Origin——比对前把回环 hostname 统一归一化（见
//      `normalizeLoopbackOrigin`），端口仍参与比对。
//   3. `Origin` 缺失但 `Referer` 存在 → 按 Referer 的源做同一校验。
//   4. 两者都缺失 → 放行。非浏览器客户端（curl、服务端调用、旧客户端）不发
//      Origin；把这类请求一律拒绝会打断合法的服务端调用。残余风险是「浏览器
//      发起却无 Origin/Referer 的写请求」——现代浏览器对写请求必发 Origin，
//      该口子只对刻意剥离头部的非浏览器调用开放，而那种调用本来就拿不到
//      受害者的会话 Cookie（SameSite=Lax + HttpOnly），构不成 CSRF。
//
// 注意：本校验只看「来源」，不看「身份」。会话校验仍由各路由原有的
// verifyAdminSession / readServerSession 负责，两道防线缺一不可。
// ---------------------------------------------------------------------------

/** 写方法集合：GET/HEAD/OPTIONS 是读方法，不进 Origin 校验。 */
export const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function isWriteMethod(method: string | null | undefined): boolean {
  return WRITE_METHODS.has((method ?? '').toUpperCase())
}

/**
 * 从环境变量收可信源（除本次请求自身源之外的放行列表）：
 *   - `NAVHUB_TRUSTED_ORIGINS`：逗号分隔的完整 origin（如 `https://www.58q8.com`），
 *     用于多域名部署；非法条目直接丢弃，不报错、不放行。
 *   - `NAVHUB_SITE_URL`：本站 canonical origin（与 sitemap/OG 同源取值），
 *     覆盖「反代改写 Host 导致请求源与公网源不一致」的部署。
 * 默认只放行本次请求的源本身；不配这两个变量就是最严形态。
 */
export function trustedOriginsFromEnv(env: Record<string, string | undefined> = process.env): string[] {
  const out: string[] = []
  const pushOrigin = (raw: string | undefined): void => {
    if (!raw) return
    for (const part of raw.split(',')) {
      const value = part.trim()
      if (!value) continue
      try {
        out.push(new URL(value).origin)
      } catch {
        // 非法 origin 直接丢弃：配置写错时 fail-closed，而不是放宽校验。
      }
    }
  }
  pushOrigin(env.NAVHUB_TRUSTED_ORIGINS)
  pushOrigin(env.NAVHUB_SITE_URL)
  return [...new Set(out)]
}

export interface WriteOriginCheckInput {
  /** `Origin` 请求头（可为 null，即缺失）。 */
  origin: string | null
  /** `Referer` 请求头（可为 null，即缺失）。 */
  referer: string | null
  /** `Sec-Fetch-Site` 请求头（可为 null，即缺失）。 */
  secFetchSite: string | null
  /** 本次请求的源（如 `new URL(request.url).origin`），即「同源」的判定基准。 */
  requestOrigin: string
  /** 除请求源之外的可信源（`trustedOriginsFromEnv()` 的返回值）。 */
  trustedOrigins?: string[]
}

export interface WriteOriginCheckResult {
  allowed: boolean
  /** 拒绝/放行原因（写日志与 403 响应体用，不含敏感信息）。 */
  reason: string
}

/** 把一个头部值解析成序列化 origin；解析失败返回 null（调用方按拒绝处理）。 */
function parseOriginHeader(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'null') return null
  try {
    return new URL(trimmed).origin
  } catch {
    return null
  }
}

/**
 * 回环源归一化（F48-1 decision-batch 403 根因，2026-12-07 实证）：
 * Next.js 的 NextURL 会把回环 hostname（127.0.0.1 / ::1 / localhost，见
 * next/dist/server/web/next-url.js 的 REGEX_LOCALHOST_HOSTNAME）统一改写成
 * `localhost`，因此路由里 `new URL(request.url).origin` 在本地/E2E 下恒为
 * `http://localhost:3000`；而浏览器按真实源发 Origin（E2E 下是
 * `http://127.0.0.1:3000`），字符串比对恒失败，匿名 POST 全被 403。
 * 比对前把回环 hostname 统一成 localhost（端口保留：不同端口仍是不同源）。
 * 安全口径不变：回环源只能由本机浏览器发出，远程站点伪造不了回环 Origin
 * （浏览器按真实源填写）；非回环的跨站源仍一律拒绝，与中枢 R31 的回环
 * 放行口径一致。
 */
export function normalizeLoopbackOrigin(origin: string): string {
  const LOOPBACK_HOSTNAME =
    /^(?:127(?:\.(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)){3}|\[::1\]|localhost)$/i
  try {
    const url = new URL(origin)
    if (LOOPBACK_HOSTNAME.test(url.hostname)) url.hostname = 'localhost'
    return url.origin
  } catch {
    return origin
  }
}

/** 写请求的 Origin/Referer 集中校验（纯函数，见本节文件头注释的判定规则）。 */
export function checkWriteOrigin(input: WriteOriginCheckInput): WriteOriginCheckResult {
  const secFetchSite = (input.secFetchSite ?? '').trim().toLowerCase()
  if (secFetchSite === 'cross-site') {
    return { allowed: false, reason: 'Sec-Fetch-Site: cross-site' }
  }

  const allowed = new Set(
    [input.requestOrigin, ...(input.trustedOrigins ?? [])].map(normalizeLoopbackOrigin),
  )

  if (input.origin !== null && input.origin !== '') {
    const origin = parseOriginHeader(input.origin)
    if (origin === null || !allowed.has(normalizeLoopbackOrigin(origin))) {
      return { allowed: false, reason: `Origin 不在可信源内: ${origin ?? '非法 Origin'}` }
    }
    return { allowed: true, reason: 'Origin 与请求源一致' }
  }

  if (input.referer !== null && input.referer !== '') {
    const refererOrigin = parseOriginHeader(input.referer)
    if (refererOrigin === null || !allowed.has(normalizeLoopbackOrigin(refererOrigin))) {
      return { allowed: false, reason: `Referer 不在可信源内: ${refererOrigin ?? '非法 Referer'}` }
    }
    return { allowed: true, reason: 'Referer 与请求源一致' }
  }

  // 两个信号都没有：非浏览器客户端，按放行处理（见文件头注释第 4 条）。
  return { allowed: true, reason: '无 Origin/Referer 信号（非浏览器客户端）' }
}
