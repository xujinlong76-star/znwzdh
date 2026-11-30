/**
 * 公开页标题 slug 化（唯一事实源，W3-06）。
 *
 * 曾有两份逐字相同的实现并存：中枢 `apps/api/src/routes/public-pages.ts` 与
 * 前端 `apps/web-overlay/src/lib/public-pages.ts`，后者的注释自认“改一处就要
 * 改另一处”。现实现只留在这里，两端都从 `@navhub/core` 导入（前端保留
 * `lib/public-pages.ts` 的 re-export，调用点不用动）。
 *
 * 标题 slug 化：中文标题 slug 化后为空是常态，兜底 'nav' 再拼随机后缀，
 * 不把标题原文（可能含隐私信息）塞进 slug。
 */
export function slugifyPublicPageTitle(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return base || "nav";
}
