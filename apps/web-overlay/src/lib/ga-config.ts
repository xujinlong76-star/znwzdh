/**
 * GA4 衡量 ID 校验与 gtag 初始化脚本构建（纯函数，无副作用）。
 *
 * 为什么单独抽出：
 * - 此前 `layout.tsx` 直接写 `process.env.GA_ID` 且不 trim，`.env` 行尾空格/CR 会静默关闭 GA；
 * - GA_ID 会内插进 `<script src>` 与内联初始化脚本，必须严格白名单（`^G-[A-Z0-9]+$`），
 *   拒绝任何引号/标签/非法前缀（如 `UA-` / `GTM-` / XSS 载荷）。
 */

const GA4_ID_RE = /^G-[A-Z0-9]+$/;

/**
 * 归一化并校验 GA4 衡量 ID；非法或未配置返回 null。
 */
export function resolveGaId(raw: string | undefined | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return GA4_ID_RE.test(trimmed) ? trimmed : null;
}

/**
 * 构建 gtag.js 初始化脚本；非法 ID 返回空串，避免误注入。
 */
export function buildGtagConfigScript(raw: string | undefined | null): string {
  const safeId = resolveGaId(raw);
  if (!safeId) return "";
  return [
    "window.dataLayer = window.dataLayer || [];",
    "function gtag(){dataLayer.push(arguments);}",
    "gtag('js', new Date());",
    `gtag('config', '${safeId}');`,
  ].join("\n");
}
