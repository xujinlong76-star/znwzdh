/**
 * 采集来源注册表管理接口（/api/admin/crawl-sources）。
 *
 * 独立成插件而不是并进 crawl-operations.ts：后者包含大量尚未接线的审核/
 * 金标路由，整只注册会把未完成的端点一起暴露。这里只开放管理台已调用的
 * 四个端点；四条 config.scope 声明同时是 hub 网关策略的生成来源。
 */
import { isIP } from "node:net";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { isBlockedIp } from "@navhub/ai";
import { httpUrl } from "@navhub/core";
import type { AppContext } from "../context.ts";
import { runCrawlSource } from "../crawl-engine.ts";
import { sendError } from "../error-envelope.ts";

const CRAWL_SOURCE_KINDS = ["sitemap", "rss", "page"] as const;
const MAX_INTERVAL_MS = 7 * 24 * 60 * 60_000;

/** 来源 URL 入库前安全预检：仅允许无凭据公网 http/https，拦截内网 IP 与 localhost。 */
function validateCrawlSourceSafety(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "采集来源只允许 http/https 协议";
    if (u.username || u.password) return "采集来源 URL 不允许携带用户名或密码";
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
      return "采集来源不允许指向本机或内网域名";
    }
    if (isIP(host) && isBlockedIp(host)) return "采集来源不允许指向私有或保留 IP 网段";
    return null;
  } catch {
    return "采集来源 URL 格式无效";
  }
}

// 注册抓取源路由：抓取源 CRUD（admin）
export const crawlSourcesRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  app.get("/api/admin/crawl-sources", { config: { scope: "admin", cache: { maxAge: 0 } } }, async (req, reply) => {
    const parsed = z.object({
      limit: z.coerce.number().int().min(1).max(500).default(100),
    }).safeParse(req.query ?? {});
    if (!parsed.success) { return sendError(reply, 400, undefined, "采集来源列表参数无效"); }
    const items = await ctx.repo.listCrawlSources(parsed.data.limit);
    return { ok: true, items };
  });

  app.post("/api/admin/crawl-sources", { config: { scope: "admin", rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const body = z.object({
      url: httpUrl(),
      kind: z.enum(CRAWL_SOURCE_KINDS).default("sitemap"),
      priority: z.number().int().min(-100).max(100).default(0),
      intervalMs: z.number().int().min(60_000).max(MAX_INTERVAL_MS).default(3_600_000),
    }).safeParse(req.body ?? {});
    if (!body.success) { return sendError(reply, 400, undefined, "采集来源数据格式无效", body.error.issues); }
    const unsafeReason = validateCrawlSourceSafety(body.data.url);
    if (unsafeReason) { return sendError(reply, 400, "UNSAFE_CRAWL_SOURCE_URL", unsafeReason); }
    const duplicate = await ctx.repo.findCrawlSourceByUrl(body.data.url);
    if (duplicate) { return sendError(reply, 409, undefined, "该采集来源 URL 已登记"); }
    const item = await ctx.repo.createCrawlSource({
      url: body.data.url,
      kind: body.data.kind,
      priority: body.data.priority,
      intervalMs: body.data.intervalMs,
    });
    await ctx.repo.audit({
      ip: req.ip, actor: String(req.auth?.actor ?? "admin"), actorKind: String(req.auth?.kind ?? "session"),
      action: "crawl.source.create", target: item.id, diff: { url: body.data.url, kind: body.data.kind },
    });
    return { ok: true, item };
  });

  app.patch("/api/admin/crawl-sources/:id", { config: { scope: "admin", rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const params = z.object({ id: z.string().min(1).max(128) }).safeParse(req.params ?? {});
    if (!params.success) { return sendError(reply, 400, undefined, "采集来源 ID 无效"); }
    const body = z.object({
      url: httpUrl().optional(),
      kind: z.enum(CRAWL_SOURCE_KINDS).optional(),
      enabled: z.boolean().optional(),
      priority: z.number().int().min(-100).max(100).optional(),
      intervalMs: z.number().int().min(60_000).max(MAX_INTERVAL_MS).optional(),
    }).safeParse(req.body ?? {});
    if (!body.success) { return sendError(reply, 400, undefined, "采集来源数据格式无效", body.error.issues); }
    const existing = await ctx.repo.getCrawlSourceById(params.data.id);
    if (!existing) { return sendError(reply, 404, undefined, "采集来源不存在"); }
    const patch = body.data;
    if (patch.url !== undefined) {
      const unsafeReason = validateCrawlSourceSafety(patch.url);
      if (unsafeReason) { return sendError(reply, 400, "UNSAFE_CRAWL_SOURCE_URL", unsafeReason); }
      const clash = await ctx.repo.findCrawlSourceByUrl(patch.url, params.data.id);
      if (clash) { return sendError(reply, 409, undefined, "该采集来源 URL 已登记"); }
    }
    if (
      patch.url === undefined &&
      patch.kind === undefined &&
      patch.enabled === undefined &&
      patch.priority === undefined &&
      patch.intervalMs === undefined
    ) {
      return sendError(reply, 400, undefined, "没有需要更新的字段");
    }
    const item = await ctx.repo.updateCrawlSource(params.data.id, patch);
    await ctx.repo.audit({
      ip: req.ip, actor: String(req.auth?.actor ?? "admin"), actorKind: String(req.auth?.kind ?? "session"),
      action: "crawl.source.update", target: params.data.id, diff: patch,
    });
    return { ok: true, item };
  });

  app.delete("/api/admin/crawl-sources/:id", { config: { scope: "admin", rateLimit: { max: 60, timeWindow: "1 minute" } } }, async (req, reply) => {
    const params = z.object({ id: z.string().min(1).max(128) }).safeParse(req.params ?? {});
    if (!params.success) { return sendError(reply, 400, undefined, "采集来源 ID 无效"); }
    const existing = await ctx.repo.getCrawlSourceById(params.data.id);
    if (!existing) { return sendError(reply, 404, undefined, "采集来源不存在"); }
    await ctx.repo.deleteCrawlSource(params.data.id);
    await ctx.repo.audit({
      ip: req.ip, actor: String(req.auth?.actor ?? "admin"), actorKind: String(req.auth?.kind ?? "session"),
      action: "crawl.source.delete", target: params.data.id,
    });
    return { ok: true };
  });

  /** 手动试采预览（dryRun=true）或立即采集指定来源（dryRun=false） */
  app.post("/api/admin/crawl-sources/:id/run", { config: { scope: "admin", rateLimit: { max: 12, timeWindow: "1 minute" } } }, async (req, reply) => {
    const params = z.object({ id: z.string().min(1).max(128) }).safeParse(req.params ?? {});
    if (!params.success) { return sendError(reply, 400, undefined, "采集来源 ID 无效"); }
    const body = z.object({
      dryRun: z.boolean().default(false),
      maxUrls: z.coerce.number().int().min(1).max(50).default(15),
    }).safeParse(req.body ?? {});
    if (!body.success) { return sendError(reply, 400, undefined, "触发采集参数无效", body.error.issues); }
    const existing = await ctx.repo.getCrawlSourceById(params.data.id);
    if (!existing) { return sendError(reply, 404, undefined, "采集来源不存在"); }

    const report = await runCrawlSource(ctx, existing, {
      dryRun: body.data.dryRun,
      maxUrls: body.data.maxUrls,
    });
    await ctx.repo.audit({
      ip: req.ip,
      actor: String(req.auth?.actor ?? "admin"),
      actorKind: String(req.auth?.kind ?? "session"),
      action: body.data.dryRun ? "crawl.source.dry_run" : "crawl.source.run",
      target: existing.id,
      diff: {
        dryRun: body.data.dryRun,
        status: report.status,
        discovered: report.discoveredCount,
        upserted: report.upsertedCount,
        failed: report.failedCount,
      },
    });
    return { ok: true, report };
  });
};
