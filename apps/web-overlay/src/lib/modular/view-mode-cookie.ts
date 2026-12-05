/**
 * 网址展示模式 Cookie 读写契约（前后端同构，零 React / next/headers 依赖）。
 *
 * 作用：解决仅靠 localStorage 持久化导致 SSR 首帧只能按默认 standard 渲染、
 * 客户端水合后瞬间跳变目标模式引发 CLS / 闪烁的问题。
 * - 写侧：每次经 `home-diy-storage` 提交或水合配置时同步写入 `nav_view_mode` Cookie；
 * - 读侧：`src/proxy.ts` 在 `/` 读 Cookie 并透明重写到预渲染变体 `/vm/[mode]`，
 *   `app/page.tsx` 再从路由参数取初始模式，经 `InitialViewModeContext` 供客户端首帧消费；
 *   首页不调 `cookies()`，ISR（revalidate=60）与零水合警告同时成立。
 * - 冲突裁决：Cookie 是 SSR 权威；Cookie 丢失时以服务端渲染出的模式为准，
 *   localStorage 里的旧模式不再在挂载后覆盖首帧（避免闪一下再跳模式）。
 */
import {
  normalizeCardDisplayMode,
  VALID_CARD_DISPLAY_MODES,
  type CanonicalCardDisplayMode,
  type CardDisplayMode,
} from './card-display-modes'

export const NAV_VIEW_MODE_COOKIE = 'nav_view_mode'
// R29：有效期由 1 年缩短到 180 天——只是展示模式偏好，不值得留一年的
// 跨站可读 Cookie；用户半年不回访就回到默认模式重新选。
export const NAV_VIEW_MODE_COOKIE_MAX_AGE_S = 15552000 // 180 days

const VALID_MODE_SET: ReadonlySet<string> = new Set(VALID_CARD_DISPLAY_MODES)

/** 安全解析 Cookie 字符串中的展示模式值；缺失或非法值返回 null（绝不抛错） */
export function parseViewModeCookie(raw: string | null | undefined): CanonicalCardDisplayMode | null {
  if (!raw || typeof raw !== 'string') return null
  let decoded = raw.trim()
  try {
    decoded = decodeURIComponent(decoded).trim()
  } catch {
    // 非法百分号编码直接按无效值处理
    return null
  }
  if (!decoded || !VALID_MODE_SET.has(decoded)) return null
  return normalizeCardDisplayMode(decoded)
}

/**
 * 构造标准化的 Set-Cookie / document.cookie 赋值串。
 *
 * R29：https 部署时追加 `Secure`（默认按当前页面协议判定，显式 opts.secure
 * 可覆盖；http 下写 Secure 会被浏览器直接丢弃，所以不能无条件加）。
 * 故意不加 `HttpOnly`：首帧水合要靠客户端 JS 读这个 Cookie（见
 * readClientViewModeCookie），HttpOnly 会让 document.cookie 读不到它；
 * 值只是展示模式枚举，无鉴权影响，Secure + SameSite=Lax 已够用。
 */
export function serializeViewModeCookie(
  mode: CardDisplayMode,
  opts?: { secure?: boolean },
): string {
  const canonical = normalizeCardDisplayMode(mode)
  const secure =
    opts?.secure ?? (typeof window !== 'undefined' && window.location.protocol === 'https:')
  return (
    `${NAV_VIEW_MODE_COOKIE}=${encodeURIComponent(canonical)}; Path=/; ` +
    `Max-Age=${NAV_VIEW_MODE_COOKIE_MAX_AGE_S}; SameSite=Lax${secure ? '; Secure' : ''}`
  )
}

/** 浏览器端写入 `nav_view_mode` Cookie（SSR 或受限环境安全静默跳过） */
export function writeViewModeCookie(mode: CardDisplayMode): void {
  if (typeof document === 'undefined') return
  try {
    document.cookie = serializeViewModeCookie(mode)
  } catch {
    // 隐私模式或受限沙箱允许降级，不阻断主状态写入
  }
}

/** 从 `document.cookie` 读取当前 `nav_view_mode`（解析失败返回 null） */
export function readClientViewModeCookie(): CanonicalCardDisplayMode | null {
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') return null
  const prefix = `${NAV_VIEW_MODE_COOKIE}=`
  const parts = document.cookie.split(';')
  for (const part of parts) {
    const trimmed = part.trim()
    if (trimmed.startsWith(prefix)) {
      return parseViewModeCookie(trimmed.slice(prefix.length))
    }
  }
  return null
}
