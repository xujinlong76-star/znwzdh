/**
 * 安全随机数（CodeQL #132 不安全的随机性修复）。
 *
 * 背景：`quick-tools-drawer.tsx` 的 UUID 回退分支曾用 `Math.random()`
 *（V8 xorshift128+，状态可观测、可预测）生成 UUID v4 的全部随机位——
 * 攻击者拿到几个已生成的 UUID 就能推算 PRNG 状态、预测后续 UUID。
 * 本文件统一用浏览器标准 Web Crypto API，且永不回退到 `Math.random()`。
 */

/** 可注入的最小 Crypto 接口（便于测试覆盖回退分支）。 */
export interface SecureRandomSource {
  getRandomValues<T extends ArrayBufferView>(array: T): T
  randomUUID?: () => string
}

// 取 Web Crypto 安全随机源；环境不支持时抛错
function defaultCrypto(): SecureRandomSource {
  if (typeof globalThis === "undefined" || typeof globalThis.crypto === "undefined") {
    throw new Error("当前环境不支持 Web Crypto 安全随机数，无法生成随机值")
  }
  return globalThis.crypto as SecureRandomSource
}

/**
 * 安全随机整数 [0, max)：拒绝采样（rejection sampling），消除取模偏差。
 *
 * 原理：只接受落在 [0, floor(256/max)*max) 内的字节再取模——被拒绝的尾巴
 * 正是会造成偏差的那部分。取 0–15 时 256 可被 16 整除、limit=256，零拒绝、零开销。
 */
export function secureRandomInt(max: number, source: SecureRandomSource = defaultCrypto()): number {
  if (!Number.isInteger(max) || max <= 0 || max > 256) {
    throw new RangeError(`secureRandomInt 的 max 须为 1–256 的整数，收到 ${max}`)
  }
  const buf = new Uint8Array(1)
  const limit = Math.floor(256 / max) * max
  let v: number
  do {
    source.getRandomValues(buf)
    v = buf[0]
  } while (v >= limit)
  return v % max
}

/**
 * UUID v4：优先 `crypto.randomUUID()`；无 `randomUUID` 时用 `getRandomValues`
 * + 拒绝采样回退；`crypto` 完全不可用时抛错——绝不静默降级到 `Math.random()`。
 */
export function generateSecureUuid(source: SecureRandomSource = defaultCrypto()): string {
  if (typeof source.randomUUID === "function") {
    return source.randomUUID()
  }
  if (typeof source.getRandomValues !== "function") {
    throw new Error("当前环境不支持 Web Crypto 安全随机数，无法生成 UUID")
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    // x 位：0–15 均匀；y 位：8–11 均匀（变体位 10xx）
    const v = c === "x" ? secureRandomInt(16, source) : secureRandomInt(4, source) + 8
    return v.toString(16)
  })
}

/**
 * 会话熵（模块加载时算一次）：Web Crypto 整体缺失时的降级 id 靠它区分用户。
 * 此前降级是 `t<毫秒>-<计数>`，两个用户同毫秒首次生成必然碰撞（计数都是 1），
 * 匿名身份/收藏夹 id 会跨用户串号。熵源取本会话独有量：performance.timeOrigin
 * 与 now 的高精度小数、UA/语言/硬件并发数——不冒充安全随机，只防碰撞；
 * 正常环境永远走 generateSecureUuid，降级 id 仍明说可预测、只作本机临时身份。
 */
let sessionEntropy: string | null = null
let fallbackCounter = 0

function computeSessionEntropy(): string {
  const parts: string[] = []
  try {
    const perf = globalThis.performance
    if (perf) parts.push(String(perf.timeOrigin), String(perf.now()))
  } catch { /* performance 不可用时靠其余熵源 */ }
  try {
    const nav = globalThis.navigator as Navigator | undefined
    if (nav) parts.push(nav.userAgent ?? "", nav.language ?? "", String(nav.hardwareConcurrency ?? ""))
  } catch { /* navigator 不可用时靠其余熵源 */ }
  parts.push(String(Date.now()))
  // FNV-1a 混合成定长串，避免把 UA 原文拼进 id
  let h1 = 2166136261
  let h2 = 42424242
  const joined = parts.join("|")
  for (let i = 0; i < joined.length; i++) {
    h1 = Math.imul(h1 ^ joined.charCodeAt(i), 16777619)
    h2 = Math.imul(h2 ^ joined.charCodeAt(i), 16777619) ^ (h2 >>> 13)
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36)
}

/**
 * 生成 id：优先安全 UUID；Web Crypto 整体缺失时降级为
 * `fb-<时刻>-<会话熵>-<计数>`（同毫秒跨用户不碰撞、同会话内计数防重）。
 * 供匿名身份/本地收藏夹等「功能必须可用、但正常环境必须不可预测」的场景。
 */
export function generateIdWithFallback(): string {
  try {
    return generateSecureUuid()
  } catch {
    if (sessionEntropy === null) sessionEntropy = computeSessionEntropy()
    fallbackCounter += 1
    return `fb-${Date.now().toString(36)}-${sessionEntropy}-${fallbackCounter.toString(36)}`
  }
}
