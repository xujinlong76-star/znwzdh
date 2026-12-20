/**
 * 场景包投稿复核（admin scope）：列表 + 通过/驳回。
 *
 * 复核只改 status，不自动把投稿变成可上线场景包——投稿没有站点数据，
 * 「通过」只是承认选题有价值，编辑仍需在 SCENE_PACKS 里手工配置步骤与
 * 检索词（否则用户输入会直接污染召回源）。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppContext } from "../context.ts";
import { listReviews, reviewSubmission } from "../scene-submissions.ts";
import { notFound } from "./shared.ts";

const reviewInput = z.object({ decision: z.enum(["approved", "rejected"]) });
const statusInput = z.enum(["pending", "approved", "rejected"]);

// 注册场景评价路由：场景投稿审核列表与处理（admin）
export const sceneReviewRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  app.get(
    "/api/admin/scene-submissions",
    { config: { scope: "admin", cache: { maxAge: 0 } } },
    async (req) => {
      const q = (req.query ?? {}) as { status?: string; limit?: string };
      const parsed = statusInput.safeParse(q.status ?? "pending");
      const status = parsed.success ? parsed.data : "pending";
      const limit = Number(q.limit ?? 50);
      const items = await listReviews(ctx.repo, status, Number.isFinite(limit) ? limit : 50);
      return { ok: true, status, total: items.length, items };
    },
  );

  app.patch(
    "/api/admin/scene-submissions/:id",
    { config: { scope: "admin" } },
    async (req, reply) => {
      const parsed = reviewInput.safeParse(req.body ?? {});
      if (!parsed.success) {
        reply.code(400);
        return { error: "INVALID_REQUEST", message: "decision 只能是 approved / rejected" };
      }
      const { id } = req.params as { id: string };
      const result = await reviewSubmission(ctx.repo, id, parsed.data.decision, {
        actor: req.auth.actor,
        actorKind: req.auth.kind,
        ip: req.ip,
      });
      if (result.status === "not_found") return notFound(reply, `投稿不存在：${id}`);
      if (result.status === "conflict") {
        reply.code(409);
        return {
          error: "REVIEW_STATE_CONFLICT",
          message: `投稿当前状态为 ${result.submission.status}，仅 pending 投稿可复核`,
        };
      }
      return { ok: true, submission: result.submission };
    },
  );
};
