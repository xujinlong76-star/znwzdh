/**
 * 链接巡检后台路由 (Link Health Admin Routes) —— A10
 *
 * 核心能力：
 * 1. GET  /api/admin/link-health            - 巡检覆盖总览 + 当前坏站清单
 *    （已确认 broken 与连续失败中的站点：失败次数、最近检测时间、错误类型），
 *    数据全部复用巡检本体落库的 health_checks 历史与 sites 健康列，不另起一套检测。
 * 2. POST /api/admin/link-health/visibility - 处置闭环：批量把坏站从前台隐藏 / 恢复展示。
 *    走的开关是 sites.enabled —— 与快照公开投影 isPubliclyVisibleSite 同一口径：
 *    enabled=false 的站点不进任何公开投影（分类、搜索、首页、合集全部消失），
 *    且该字段本就是管理员手动停用位，巡检自愈（status broken↔active）不会冲掉它，
 *    恢复展示必须由运营者显式执行，不会「网站活过来就自动回前台」。
 *
 * 与 /api/admin/audit/*（自治自愈：Wayback/平替提案）是两套系统，互不替代：
 * 那边管「怎么修」，这边管「现在哪些站死了、要不要先从前台拿掉」。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { HEALTH_FAIL_THRESHOLD } from "../jobs.ts";
import { badRequest } from "./shared.ts";
import type { AppContext } from "../context.ts";

const VisibilityBody = z.object({
  siteIds: z.array(z.string().min(1)).min(1).max(200),
  visible: z.boolean(),
});

/** 把巡检的原始错误归到运营者能扫读的类型；归不进的保留原文（error 字段）。 */
function classifyError(error: string | null, httpStatus: number | null): string {
  if (error?.startsWith("伪健康识别")) return "parked_or_soft404";
  if (httpStatus !== null && httpStatus >= 400) return "http_error";
  if (error && /timeout|timed out|ETIMEDOUT|AbortError/i.test(error)) return "timeout";
  if (error && /ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|fetch failed|network/i.test(error)) return "network";
  if (error) return "other";
  return "unknown";
}

// 注册链接健康路由：链接健康总览与可见性（admin）
export const linkHealthRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  app.get("/api/admin/link-health", { config: { scope: "admin" } }, async (req) => {
    // 分页参数：默认一次返回 1000、上限 5000；total 如实上报，截断可翻页取全，
    // 不再是旧实现 listSites(limit:1000) 静默截断后「看起来只有这些」。
    const query = (req.query ?? {}) as { limit?: string; offset?: string };
    const limitRaw = Number(query.limit);
    const offsetRaw = Number(query.offset);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(5000, Math.floor(limitRaw)) : 1000;
    const offset = Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.min(100_000, Math.floor(offsetRaw)) : 0;

    // 坏站清单与总数走仓储 SQL（listUnhealthySites/countUnhealthySites）：
    // 连续失败读持久列 consecutive_failures，不再逐站 recentHealthChecks 数历史
    // （旧实现 1000 站截断 + 逐站 N+1 查询，6,677 站时清单只剩前 1000 站的坏站）。
    const [rows, total, totals, patrol] = await Promise.all([
      ctx.repo.listUnhealthySites({ limit, offset }),
      ctx.repo.countUnhealthySites(),
      ctx.repo.siteHealthTotals(),
      ctx.repo.countSitesByPatrolState().catch(() => ({ unchecked: 0, checked: 0 })),
    ]);

    const items = rows.map((site) => ({
      siteId: site.siteId,
      title: site.title,
      url: site.url,
      categoryId: site.categoryId,
      status: site.status,
      enabled: site.enabled !== false,
      // 持久计数为 0 的 broken 站（历史被保留策略清过/老数据）至少按阈值计，不报 0
      consecutiveFailures:
        site.consecutiveFailures === 0 && site.status === "broken"
          ? HEALTH_FAIL_THRESHOLD
          : site.consecutiveFailures,
      lastCheckedAt: site.lastCheckedAt ?? null,
      httpStatus: site.httpStatus ?? null,
      error: site.error ?? null,
      errorKind: classifyError(site.error ?? null, site.httpStatus ?? null),
    }));

    const checkedTotal = patrol.checked + patrol.unchecked;

    return {
      ok: true,
      summary: {
        totalSites: totals.totalLive,
        checkedSites: patrol.checked,
        uncheckedSites: patrol.unchecked,
        // 空集覆盖率无意义记 null，不报满分 100
        coveragePct: checkedTotal > 0 ? Number(((patrol.checked / checkedTotal) * 100).toFixed(2)) : null,
        brokenCount: totals.brokenCount,
        failingCount: total - totals.brokenCount,
        failThreshold: HEALTH_FAIL_THRESHOLD,
        lastPatrolAt: totals.lastPatrolAt,
      },
      items,
      total,
      limit,
      offset,
    };
  });

  app.post("/api/admin/link-health/visibility", { config: { scope: "admin" } }, async (req, reply) => {
    const parsed = VisibilityBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      return badRequest(reply, "参数无效", parsed.error.issues.map((i) => i.message).join("; "));
    }
    const { siteIds, visible } = parsed.data;
    const uniqueIds = [...new Set(siteIds)];

    // P1-4A：存在性 IN 一次查 + 单条 UPDATE 批量启停，逐行结果由存在性
    // 集合推导（别名 id 解析到 canonical 真正更新，见 batchSetSitesEnabled）。
    // 仓储读/写失败不抛 500：批量写在事务内，抛错即整体回滚无误改，
    // 全部按 not_found 回执（与逐行版读站失败同口径）。
    const resolved = await ctx.repo.batchSetSitesEnabled(uniqueIds, visible).catch(() => new Set<string>());
    const results = uniqueIds.map((siteId) =>
      resolved.has(siteId)
        ? { siteId, ok: true, enabled: visible }
        : { siteId, ok: false, reason: "not_found" },
    );

    const updated = results.filter((r) => r.ok).length;
    await ctx.repo
      .recordEvent("link_health_visibility", {
        meta: { visible, requested: uniqueIds.length, updated },
      })
      .catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });

    return { ok: true, updated, results };
  });
};
