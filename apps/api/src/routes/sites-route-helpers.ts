/**
 * 站点路由小助手：status 白名单解析与可见站点取数（从 sites.ts 拆出，棘轮真实拆分）。
 */
import type { AppContext } from "../context.ts";
import { isPubliclyVisibleSite } from "../storage.ts";
import { canSeeUnpublishedSites } from "./shared.ts";

const SITE_STATUS_FILTERS = ["active", "pending", "broken", "archived"] as const;
export const parseSiteStatusFilter = (v: unknown): (typeof SITE_STATUS_FILTERS)[number] | undefined =>
  typeof v === "string" && (SITE_STATUS_FILTERS as readonly string[]).includes(v)
    ? (v as (typeof SITE_STATUS_FILTERS)[number])
    : undefined;

// 取可见站点：未公开站点仅对有权限者可见，否则返回 null
export async function findVisibleSite(ctx: AppContext, req: unknown, id: string) {
  const site = await ctx.repo.getSite(id);
  if (!site) return null;
  if (!isPubliclyVisibleSite(site) && !canSeeUnpublishedSites(ctx, req as never)) {
    return null;
  }
  return site;
}
