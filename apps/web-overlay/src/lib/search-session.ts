/**
 * 搜索会话键 F6（Phase 0 埋点，见 research/search-study/05-metrics.md §5.2）。
 *
 * 一串随机串，只用来把「同一次浏览里的几次搜索与点击」串成一个会话，
 * 不携带任何身份：不与 userId 做长期映射表，不进注销/导出的数据口径，
 * 关标签页即焚（sessionStorage 是按标签页隔离的）。
 *
 * 传输方式：
 *   - 搜索请求：`X-Navhub-Session-Id` 头（不走 query——query 会残留在浏览器历史、
 *     网关访问日志里，还会把 20 秒搜索缓存按会话切碎；头不进 Vary、不进缓存键）。
 *   - 点击事件：`/api/events` 请求体的 `sessionId` 字段（body 不进日志）。
 *
 * 生成策略与 newClickEventId 同源：优先 `crypto.randomUUID()`，
 * 非安全上下文（http 内网直连 :8787）退回时间 + 随机串——会话键只要求
 * 「同一标签页内稳定、不同标签页不同」，不要求不可猜或全局唯一。
 */

export const SEARCH_SESSION_HEADER = "X-Navhub-Session-Id";

/** 会话键在 sessionStorage 里的键名 */
const SESSION_STORAGE_KEY = "navhub.search.sessionId";

/** 与服务端 search.ts / telemetry.ts 同一口径：1–64 位 [A-Za-z0-9_-] */
export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function newSessionId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (typeof uuid === "string" && uuid) return uuid;
  return "s-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
}

/**
 * 取本标签页的会话键；没有就生成一个存进 sessionStorage。
 *
 * SSR / 隐私模式 / 存储被禁时返回 null——调用方按「没带」处理，
 * 绝不能因为拿不到键就让搜索或点击上报失败。
 * 已存的值若被改脏（不在字符集内），直接换一串新的覆盖掉。
 */
export function getSearchSessionId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const store = window.sessionStorage;
    const existing = store.getItem(SESSION_STORAGE_KEY);
    if (existing && SESSION_ID_RE.test(existing)) return existing;
    const fresh = newSessionId();
    store.setItem(SESSION_STORAGE_KEY, fresh);
    return fresh;
  } catch {
    return null;
  }
}

/** 搜索请求用的会话头；拿不到键时返回空对象（不改变既有请求形状） */
export function sessionHeaders(): Record<string, string> {
  const id = getSearchSessionId();
  return id ? { [SEARCH_SESSION_HEADER]: id } : {};
}
