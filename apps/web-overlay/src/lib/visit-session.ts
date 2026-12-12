/**
 * 首访会话身份（SPEC-FIRST-VISIT-WIRING-2026-12-09 · AC-V1）。
 *
 * 首访埋点需要一个「一个标签页 = 一个会话」的身份，用来算北极星
 * 「首访成功导航率」：分子=该 sessionId 有过 success，分母=出现过
 * first_visit_navigation 的 sessionId 去重数。
 *
 * 生成口径**逐字复用** `hooks/use-crdt-roaming.ts` 的 clientId 逻辑
 * （那里是 CRDT presence 的会话身份）：
 *   - 先读 sessionStorage['navhub_crdt_client_id']，有则复用；
 *   - 无则 `'client_' + Math.random().toString(36).slice(2, 9)` 并写回同一键。
 *
 * 刻意不新造存储键：同一标签页的 CRDT presence 与首访埋点必须是同一个身份，
 * 否则「首访会话」与「协同会话」两个口径各算各的，指标对不上。
 *
 * 已知局限（SPEC §3.1 接受）：sessionStorage 按标签页隔离、复制标签页会复制 id；
 * 与 CRDT presence 既有取舍一致，不引入设备指纹（隐私面扩张，本批不做）。
 */

/** 与 CRDT presence 共用的会话身份存储键（不新建键） */
export const VISIT_SESSION_STORAGE_KEY = 'navhub_crdt_client_id'

/** 会话身份取值口径：与服务端 eventId / sessionId 的 z 校验同口径 */
const VISIT_SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

/**
 * 取当前标签页的首访会话身份。
 *
 * SSR（无 window）返回 null——服务端渲染不执行埋点，调用方据此跳过。
 * 已有值若不合口径（历史脏值 / 被写坏），按「无值」重新生成，避免把
 * 非法 sessionId 送进服务端 400。
 *
 * @returns 会话身份；服务端渲染或存储不可用时为 null
 */
export function getVisitSessionId(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const existing = window.sessionStorage.getItem(VISIT_SESSION_STORAGE_KEY)
    if (existing && VISIT_SESSION_ID_PATTERN.test(existing)) return existing
    const generated = 'client_' + Math.random().toString(36).slice(2, 9)
    window.sessionStorage.setItem(VISIT_SESSION_STORAGE_KEY, generated)
    return generated
  } catch {
    // 隐私模式 / 存储被禁：拿不到稳定身份就不发埋点（宁缺不脏）
    return null
  }
}

/**
 * 基线事件 id（AC-V4 红线）。
 *
 * 基线与成功**必须**用不同 eventId：无 siteId 的事件只受
 * `events_event_id_null_site_uniq(kind, event_id)` 保护，共用同一键会让
 * 后到的成功事件被索引判重丢弃，指标恒 0。
 */
export function firstVisitBaseEventId(sessionId: string): string {
  return `fv-${sessionId}-base`
}

/** 成功事件 id（AC-V4 红线，与基线必须互异） */
export function firstVisitSuccessEventId(sessionId: string): string {
  return `fv-${sessionId}-success`
}
