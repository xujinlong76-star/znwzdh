/**
 * 场景收藏（账号域）：/api/me/scene-favorites
 *
 * 走 /api/me BFF：身份由 Web 服务端注入签名，前端不拼身份头。
 * 匿名用户仍可用本机 localStorage（前端兜底），登录后由前端把本机收藏
 * 合并上来（POST 幂等），之后换设备登录即可读到同一份。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppContext } from "../context.ts";
import {
  addSceneFavorite,
  listSceneFavorites,
  removeSceneFavorite,
} from "../scene-favorites.ts";
import { identityTrusted, requestIdentityOf } from "./shared.ts";

const bodyInput = z.object({ sceneId: z.string().min(1).max(64) });

// 注册我的场景路由：场景收藏列表 / 添加 / 删除（身份签名校验）
export const meSceneRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  // 取请求身份：签名不可信或无身份时返回 401 错误体
  async function identityOfRequest(req: unknown, reply: { code: (n: number) => void }) {
    if (!identityTrusted(ctx, req as never)) {
      reply.code(401);
      return { error: "身份未受信：需要 Bearer token 或有效的身份签名" } as const;
    }
    const identity = requestIdentityOf(req as never);
    if (!identity) {
      reply.code(401);
      return { error: "缺少登录身份" } as const;
    }
    return (await ctx.repo.resolveIdentity(identity)) as string;
  }

  app.get(
    "/api/me/scene-favorites",
    { config: { scope: "public", rateLimit: { max: 120, timeWindow: "1 minute" }, cache: { maxAge: 0 } } },
    async (req, reply) => {
      const identity = await identityOfRequest(req, reply);
      if (typeof identity !== "string") return identity;
      const items = await listSceneFavorites(ctx.repo, identity);
      return { ok: true, items };
    },
  );

  app.post(
    "/api/me/scene-favorites",
    { config: { scope: "public", rateLimit: { max: 240, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const identity = await identityOfRequest(req, reply);
      if (typeof identity !== "string") return identity;
      const parsed = bodyInput.safeParse(req.body ?? {});
      if (!parsed.success) {
        reply.code(400);
        return { error: "INVALID_REQUEST", message: "sceneId 无效" };
      }
      await addSceneFavorite(ctx.repo, identity, parsed.data.sceneId);
      const items = await listSceneFavorites(ctx.repo, identity);
      reply.code(201);
      return { ok: true, items };
    },
  );

  app.delete(
    "/api/me/scene-favorites/:sceneId",
    { config: { scope: "public", rateLimit: { max: 240, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const identity = await identityOfRequest(req, reply);
      if (typeof identity !== "string") return identity;
      const { sceneId } = req.params as { sceneId: string };
      if (!sceneId) {
        reply.code(400);
        return { error: "INVALID_REQUEST", message: "sceneId 无效" };
      }
      await removeSceneFavorite(ctx.repo, identity, sceneId);
      const items = await listSceneFavorites(ctx.repo, identity);
      return { ok: true, items };
    },
  );
};
