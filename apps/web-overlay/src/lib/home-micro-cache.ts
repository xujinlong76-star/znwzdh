/**
 * 首页 15 秒微缓存 + 填充期精确 sha256 hash CSP（2026-12-26）。
 *
 * 形态：匿名零 Cookie / 零身份头的 GET/HEAD `/` 请求走进程内单条目微缓存，
 * TTL 15s、无 SWR、single-flight 合并填充。分面机器人与跟踪 query（不涉及
 * 认证/预览/回调敏感参数）一律合并到单一规范 `/` 槽位，避免无意义 query
 * 击穿缓存、放大 2核2G 源站负载或撑爆内存。
 *
 * 填充请求仅由 proxy 携带进程内随机令牌经 loopback 发起（外部伪造的
 * x-csp-mode / x-home-fill-token / x-nonce 一律无条件剥离），不挂 nonce；
 * 拿到完整 HTML 后严格校验全部内联脚本形态并逐段实算 sha256，CSP 头与
 * HTML 字节配对缓存并原样下发。其余路由与带 Cookie/身份头/敏感 query 的
 * 首页请求维持现行 per-request nonce 路线零串话。
 *
 * 安全语义（如实标注）：
 * - DOM 型 XSS（脚本不在原始 HTML 内）仍被 hash CSP 完全拦截；
 * - 填充期形态白名单拒绝未知内联脚本并回落 nonce 直连，构成注入绊线；
 * - 残余风险：若服务端渲染期已被注入一段伪装合法 self.__next_f.push([
 *   前缀且不含 <script 的脚本，填充期 hash 会一并放行（弱于 per-request
 *   nonce）。上线评审须确认接受该残余风险，或改用保留 nonce 的模板重签路线。
 *
 * 不 import node:*（github.ts 经 layout 链可能进入边缘打包），哈希走 WebCrypto。
 */

import { buildCspHeaderValue, resolveCspMode, type CspMode } from './csp-policy'
import { PREPAINT_SCRIPT_HASHES } from './csp-script-hashes'
import { HOME_DEGRADED_CATALOG_MESSAGE } from './degrade'
import { BAIDU_AUTO_PUSH_SCRIPT } from './baidu-auto-push'
import { DEV_SW_CACHE_CLEANUP_SCRIPT } from './dev-sw-cleanup-script'

export const HOME_MICRO_CACHE_TTL_MS = 15_000
export const HOME_MICRO_CACHE_MAX_BYTES = 2_000_000
/**
 * 体积下限保守缺省值（记忆口径降级页约 529KB、完整页约 812KB）：
 * 过低则漏拦降级页，过高则 fail-safe 拒缓存（宁可不缓存，绝不误缓存降级页）。
 * 可经 NAVHUB_HOME_MIN_BYTES 按生产实际完整页大小 70% 校准注入。
 */
export const HOME_MICRO_CACHE_MIN_BYTES = 550_000
export const HOME_MICRO_CACHE_MAX_HASHES = 64
export const HOME_MICRO_CACHE_MAX_CSP_BYTES = 8_192
/** 填充等待上限：慢填充时本次回落 nonce 直连，填充在后台继续 single-flight。 */
export const HOME_MICRO_CACHE_FILL_WAIT_MS = 4_000
export const HOME_MICRO_CACHE_FILL_TIMEOUT_MS = 12_000
/** 未知内联脚本/残留 nonce/hash 超限触发负缓存熔断冷却期，杜绝双渲染放大。 */
export const HOME_MICRO_CACHE_UNKNOWN_SCRIPT_COOLDOWN_MS = 60_000

/** 命中响应与绕过响应均严守 private（禁 public/s-maxage 共享反代串话）。 */
export const HOME_CACHE_VARY = 'Cookie, Authorization, RSC, Next-Router-State-Tree, Accept-Language'
export const HOME_CACHE_HIT_CC = 'private, no-store, max-age=0, must-revalidate'
export const HOME_CACHE_PRIVATE_NO_STORE_CC = 'private, no-store, max-age=0, must-revalidate'

export type HomeCacheBypassReason =
  | 'disabled'
  | 'non-production'
  | 'method'
  | 'path'
  | 'cookie'
  | 'auth'
  | 'proxy-identity'
  | 'rsc'
  | 'sensitive-query'

export type HomeCacheClassification =
  | { eligible: true; queryMode: 'canonical' | 'coalesced' }
  | { eligible: false; reason: HomeCacheBypassReason }

const PROXY_IDENTITY_HEADERS = [
  'x-forwarded-user',
  'x-auth-request-user',
  'x-auth-request-email',
  'cf-access-authenticated-user-email',
  'x-navhub-session',
  'x-user-id',
  'x-auth-token',
] as const

const RSC_INTERNAL_HEADERS = [
  'rsc',
  'next-router-state-tree',
  'next-router-prefetch',
  'next-url',
  'x-middleware-invoke',
  'next-action',
  'x-nextjs-data',
] as const

const SENSITIVE_QUERY_KEYS = new Set([
  'code',
  'state',
  'token',
  'session',
  'sig',
  'signature',
  'callbackurl',
  'redirect',
  'return',
  'error',
  'logout',
  'auth',
  'preview',
  'draft',
  'nocache',
  'no-cache',
  'refresh',
  'debug',
  'verify',
  'invite',
  'reset',
])

function headerLookup(
  headers: Headers | Record<string, string | undefined> | undefined,
  name: string,
): string | null {
  if (!headers) return null
  if (typeof (headers as Headers).get === 'function') {
    return (headers as Headers).get(name)
  }
  const rec = headers as Record<string, string | undefined>
  const direct = rec[name]
  if (direct !== undefined) return direct
  const lower = name.toLowerCase()
  for (const [k, v] of Object.entries(rec)) {
    if (k.toLowerCase() === lower && v !== undefined) return v
  }
  return null
}

/**
 * 资格闸：严守零 Cookie / 零鉴权 / 零反代身份头 / 零 RSC / 零敏感 query；
 * 其余非敏感 query（跟踪/分面/随机爬虫参数）全部合并到单一规范 `/` 槽位。
 * `/` 固定为中文首页（英文为独立 `/en` 路由），不对 Accept-Language 旁路，
 * 否则 Googlebot 与海外分面爬虫会 100% 击穿缓存。
 */
export function classifyHomeCacheRequest(
  req: {
    method: string
    pathname: string
    search: string
    cookie?: string | null
    authorization?: string | null
    headers?: Headers | Record<string, string | undefined>
  },
  env: Record<string, string | undefined>,
): HomeCacheClassification {
  if (env.NAVHUB_HOME_MICRO_CACHE === '0') return { eligible: false, reason: 'disabled' }
  if (env.NODE_ENV !== 'production') return { eligible: false, reason: 'non-production' }
  const m = req.method.toUpperCase()
  if (m !== 'GET' && m !== 'HEAD') return { eligible: false, reason: 'method' }
  if (req.pathname !== '/') return { eligible: false, reason: 'path' }
  const cookie = req.cookie ?? headerLookup(req.headers, 'cookie')
  if (cookie && cookie.trim().length > 0) return { eligible: false, reason: 'cookie' }
  const auth = req.authorization ?? headerLookup(req.headers, 'authorization')
  if (auth && auth.trim().length > 0) return { eligible: false, reason: 'auth' }
  for (const h of PROXY_IDENTITY_HEADERS) {
    const val = headerLookup(req.headers, h)
    if (val && val.trim().length > 0) return { eligible: false, reason: 'proxy-identity' }
  }
  for (const h of RSC_INTERNAL_HEADERS) {
    const val = headerLookup(req.headers, h)
    if (val !== null && val.trim().length > 0) return { eligible: false, reason: 'rsc' }
  }
  const rawSearch = (req.search ?? '').trim()
  if (rawSearch && rawSearch !== '?') {
    const qs = rawSearch.startsWith('?') ? rawSearch.slice(1) : rawSearch
    const params = new URLSearchParams(qs)
    for (const key of params.keys()) {
      if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
        return { eligible: false, reason: 'sensitive-query' }
      }
    }
    return { eligible: true, queryMode: 'coalesced' }
  }
  return { eligible: true, queryMode: 'canonical' }
}

export interface InlineScript {
  attrs: string
  body: string
  type: string | null
  id: string | null
  hasNonce: boolean
}

const SCRIPT_TAG_RE = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi

/** 提取全部无 src 的内联 <script> 标签（不含外链 chunk）。 */
export function extractInlineScripts(html: string): InlineScript[] {
  const out: InlineScript[] = []
  SCRIPT_TAG_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = SCRIPT_TAG_RE.exec(html)) !== null) {
    const attrs = m[1] ?? ''
    if (/\bsrc\s*=/i.test(attrs)) continue
    const type =
      /\btype\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ??
      /\btype\s*=\s*'([^']*)'/i.exec(attrs)?.[1] ??
      null
    const id =
      /\bid\s*=\s*"([^"]*)"/i.exec(attrs)?.[1] ??
      /\bid\s*=\s*'([^']*)'/i.exec(attrs)?.[1] ??
      null
    out.push({ attrs, body: m[2] ?? '', type, id, hasNonce: /\bnonce\s*=/i.test(attrs) })
  }
  return out
}

const PREPAINT_HASH_SET = new Set(PREPAINT_SCRIPT_HASHES)
const SCRIPT_HASH_TOKEN_RE = /^sha256-[A-Za-z0-9+/]{43}=$/
const CIRCUIT_REASON_RE = /^[a-z0-9-]{1,40}$/
const GA_CONFIG_RE =
  /^window\.dataLayer\s*=\s*window\.dataLayer\s*\|\|\s*\[\];\s*function gtag\(\)\{dataLayer\.push\(arguments\);\}\s*gtag\('js',\s*new Date\(\)\);\s*gtag\('config',\s*'G-[A-Z0-9]+'\);?\s*$/
const NEXT_FLIGHT_SINGLE_RE =
  /^(?:\(self\.__next_f=self\.__next_f\|\|\[\]\)\.push\(([\s\S]*)\)|self\.__next_f\.push\(([\s\S]*)\));?$/
const NEXT_FLIGHT_BOOTSTRAP_PAIR_PREFIX = '(self.__next_f=self.__next_f||[]).push([0]);self.__next_f.push('
const TURBOPACK_PUSH_RE =
  /^\(globalThis\["TURBOPACK"\]\s*\|\|\s*\(globalThis\["TURBOPACK"\]\s*=\s*\[\]\)\)\.push\((\{[\s\S]*\})\);?$/
const TURBOPACK_ALLOWED_KEYS = new Set(['otherChunks', 'runtimeModuleIds'])
const TURBOPACK_CHUNK_PATH_RE = /^(?:\/_next\/)?static\/chunks\/[A-Za-z0-9._/-]+\.(?:js|css)$/
const TURBOPACK_MODULE_ID_RE = /^[A-Za-z0-9._:/@-]{1,200}$/
const NEXT_STREAM_HELPER_RE = /^(?:\$R[CBVM]\(|self\.__next_r\s*=|\(function\(\)\{.*\$R[CBVM]\()/
const PREPAINT_SCRIPT_IDS = new Set([
  'html-lang-prepaint',
  'theme-prepaint',
  'density-prepaint',
  'font-size-prepaint',
  'elder-mode-prepaint',
  'high-contrast-prepaint',
  'extension-shield',
])
const NEXT_S_PREPAINT_RE = /^\(self\.__next_s=self\.__next_s\|\|\[\]\)\.push\(\[0,(\{[\s\S]*\})\]\)$/
const REACT_RT_BOOTSTRAP = 'requestAnimationFrame(function(){$RT=performance.now()});'
const REACT_RB_RV_RC_PREFIX =
  '$RB=[];$RV=function(a){$RT=performance.now();for(var b=0;b<a.length;b+=2){var c=a[b],e=a[b+1];null!==e.parentNode&&e.parentNode.removeChild(e);var f=c.parentNode;if(f){var g=c.previousSibling,h=0;do{if(c&&8===c.nodeType){var d=c.data;if("/$"===d||"/&"===d)if(0===h)break;else h--;else"$"!==d&&"$?"!==d&&"$~"!==d&&"$!"!==d&&"&"!==d||h++}d=c.nextSibling;f.removeChild(c);c=d}while(c);for(;e.firstChild;)f.insertBefore(e.firstChild,c);g.data="$";g._reactRetry&&requestAnimationFrame(g._reactRetry)}}a.length=0};\n$RC=function(a,b){if(b=document.getElementById(b))(a=document.getElementById(a))?(a.previousSibling.data="$~",$RB.push(a,b),2===$RB.length&&("number"!==typeof $RT?requestAnimationFrame($RV.bind(null,$RB)):(a=performance.now(),setTimeout($RV.bind(null,$RB),2300>a&&2E3<a?2300-a:$RT+300-a)))):b.parentNode.removeChild(b)};'
const REACT_RC_CALLS_RE = /^(?:\$RC\("[A-Za-z]+:\d+","[A-Za-z]+:\d+"\);?)+$/

/**
 * 严格解包 Next.js 16 `<Script strategy="beforeInteractive">` 的 `self.__next_s` 封装：
 * 仅允许恰好 `{ children, id }` 两键且 `id` 属于 7 个预绘脚本常量白名单；
 * 调用方仍须实算 `sha256(children)` 并确认命中 `PREPAINT_SCRIPT_HASHES`（防伪造）。
 */
export function extractPrepaintScriptFromNextS(body: string): string | null {
  const m = NEXT_S_PREPAINT_RE.exec(body.trim())
  if (!m) return null
  try {
    const parsed = JSON.parse(m[1]!) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const rec = parsed as Record<string, unknown>
    const keys = Object.keys(rec)
    if (keys.length !== 2 || !keys.includes('children') || !keys.includes('id')) return null
    if (typeof rec.id !== 'string' || !PREPAINT_SCRIPT_IDS.has(rec.id)) return null
    if (typeof rec.children !== 'string' || /<script/i.test(rec.children)) return null
    return rec.children
  } catch {
    return null
  }
}

/** 校验脚本哈希清单：必须非空且每项均为标准 sha256-base64 令牌。 */
export function validateScriptHashManifest(
  manifest: readonly string[] | null | undefined,
): boolean {
  if (!Array.isArray(manifest) || manifest.length === 0) return false
  for (const item of manifest) {
    if (typeof item !== 'string' || !SCRIPT_HASH_TOKEN_RE.test(item.trim())) return false
  }
  return true
}

/** 诊断头与日志中的熔断原因净化：只允许受控枚举串，杜绝泄漏任何用户数据或错误堆栈。 */
export function sanitizeCircuitReason(reason: string | null | undefined): string {
  const text = typeof reason === 'string' ? reason.trim().toLowerCase() : ''
  return CIRCUIT_REASON_RE.test(text) ? text : 'unavailable'
}

/** O(n) 线性检测未闭合/残缺的 <script 标签（防正则回溯与部分脚本漏算哈希）。 */
export function hasUnclosedScriptTag(html: string): boolean {
  const lower = html.toLowerCase()
  let pos = 0
  while (pos < lower.length) {
    const open = lower.indexOf('<script', pos)
    if (open === -1) break
    const nextCh = lower[open + 7]
    if (
      nextCh !== undefined &&
      nextCh !== '>' &&
      nextCh !== '/' &&
      nextCh !== ' ' &&
      nextCh !== '\t' &&
      nextCh !== '\n' &&
      nextCh !== '\r'
    ) {
      pos = open + 7
      continue
    }
    const tagEnd = lower.indexOf('>', open + 7)
    if (tagEnd === -1) return true
    if (lower[tagEnd - 1] === '/') return true
    const close = lower.indexOf('</script', tagEnd + 1)
    if (close === -1) return true
    const closeEnd = lower.indexOf('>', close + 8)
    if (closeEnd === -1) return true
    pos = closeEnd + 1
  }
  return false
}

/** sha256-base64，口径与 csp-script-hashes 一致：脚本字节、不含标签。 */
export async function sha256ScriptHash(body: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
  let binary = ''
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte)
  return `sha256-${btoa(binary)}`
}

/**
 * 严格校验 Next.js 16 Turbopack 内联 chunk 元数据 push：
 * 仅允许纯 JSON 对象（拒绝数组模块工厂与任意 JS 拼接），键限定为
 * `{ otherChunks, runtimeModuleIds }`，且所有 chunk 路径须为安全的相对
 * `static/chunks/...(.js|.css)`（禁 `..`、`//`、外域协议与 `<script`）。
 */
export function isValidTurbopackChunkPush(body: string): boolean {
  const trimmed = body.trim()
  if (!trimmed || /<script/i.test(trimmed)) return false
  const m = TURBOPACK_PUSH_RE.exec(trimmed)
  if (!m) return false
  try {
    const parsed = JSON.parse(m[1]!) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false
    const rec = parsed as Record<string, unknown>
    const keys = Object.keys(rec)
    if (keys.length === 0) return false
    for (const k of keys) {
      if (!TURBOPACK_ALLOWED_KEYS.has(k)) return false
    }
    let hasItem = false
    if ('otherChunks' in rec) {
      if (!Array.isArray(rec.otherChunks)) return false
      for (const item of rec.otherChunks) {
        if (
          typeof item !== 'string' ||
          !TURBOPACK_CHUNK_PATH_RE.test(item) ||
          item.includes('..') ||
          item.includes('//')
        ) {
          return false
        }
      }
      if (rec.otherChunks.length > 0) hasItem = true
    }
    if ('runtimeModuleIds' in rec) {
      if (!Array.isArray(rec.runtimeModuleIds)) return false
      for (const id of rec.runtimeModuleIds) {
        const okNum = typeof id === 'number' && Number.isInteger(id) && id >= 0
        const okStr = typeof id === 'string' && TURBOPACK_MODULE_ID_RE.test(id)
        if (!okNum && !okStr) return false
      }
      if (rec.runtimeModuleIds.length > 0) hasItem = true
    }
    return hasItem
  } catch {
    return false
  }
}

function isValidFlightPayloadTuple(rawJson: string): boolean {
  try {
    const parsed = JSON.parse(rawJson) as unknown
    if (!Array.isArray(parsed) || parsed.length === 0) return false
    const kind = parsed[0]
    if (kind === 0) return parsed.length === 1
    if (kind === 1 || kind === 3) return parsed.length === 2 && typeof parsed[1] === 'string'
    if (kind === 2) return parsed.length === 2
    return false
  } catch {
    return false
  }
}

const DEFERRED_LAYOUT_SCRIPTS: readonly string[] = [
  DEV_SW_CACHE_CLEANUP_SCRIPT,
  BAIDU_AUTO_PUSH_SCRIPT,
]

function extractNextFlightDataText(body: string): string | null {
  const trimmed = body.trim()
  if (!trimmed || /<script/i.test(trimmed)) return null
  const single = NEXT_FLIGHT_SINGLE_RE.exec(trimmed)
  if (!single) return null
  const rawJson = single[1] ?? single[2]
  if (rawJson === undefined) return null
  try {
    const parsed = JSON.parse(rawJson) as unknown
    if (!Array.isArray(parsed) || parsed.length !== 2) return null
    if (parsed[0] !== 1 || typeof parsed[1] !== 'string') return null
    return parsed[1]
  } catch {
    return null
  }
}

/**
 * 严格校验 Next.js 16 `__next_f` 流式载荷 push（拒绝尾随语句、非 JSON 参数与未知元组类型）：
 * 仅允许 Next.js `use-flight-response.js` / `stream-ops.node.js` 实产的
 * `[0]`（可选紧跟 `;self.__next_f.push([2, formState])`）、`[1, string]`、`[2, formState]`、`[3, string]`。
 */
export function isValidNextFlightScript(body: string): boolean {
  const trimmed = body.trim()
  if (!trimmed || /<script/i.test(trimmed)) return false
  const single = NEXT_FLIGHT_SINGLE_RE.exec(trimmed)
  if (single) {
    const rawJson = single[1] ?? single[2]
    if (rawJson !== undefined && isValidFlightPayloadTuple(rawJson)) return true
  }
  if (trimmed.startsWith(NEXT_FLIGHT_BOOTSTRAP_PAIR_PREFIX)) {
    const endStrip = trimmed.endsWith(');') ? 2 : trimmed.endsWith(')') ? 1 : 0
    if (!endStrip) return false
    const rawJson = trimmed.slice(NEXT_FLIGHT_BOOTSTRAP_PAIR_PREFIX.length, -endStrip)
    try {
      const parsed = JSON.parse(rawJson) as unknown
      return Array.isArray(parsed) && parsed.length === 2 && parsed[0] === 2
    } catch {
      return false
    }
  }
  return false
}

/**
 * 严格内联脚本形态白名单（未知形态一律拒缓存并回落 nonce 直连）：
 * - application/ld+json：必须通过 JSON.parse() 才合法（数据块不进 script-src）；
 * - PREPAINT_SCRIPT_HASHES：9 个编译期常量预绘脚本（含 self.__next_s 严格双键解包复算）；
 * - Next.js flight：严格 JSON 解析校验 `[0]/[1,str]/[2,x]/[3,str]` 且无 `<script`、无尾随语句；
 * - Turbopack chunk push：严格 JSON 对象 `{ otherChunks, runtimeModuleIds }` 校验；
 * - Next.js 流式运行时：$RC/$RB/$RV/$RM、$RT 与精确 $RB=[];$RV=;$RC；
 * - GA 配置段：严格正则锁定白名单 G-ID；
 * - dev SW 清理段：静态 localhost/127.0.0.1 清理逻辑（无用户输入）。
 */
export function isKnownInlineScriptShape(script: InlineScript, hash: string): boolean {
  const lowerType = (script.type ?? '').trim().toLowerCase()
  if (lowerType === 'application/ld+json') {
    try {
      JSON.parse(script.body)
      return true
    } catch {
      return false
    }
  }
  if (PREPAINT_HASH_SET.has(hash)) return true
  const body = script.body.trim()
  if (!body) return false
  if (isValidNextFlightScript(body)) return true
  if (isValidTurbopackChunkPush(body)) return true
  if (NEXT_STREAM_HELPER_RE.test(body) && !/<script/i.test(body)) return true
  if (body === REACT_RT_BOOTSTRAP) return true
  const normalizedBody = body.replace(/\r\n/g, '\n')
  if (normalizedBody.startsWith(REACT_RB_RV_RC_PREFIX)) {
    const tail = normalizedBody.slice(REACT_RB_RV_RC_PREFIX.length)
    if (tail === '' || REACT_RC_CALLS_RE.test(tail)) return true
  }
  if (GA_CONFIG_RE.test(body)) return true
  if (
    body.includes("window.location.hostname !== 'localhost'") &&
    body.includes('127.0.0.1') &&
    body.includes('serviceWorker') &&
    body.includes('getRegistrations') &&
    body.includes('caches.delete')
  ) {
    return true
  }
  // Turbopack / Next 生产压缩版 dev-sw-cache-cleanup 或 __next_s 引导块
  if (
    script.id === 'dev-sw-cache-cleanup' &&
    body.includes('localhost') &&
    body.includes('serviceWorker') &&
    !body.includes('fetch(') &&
    // 用正则而非字面子串：opaque 零求值守卫按行扫 eval 调用形状，
    // 字面量会被误报为求值点；正则判据更严（eval 与括号间带空白也拒认）。
    !/\beval\s*\(/.test(body)
  ) {
    return true
  }
  return false
}

export type HomeGuardSignal =
  | 'degraded-catalog'
  | 'degraded-banner'
  | 'low-volume'
  | 'low-site-count'
  | 'oversize'
  | 'truncated'
  | 'manifest-unavailable'
  | 'partial-script-unavailable'
  | 'hash-failed'
  | 'csp-too-large'
  | 'unknown-inline-script'
  | 'nonce-present'
  | 'too-many-hashes'

export interface HomeHtmlInspection {
  cacheable: boolean
  signals: HomeGuardSignal[]
  /** 仅含可执行内联脚本的 sha256（去重，不含 non-executable ld+json） */
  hashes: string[]
  bytes: number
  siteCount: number | null
  unknownScriptCount: number
}

/** 提取 flight 内 totalCount 之和（仅作 env 注入阈值的同形态相对基线）。 */
export function extractSiteCountSignal(html: string): number | null {
  const re = /\\?"totalCount\\?"\s*:\s*(\d+)/g
  let sum = 0
  let found = false
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    sum += Number(m[1])
    found = true
  }
  return found ? sum : null
}

export interface InspectHomeHtmlOptions {
  minBytes?: number
  minSiteCount?: number
  manifestHashes?: readonly string[]
  hashFn?: (body: string) => Promise<string>
}

export interface GetOrFillHomeMicroCacheOptions {
  manifestHashes?: readonly string[]
  hashFn?: (body: string) => Promise<string>
}

/** 多信号检查首页 HTML：任一异常信号命中即拒缓存。 */
export async function inspectHomeHtml(
  html: string,
  options: InspectHomeHtmlOptions = {},
): Promise<HomeHtmlInspection> {
  const bytes = new TextEncoder().encode(html).length
  const signals: HomeGuardSignal[] = []
  const manifest = options.manifestHashes ?? PREPAINT_SCRIPT_HASHES
  if (!validateScriptHashManifest(manifest)) signals.push('manifest-unavailable')
  if (/\\?"degradedCatalog\\?"\s*:\s*true/.test(html)) signals.push('degraded-catalog')
  if (html.includes(HOME_DEGRADED_CATALOG_MESSAGE)) signals.push('degraded-banner')
  const minBytes = options.minBytes ?? HOME_MICRO_CACHE_MIN_BYTES
  if (bytes < minBytes) signals.push('low-volume')
  if (bytes > HOME_MICRO_CACHE_MAX_BYTES) signals.push('oversize')
  if (!/<\/html>\s*$/i.test(html.trimEnd())) signals.push('truncated')
  const siteCount = extractSiteCountSignal(html)
  if (options.minSiteCount !== undefined && siteCount !== null && siteCount < options.minSiteCount) {
    signals.push('low-site-count')
  }
  if (hasUnclosedScriptTag(html)) signals.push('partial-script-unavailable')
  const scripts = extractInlineScripts(html)
  const manifestSet = new Set(validateScriptHashManifest(manifest) ? manifest.map((h) => h.trim()) : [])
  const hashFn = options.hashFn ?? sha256ScriptHash
  const hashSet = new Set<string>()
  const flightChunks: string[] = []
  let unknownScriptCount = 0
  let noncePresent = false
  let hashFailed = false
  let partialHashInvalid = false
  for (const script of scripts) {
    if (script.hasNonce) noncePresent = true
    const lowerType = (script.type ?? '').trim().toLowerCase()
    let hash = ''
    try {
      hash = (await hashFn(script.body)).trim()
    } catch {
      hashFailed = true
      continue
    }
    if (!SCRIPT_HASH_TOKEN_RE.test(hash)) {
      partialHashInvalid = true
      continue
    }
    let isKnown = manifestSet.has(hash) || isKnownInlineScriptShape(script, hash)
    if (!isKnown) {
      const prepaintBody = extractPrepaintScriptFromNextS(script.body)
      if (prepaintBody !== null) {
        try {
          const innerHash = (await hashFn(prepaintBody)).trim()
          if (manifestSet.has(innerHash)) isKnown = true
        } catch {
          hashFailed = true
          continue
        }
      }
    }
    if (!isKnown) {
      unknownScriptCount += 1
    }
    // 数据块（application/ld+json）不受 script-src 控制，不占 CSP 头体积
    if (lowerType !== 'application/ld+json') {
      hashSet.add(hash)
      const flightText = extractNextFlightDataText(script.body)
      if (flightText !== null) flightChunks.push(flightText)
    }
  }
  // Next.js `<Script strategy="afterInteractive"|"lazyOnload">` 的内联脚本不在初始 SSR `<script>`
  // 标签中，而在客户端水合时从 `__next_f` flight 载荷动态插入 DOM。拼接全部已校验 `[1, string]`
  // flight 分片后匹配（防跨分片截断），仅对真实出现的根布局静态常量脚本实时计算 sha256 放行（零静态抄 hash）。
  if (flightChunks.length > 0) {
    const allFlightText = flightChunks.join('')
    for (const deferred of DEFERRED_LAYOUT_SCRIPTS) {
      if (allFlightText.includes(deferred) || allFlightText.includes(JSON.stringify(deferred))) {
        try {
          const deferredHash = (await hashFn(deferred)).trim()
          if (SCRIPT_HASH_TOKEN_RE.test(deferredHash)) {
            hashSet.add(deferredHash)
          } else {
            partialHashInvalid = true
          }
        } catch {
          hashFailed = true
        }
      }
    }
  }
  if (hashFailed) signals.push('hash-failed')
  if (partialHashInvalid && !signals.includes('partial-script-unavailable')) {
    signals.push('partial-script-unavailable')
  }
  if (noncePresent) signals.push('nonce-present')
  if (unknownScriptCount > 0) signals.push('unknown-inline-script')
  const hashes = [...hashSet]
  if (hashes.length > HOME_MICRO_CACHE_MAX_HASHES) signals.push('too-many-hashes')
  return { cacheable: signals.length === 0, signals, hashes, bytes, siteCount, unknownScriptCount }
}

export interface HomeCacheEntry {
  html: string
  cspHeaderName: 'Content-Security-Policy' | 'Content-Security-Policy-Report-Only' | null
  cspValue: string | null
  reportingEndpoints: string | null
  storedAt: number
  expiresAt: number
  bytes: number
  hashCount: number
}

export interface HomeFillResult {
  status: number
  html: string
  contentType: string | null
  setCookie: boolean
}

export interface HomeMicroCacheStats {
  hits: number
  misses: number
  staleGood: number
  rejected: number
  unavailable: number
  coalescedQueries: number
  circuitOpens: number
  circuitShortCircuits: number
  circuitRecoveries: number
  lastRecoveredAt: number | null
}

interface HomeMicroCacheStore {
  entry: HomeCacheEntry | null
  dirty: boolean
  generation: number
  inflight: Promise<HomeFillOutcome> | null
  fillToken: string | null
  circuitOpenUntil: number
  circuitReason: string | null
  stats: HomeMicroCacheStats
}

const STORE_KEY = '__navhubHomeMicroCacheStore'

function store(): HomeMicroCacheStore {
  const g = globalThis as Record<string, unknown>
  let s = g[STORE_KEY] as HomeMicroCacheStore | undefined
  if (!s) {
    s = {
      entry: null,
      dirty: false,
      generation: 0,
      inflight: null,
      fillToken: null,
      circuitOpenUntil: 0,
      circuitReason: null,
      stats: {
        hits: 0,
        misses: 0,
        staleGood: 0,
        rejected: 0,
        unavailable: 0,
        coalescedQueries: 0,
        circuitOpens: 0,
        circuitShortCircuits: 0,
        circuitRecoveries: 0,
        lastRecoveredAt: null,
      },
    }
    g[STORE_KEY] = s
  }
  return s
}

/** 显式打开 60s 负缓存熔断（清空缓存防共享、递增 generation 防在途旧填充回写、输出零 PII 诊断日志）。 */
export function tripHomeMicroCacheCircuit(
  reason: string,
  now: number = Date.now(),
  meta?: { unknownCount?: number },
): string {
  const s = store()
  const safeReason = sanitizeCircuitReason(reason)
  s.entry = null
  s.dirty = false
  s.generation += 1
  s.circuitOpenUntil = now + HOME_MICRO_CACHE_UNKNOWN_SCRIPT_COOLDOWN_MS
  s.circuitReason = safeReason
  s.stats.circuitOpens += 1
  s.stats.unavailable += 1
  console.warn(
    `[home-micro-cache] circuit opened reason=${safeReason} cooldownMs=${HOME_MICRO_CACHE_UNKNOWN_SCRIPT_COOLDOWN_MS} unknown=${meta?.unknownCount ?? 0}`,
  )
  return safeReason
}

/**
 * 失效：标 dirty + generation++（防在途填充把旧模板回写覆盖），并复位熔断。
 * 不立即删除未过期好模板：若紧接的回源撞降级（rejected），好模板继续服务至 TTL 到期
 * （绝不续命）；若回源触发 unavailable，熔断会立刻清空并回落 nonce 直连。
 */
export function invalidateHomeMicroCache(): void {
  const s = store()
  const prevReason = s.circuitReason
  s.dirty = true
  s.generation += 1
  s.circuitOpenUntil = 0
  s.circuitReason = null
  if (prevReason) {
    console.info(`[home-micro-cache] circuit reset reason=invalidate prevReason=${sanitizeCircuitReason(prevReason)}`)
  }
}

export function recordCoalescedHomeQuery(): void {
  store().stats.coalescedQueries += 1
}

export function peekHomeMicroCache(now: () => number = Date.now): {
  hasEntry: boolean
  dirty: boolean
  generation: number
  circuitOpen: boolean
  circuitOpenUntil: number
  circuitReason: string | null
  stats: HomeMicroCacheStats
} {
  const s = store()
  const t = now()
  return {
    hasEntry: s.entry !== null,
    dirty: s.dirty,
    generation: s.generation,
    circuitOpen: s.circuitOpenUntil > 0 && t < s.circuitOpenUntil,
    circuitOpenUntil: s.circuitOpenUntil,
    circuitReason: s.circuitReason,
    stats: { ...s.stats },
  }
}

export function resetHomeMicroCacheForTest(): void {
  const s = store()
  s.entry = null
  s.dirty = false
  s.generation = 0
  s.inflight = null
  s.circuitOpenUntil = 0
  s.circuitReason = null
  s.stats = {
    hits: 0,
    misses: 0,
    staleGood: 0,
    rejected: 0,
    unavailable: 0,
    coalescedQueries: 0,
    circuitOpens: 0,
    circuitShortCircuits: 0,
    circuitRecoveries: 0,
    lastRecoveredAt: null,
  }
}

/** 进程内随机填充令牌（永不下发给客户端响应）。 */
export function homeFillToken(): string {
  const s = store()
  if (!s.fillToken) s.fillToken = crypto.randomUUID()
  return s.fillToken
}

export type HomeFillOutcome =
  | { kind: 'hit'; entry: HomeCacheEntry }
  | { kind: 'miss'; entry: HomeCacheEntry; recovered?: boolean }
  | { kind: 'stale-good'; entry: HomeCacheEntry; signals: HomeGuardSignal[] }
  | {
      kind: 'rejected'
      fill: HomeFillResult
      inspection: HomeHtmlInspection
      cspFallback?: 'nonce'
      primarySignal?: HomeGuardSignal
    }
  | { kind: 'unavailable'; reason: string; circuitReason?: string; signals?: HomeGuardSignal[] }

const HARD_UNAVAILABLE_SIGNAL_PRIORITY: readonly HomeGuardSignal[] = [
  'manifest-unavailable',
  'hash-failed',
  'partial-script-unavailable',
]

const DEGRADED_CATALOG_SIGNALS: readonly HomeGuardSignal[] = [
  'degraded-catalog',
  'degraded-banner',
]

const SOFT_UNAVAILABLE_SIGNAL_PRIORITY: readonly HomeGuardSignal[] = [
  'unknown-inline-script',
  'nonce-present',
  'too-many-hashes',
]

function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const name = (err as { name?: unknown }).name
  return name === 'AbortError' || name === 'TimeoutError'
}

function normalizeStatusReason(status: number): string {
  if (Number.isInteger(status) && status >= 100 && status <= 599) return `status-${status}`
  return 'status-invalid'
}

function buildEntry(
  html: string,
  inspection: HomeHtmlInspection,
  env: Record<string, string | undefined>,
  now: number,
): HomeCacheEntry | null {
  const mode: CspMode = resolveCspMode(env)
  const reportUri = env.NAVHUB_CSP_REPORT_URI || '/api/csp-report'
  const cspValue =
    mode === 'off'
      ? null
      : buildCspHeaderValue({
          mode: { kind: 'hash', hashes: inspection.hashes },
          reportUri,
          posthogHost: env.NEXT_PUBLIC_POSTHOG_HOST,
        })
  if (cspValue && new TextEncoder().encode(cspValue).length > HOME_MICRO_CACHE_MAX_CSP_BYTES) {
    return null
  }
  return {
    html,
    cspHeaderName:
      mode === 'off' ? null : mode === 'enforce' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only',
    cspValue,
    reportingEndpoints: mode === 'off' ? null : `csp-endpoint="${reportUri}"`,
    storedAt: now,
    expiresAt: now + HOME_MICRO_CACHE_TTL_MS,
    bytes: inspection.bytes,
    hashCount: inspection.hashes.length,
  }
}

/** 取缓存或填充（single-flight：并发洪峰只回源一次；unavailable 全集一律熔断清缓存、不共享、不双渲染）。 */
export async function getOrFillHomeMicroCache(
  fill: () => Promise<HomeFillResult | null>,
  env: Record<string, string | undefined>,
  now: () => number = Date.now,
  options: GetOrFillHomeMicroCacheOptions = {},
): Promise<HomeFillOutcome> {
  const s = store()
  const t = now()
  // 熔断冷却期内短路返回，绝不共享旧缓存、绝不发起回源双渲染
  if (s.circuitOpenUntil > 0 && t < s.circuitOpenUntil) {
    const safeCircuitReason = sanitizeCircuitReason(s.circuitReason)
    s.stats.circuitShortCircuits += 1
    s.stats.unavailable += 1
    return {
      kind: 'unavailable',
      reason: 'circuit-open',
      circuitReason: safeCircuitReason,
      signals: [safeCircuitReason as HomeGuardSignal],
    }
  }
  const manifest = options.manifestHashes ?? PREPAINT_SCRIPT_HASHES
  if (!validateScriptHashManifest(manifest)) {
    const safeReason = tripHomeMicroCacheCircuit('manifest-unavailable', t)
    return {
      kind: 'unavailable',
      reason: safeReason,
      circuitReason: safeReason,
      signals: ['manifest-unavailable'],
    }
  }
  if (s.entry && !s.dirty && t < s.entry.expiresAt) {
    s.stats.hits += 1
    return { kind: 'hit', entry: s.entry }
  }
  if (s.inflight) return s.inflight
  const wasRecovering = s.circuitOpenUntil > 0 && s.circuitReason !== null
  const prevCircuitReason = s.circuitReason
  const generationAtStart = s.generation
  const tripIfCurrent = (
    reason: string,
    signals?: HomeGuardSignal[],
    unknownCount = 0,
  ): HomeFillOutcome => {
    const safeReason = sanitizeCircuitReason(reason)
    if (s.generation === generationAtStart) {
      tripHomeMicroCacheCircuit(safeReason, now(), { unknownCount })
    } else {
      s.stats.unavailable += 1
    }
    return {
      kind: 'unavailable',
      reason: safeReason,
      circuitReason: s.generation !== generationAtStart && s.circuitReason ? s.circuitReason : safeReason,
      ...(signals ? { signals } : {}),
    }
  }
  const promise = (async (): Promise<HomeFillOutcome> => {
    let result: HomeFillResult | null
    try {
      result = await fill()
    } catch (err) {
      return tripIfCurrent(isTimeoutError(err) ? 'fill-timeout' : 'fill-failed')
    }
    if (!result) return tripIfCurrent('fill-failed')
    if (result.status !== 200) return tripIfCurrent(normalizeStatusReason(result.status))
    if (result.setCookie) return tripIfCurrent('set-cookie')
    if (!result.contentType?.toLowerCase().includes('text/html')) return tripIfCurrent('non-html')
    const minBytes = Number(env.NAVHUB_HOME_MIN_BYTES) || undefined
    const minSiteCount = Number(env.NAVHUB_HOME_MIN_SITE_COUNT) || undefined
    const inspection = await inspectHomeHtml(result.html, {
      minBytes,
      minSiteCount,
      manifestHashes: options.manifestHashes,
      hashFn: options.hashFn,
    })
    const hardUnavailableSignal = HARD_UNAVAILABLE_SIGNAL_PRIORITY.find((sig) =>
      inspection.signals.includes(sig),
    )
    if (hardUnavailableSignal) {
      return tripIfCurrent(hardUnavailableSignal, inspection.signals, inspection.unknownScriptCount)
    }
    const degradedSignal = DEGRADED_CATALOG_SIGNALS.find((sig) =>
      inspection.signals.includes(sig),
    )
    const softUnavailableSignal = SOFT_UNAVAILABLE_SIGNAL_PRIORITY.find((sig) =>
      inspection.signals.includes(sig),
    )
    // Phase C 口径对齐：显式目录降级页遇软熔断信号（unknown-inline-script / nonce-present / too-many-hashes）时，
    // 降级拒缓存优先于打开 60s 熔断（绝不入缓存、也不把未知脚本放进 hash CSP，强制回落 per-request nonce CSP）。
    if (degradedSignal && softUnavailableSignal) {
      console.warn(
        `[home-micro-cache] degraded fill rejected with nonce fallback signals=${inspection.signals.join(',')} soft=${softUnavailableSignal} bytes=${inspection.bytes} unknown=${inspection.unknownScriptCount}`,
      )
      s.stats.rejected += 1
      return {
        kind: 'rejected',
        fill: result,
        inspection,
        cspFallback: 'nonce',
        primarySignal: degradedSignal,
      }
    }
    if (softUnavailableSignal) {
      return tripIfCurrent(softUnavailableSignal, inspection.signals, inspection.unknownScriptCount)
    }
    const goodEntry = s.entry && now() < s.entry.expiresAt ? s.entry : null
    if (!inspection.cacheable) {
      console.warn(
        `[home-micro-cache] fill rejected signals=${inspection.signals.join(',')} bytes=${inspection.bytes} siteCount=${inspection.siteCount ?? 'null'}`,
      )
      if (goodEntry) {
        s.stats.staleGood += 1
        return { kind: 'stale-good', entry: goodEntry, signals: inspection.signals }
      }
      s.stats.rejected += 1
      return {
        kind: 'rejected',
        fill: result,
        inspection,
        primarySignal: degradedSignal ?? inspection.signals[0],
      }
    }
    const entry = buildEntry(result.html, inspection, env, now())
    if (!entry) {
      return tripIfCurrent('csp-too-large', ['csp-too-large'])
    }
    s.stats.misses += 1
    if (s.generation !== generationAtStart) {
      // 填充期间发生失效或超时熔断：本次结果绝不回写缓存或解除熔断
      return { kind: 'miss', entry }
    }
    s.entry = entry
    s.dirty = false
    s.circuitOpenUntil = 0
    s.circuitReason = null
    if (wasRecovering) {
      s.stats.circuitRecoveries += 1
      s.stats.lastRecoveredAt = now()
      console.info(
        `[home-micro-cache] circuit recovered prevReason=${sanitizeCircuitReason(prevCircuitReason)}`,
      )
      return { kind: 'miss', entry, recovered: true }
    }
    return { kind: 'miss', entry }
  })()
  s.inflight = promise
  try {
    return await promise
  } finally {
    if (s.inflight === promise) s.inflight = null
  }
}

/** 降级透传响应组装配对 hash CSP（off 档或清单不可用返回 null）。 */
export function buildRejectedFillCsp(
  inspection: HomeHtmlInspection,
  env: Record<string, string | undefined>,
): { headerName: 'Content-Security-Policy' | 'Content-Security-Policy-Report-Only'; value: string } | null {
  const mode = resolveCspMode(env)
  if (mode === 'off') return null
  if (!validateScriptHashManifest(PREPAINT_SCRIPT_HASHES)) return null
  const reportUri = env.NAVHUB_CSP_REPORT_URI || '/api/csp-report'
  return {
    headerName: mode === 'enforce' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only',
    value: buildCspHeaderValue({
      mode: { kind: 'hash', hashes: inspection.hashes },
      reportUri,
      posthogHost: env.NEXT_PUBLIC_POSTHOG_HOST,
    }),
  }
}
