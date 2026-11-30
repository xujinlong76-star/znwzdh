import { parseSiteUrl } from "./url-host.ts";

/**
 * GitHub blob 链接转 raw 链接（唯一事实源，W3-06）。
 *
 * `github.com/<owner>/<repo>/blob/<branch>/<path>` →
 * `raw.githubusercontent.com/<owner>/<repo>/<branch>/<path>`。
 *
 * 曾有两份近乎相同的实现并存：中枢
 * `apps/api/src/routes/plugins/p4-publish-and-engage.ts` 与前端
 * `apps/web-overlay/src/lib/safe-url.ts`，且口径有漂移——前端版多
 * `.replace(/\.$/, '')`（主机名去尾点），同一 URL 两端判定可能不一致。
 * 现以带尾点处理的那版为准统一在这里，两端都从 `@navhub/core` 导入
 * （前端保留 `lib/safe-url.ts` 的 re-export，调用点不用动）。
 *
 * 主机名必须用 URL 解析判定（`parseSiteUrl`），不用子串 includes：子串
 * 匹配会被 `github.com.evil.com` 或查询串里的 `github.com/` 绕过，旧实现
 * 还会把首次出现的子串换成 raw 域、把请求送到攻击者主机。非 blob 链接
 * 或非 github.com 主机返回 null（调用方保留原 URL，照常走 SSRF 守卫取数）。
 */
export function toRawGithubUrl(raw: string): string | null {
  const u = parseSiteUrl(raw);
  if (!u || u.hostname.toLowerCase().replace(/\.$/, "") !== "github.com") return null;
  if (!u.pathname.includes("/blob/")) return null;
  return `https://raw.githubusercontent.com${u.pathname.replace("/blob/", "/")}${u.search}${u.hash}`;
}
