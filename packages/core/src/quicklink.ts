/**
 * Quicklinks（参数化快捷链接）服务端校验：与前端
 * `apps/web-overlay/src/lib/quicklinks.ts` 的 `validateQuicklink` 同口径。
 *
 * 前端是 vendored 底座、不依赖 @navhub/*，两份实现靠同一组语义用例对齐：
 * 前缀归一（trim → 去首个 `!` → 小写）后必须匹配 1–15 个 [a-z0-9_-]；
 * 模板恰好一个 `{q}`、不在 origin（协议/域名段）、探针替换后必须是
 * 无 userinfo 的 http(s) 绝对 URL、长度 ≤2048、无控制/不可见/双向字符。
 *
 * 成对语义：quickPrefix 与 templateUrl 要么同有、要么同无；
 * 半对（只有一个）一律非法——半截 quicklink 在任何一端都不可用，
 * 落库只会制造「看起来同步了、用起来没反应」的假状态。
 */

import { INVISIBLE_OR_BIDI_PATTERN } from "./plugin-manifest.ts";

/** 模板 URL 长度上限（字符），与前端 QUICKLINK_MAX_TEMPLATE_LENGTH 一致 */
export const QUICKLINK_MAX_TEMPLATE_LENGTH = 2048;

/** 前缀归一后必须匹配：1–15 个小写字母 / 数字 / _ / - */
export const QUICKLINK_PREFIX_PATTERN = /^[a-z0-9_-]{1,15}$/;

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export interface QuicklinkPair {
  quickPrefix: string | null;
  templateUrl: string | null;
}

export type QuicklinkPairResult =
  | { ok: true; quickPrefix: string | null; templateUrl: string | null }
  | { ok: false; reason: string };

/** 前缀归一：trim → 去首个 `!` → 小写（非字符串按空处理） */
export function normalizeQuicklinkPrefix(raw: unknown): string {
  const trimmed = (typeof raw === "string" ? raw : "").trim();
  const withoutBang = trimmed.startsWith("!") ? trimmed.slice(1) : trimmed;
  return withoutBang.toLowerCase();
}

/** `{q}` 在 origin 里的位置：scheme / authority / null（不在 origin 里） */
function placeholderOriginLocation(templateUrl: string): "scheme" | "authority" | null {
  const placeholderIndex = templateUrl.indexOf("{q}");
  if (placeholderIndex === -1) return null;
  const schemeEnd = templateUrl.indexOf("://");
  if (schemeEnd === -1) return null;
  if (placeholderIndex < schemeEnd) return "scheme";
  const authority = templateUrl.slice(schemeEnd + 3);
  const authorityEnd = authority.search(/[/#?]/);
  const authorityLength = authorityEnd === -1 ? authority.length : authorityEnd;
  return placeholderIndex - (schemeEnd + 3) < authorityLength ? "authority" : null;
}

/** 探针替换后是否为无 userinfo 的 http(s) 绝对 URL（与前端 isSafeHttpUrl 同口径） */
function isSafeHttpUrl(value: string): boolean {
  if (CONTROL_CHARS.test(value)) return false;
  try {
    const u = new URL(value);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (u.username || u.password) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * 校验一对 quicklink 字段。双空（null/空串）= 合法清除；
 * 顺序即优先级：半对 → 坏前缀 → 控制字符 → 超长 → 占位符个数 →
 * 占位符在 origin → 探针不安全。
 */
export function validateQuicklinkPair(input: {
  quickPrefix?: unknown;
  templateUrl?: unknown;
}): QuicklinkPairResult {
  const prefix = normalizeQuicklinkPrefix(input.quickPrefix);
  const templateUrl = (typeof input.templateUrl === "string" ? input.templateUrl : "").trim();
  if (!prefix && !templateUrl) return { ok: true, quickPrefix: null, templateUrl: null };
  if (!prefix || !templateUrl) {
    return { ok: false, reason: "quickPrefix 与 templateUrl 必须成对提供或成对清除" };
  }
  if (!QUICKLINK_PREFIX_PATTERN.test(prefix)) {
    return { ok: false, reason: "前缀只能用 1–15 个小写字母、数字、_ 或 -" };
  }
  if (CONTROL_CHARS.test(templateUrl) || INVISIBLE_OR_BIDI_PATTERN.test(templateUrl)) {
    return { ok: false, reason: "模板含控制字符或不可见/双向控制字符" };
  }
  if (templateUrl.length > QUICKLINK_MAX_TEMPLATE_LENGTH) {
    return { ok: false, reason: `模板超过 ${QUICKLINK_MAX_TEMPLATE_LENGTH} 字符上限` };
  }
  const placeholders = (templateUrl.match(/\{q\}/g) ?? []).length;
  if (placeholders !== 1) {
    return { ok: false, reason: "模板里必须恰好有一个 {q} 占位符" };
  }
  const originLocation = placeholderOriginLocation(templateUrl);
  if (originLocation === "scheme") return { ok: false, reason: "{q} 不能出现在协议里" };
  if (originLocation === "authority") return { ok: false, reason: "{q} 不能出现在域名里" };
  if (!isSafeHttpUrl(templateUrl.replaceAll("{q}", "__probe__"))) {
    return { ok: false, reason: "模板必须是绝对 http(s) 地址，且不能带用户名密码" };
  }
  return { ok: true, quickPrefix: prefix, templateUrl };
}

/**
 * 同步落库口径：合法对原样（归一后）返回，非法对收敛为双 null。
 * 与 normalizeFavoriteTags 同理——批量同步里一条脏数据不许卡死整批。
 */
export function normalizeQuicklinkPair(quickPrefix: unknown, templateUrl: unknown): QuicklinkPair {
  const r = validateQuicklinkPair({ quickPrefix, templateUrl });
  return r.ok
    ? { quickPrefix: r.quickPrefix, templateUrl: r.templateUrl }
    : { quickPrefix: null, templateUrl: null };
}
