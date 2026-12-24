/**
 * URL 主机归属判定（CodeQL `js/incomplete-url-substring-sanitization` 根治）。
 *
 * 与 `packages/core/src/url-host.ts` 及 `apps/web-overlay/src/lib/safe-url.ts`
 * 同语义实现（`.mjs` 无法 import `.ts`，故就地一份）；三份行为由
 * `scripts/url-host-parity.test.ts` 机械钉住等价，改动任一份时 parity 测试会红。
 *
 * 规则（与 TS 版逐行一致）：
 *   - `new URL(rawUrl)` 解析，非法 URL 返回 `false`；
 *   - 协议必须为 `http:` / `https:`；
 *   - 主机名严格比对：`hostname === host || hostname.endsWith('.' + host)`。
 */

function normalizeAllowedHost(host) {
  const raw = String(host ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  if (!raw) return "";
  // IDNA/IPv6 归一到 WHATWG hostname 口径：münchen.de -> xn--mnchen-3ya.de、
  // ::1 -> [::1]、0177.0.0.1 -> 127.0.0.1。只小写比对时，IDN 白名单条目
  // 永远匹配不上已 punycode 的 hostname（静默 fail-closed 的配置陷阱）。
  // 解析不了的条目（如带端口的 github.com:8080）按原样比对，保持 fail-closed。
  const candidate = raw.includes(":") && !raw.startsWith("[") ? `[${raw}]` : raw;
  try {
    return new URL(`https://${candidate}`).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return raw;
  }
}

/**
 * 判定 `rawUrl` 是否属于 `allowedHosts` 任一主机（含其子域）。
 * 只判定“主机归属”，不管 userinfo；无方案裸串 `new URL` 抛错 -> `false`。
 */
export function isAllowedHost(rawUrl, allowedHosts) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return false;
  // 安全判定对垃圾输入必须拒绝而不是抛错：非数组白名单直接 false
  // （2026-12-03 parity 实证：条目为 null/数字时旧 TS 实现抛 TypeError）。
  if (!Array.isArray(allowedHosts)) return false;
  let hostname;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    // WHATWG 保留主机名末尾的点（https://github.com./x -> "github.com."），去点再比对。
    hostname = u.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return false;
  }
  if (!hostname) return false;
  for (const host of allowedHosts) {
    const h = normalizeAllowedHost(host);
    if (!h) continue;
    if (hostname === h || hostname.endsWith(`.${h}`)) return true;
  }
  return false;
}

/** 是否为可解析的 http(s) 绝对 URL（替代 `value.startsWith('http')` 嗅探）。 */
export function isAbsoluteHttpUrl(value) {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const u = new URL(value.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * 站点 URL 归一化解析（替代 `raw.startsWith('http') ? raw : `https://${raw}``）。
 * http(s) 绝对 URL 原样返回；裸串补 `https://` 再解析；非法返回 `null`。
 */
export function parseSiteUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol === "http:" || u.protocol === "https:") return u;
    // 非 http(s) 方案：若串里已有 `://`，它就是带方案的绝对 URL（如 httpx://），
    // 不补方案（`https://httpx://evil.com` 会被 WHATWG 解析成主机名 httpx，
    // 属于误解析）；只有无 `://` 的裸串才补 `https://` 再试。
    if (trimmed.includes("://")) return null;
  } catch {
    // 无方案裸串，补 https:// 再试。
  }
  // scheme-like 前缀（mailto:、tel:、c:\ 等）是非 http(s) 绝对 URL 的形态：
  // 直接判 null，不补 https:// 把它误解析成主机名（mailto:a@b.com 曾被
  // 解析成 https://b.com/）。host:port 裸串（冒号后纯数字）与带点主机名
  // （example.com:8080）不在此列，继续走补方案路径。
  const schemeLike = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (
    schemeLike &&
    !schemeLike[1]?.includes(".") &&
    !/^\d+([/?#]|$)/.test(trimmed.slice(schemeLike[0].length))
  ) {
    return null;
  }
  try {
    return new URL(`https://${trimmed}`);
  } catch {
    return null;
  }
}
