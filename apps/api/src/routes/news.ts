/**
 * 快讯栏目 API（SPEC-NEWS-PILOT-2026-12-04 / W355）：
 *  - GET  /api/news              公开读 approved，按 published_at DESC，limit 1..50
 *  - GET  /api/news/:id          公开读单条（仅 approved），不存在 404
 *  - POST /api/news              A 管道：登录用户投稿 → pending（scope=public + 处理器身份闸）
 *  - POST /api/admin/news/:id/review  admin 审核：approve/reject 分叉
 *
 * scope 口径（W339/W341 成例）：登录用户写面声明 public、处理器内做身份闸——
 * 这样匿名请求拿到的是带可执行文案的 401，不会在网关联邦层被一刀切成 403；
 * 审核面是共享实例数据，声明 admin 走框架前置鉴权。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppContext } from "../context.ts";
import { insertNewsItem, listNewsItems, getNewsItem, reviewNewsItem } from "@navhub/store";
import { httpUrl } from "@navhub/core";
import { badRequest, identityTrusted, notFound, requestIdentityOf, userDomainWriteAllowed } from "./shared.ts";
import { sendError } from "../error-envelope.ts";

const submitInput = z.object({
  title: z.string().min(2, "标题至少两个字").max(80, "标题最多 80 字"),
  summary: z.string().max(240, "摘要最多 240 字").optional(),
  // P0-3：sourceUrl 强制 http(s) 协议校验（httpUrl 与入库契约同口径），
  // javascript:/data: 等伪协议不得落库（存储型 XSS 面）；空串视为未填。
  sourceUrl: z
    .union([z.literal(""), httpUrl("来源链接必须是 http(s) 绝对地址")])
    .refine((v) => v.length <= 500, "来源链接最多 500 字")
    .optional()
    .nullable(),
  publishedAt: z.number().int().positive().optional(),
  tags: z.array(z.string().max(24)).max(8).optional(),
});
const reviewInput = z.object({ decision: z.enum(["approved", "rejected"]) });

export const newsRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  app.get(
    "/api/news",
    {
      // ISR 口径（W355 接线）：公开只读、全体同权 —— 允许共享缓存 s-maxage，
      // 过期后 stale-while-revalidate 300s 内先给旧列表、后台刷新（用户不等）。
      // onSend 仍做身份降级：带 cookie / authorization 的请求退回 private，
      // 共享缓存不会把个性化响应串到一起（见 server.ts PERSONALIZATION_HEADERS）。
      config: { scope: "public", cache: { maxAge: 60, etag: true, sharedMaxAge: 60, staleWhileRevalidate: 300 } },
    },
    async (req) => {
      const q = (req.query ?? {}) as { limit?: string };
      const raw = Number(q.limit);
      const limit = Number.isFinite(raw) ? Math.max(1, Math.min(50, Math.floor(raw))) : 20;
      const items = await listNewsItems(ctx.repo, { status: "approved", limit });
      return { ok: true, degraded: null, total: items.length, items };
    },
  );

  app.get(
    "/api/news/:id",
    {
      // 单条快讯内容基本不变：共享缓存 300s + SWR 600s；404 分支由 onSend 落 no-store。
      config: { scope: "public", cache: { maxAge: 300, etag: true, sharedMaxAge: 300, staleWhileRevalidate: 600 } },
    },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const item = await getNewsItem(ctx.repo, id);
      // 只公开 approved：待审/驳回的条目不能靠猜 id 读到（数据诚实）
      if (!item || item.status !== "approved") return notFound(reply, `快讯不存在：${id}`);
      return { ok: true, item };
    },
  );

  app.post(
    "/api/news",
    { config: { scope: "public", rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      if (!identityTrusted(ctx, req as never)) {
        reply.code(401);
        return { error: "UNAUTHORIZED", message: "身份未受信：需要 Bearer token 或有效的身份签名" };
      }
      const identity = requestIdentityOf(req as never);
      if (!identity) {
        reply.code(401);
        return { error: "UNAUTHORIZED", message: "缺少登录身份" };
      }
      if (!userDomainWriteAllowed(req as never, "write")) {
        return sendError(reply, 403, "READONLY_TOKEN", "当前令牌为只读，无法投稿快讯");
      }
      const parsed = submitInput.safeParse(req.body ?? {});
      if (!parsed.success) return badRequest(reply, "参数无效", parsed.error.issues);
      const item = await insertNewsItem(ctx.repo, {
        id: `news-user-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        title: parsed.data.title,
        summary: parsed.data.summary ?? "",
        sourceUrl: parsed.data.sourceUrl || null,
        publishedAt: parsed.data.publishedAt ?? Date.now(),
        tags: parsed.data.tags ?? [],
      });
      // P0-3：记录提交者与审计日志。news_items Schema 已冻结（无 submitted_by
      // 列），提交者归属落 audit_logs（actor=提交身份、target=条目 id），
      // 审核与追责以审计链为准。
      await ctx.repo
        .audit({
          ip: req.ip,
          actor: identity,
          actorKind: "user",
          action: "news.submit",
          target: item.id,
          diff: { title: item.title, sourceUrl: item.sourceUrl },
        })
        .catch(() => {
          // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
        });
      reply.code(201);
      return { ok: true, item };
    },
  );

  app.post(
    "/api/admin/news/:id/review",
    { config: { scope: "admin", rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const parsed = reviewInput.safeParse(req.body ?? {});
      if (!parsed.success) return badRequest(reply, "decision 只能是 approved / rejected", parsed.error.issues);
      const { id } = req.params as { id: string };
      const item = await getNewsItem(ctx.repo, id);
      if (!item) return notFound(reply, `快讯不存在：${id}`);
      const { changed, item: current } = await reviewNewsItem(ctx.repo, id, parsed.data.decision);
      if (!changed) {
        // 只有 pending 可审；并发重复点击/已审条目不改写终态（幂等：二次点击拿到当前态）
        return { ok: true, item: current, note: "该条目已不在待审状态，未重复修改" };
      }
      await ctx.repo.audit({
        ip: req.ip,
        actor: req.auth.actor,
        actorKind: req.auth.kind,
        action: `news.review.${parsed.data.decision}`,
        target: id,
        diff: { from: item.status, to: parsed.data.decision },
      }).catch(() => {
        // 审计写入失败不阻断审核回执
      });
      return { ok: true, item: current };
    },
  );
};
