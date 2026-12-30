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
import { scenePackById } from "../ai-finder.ts";
import { getGeneratedScene } from "../scene-generated.ts";
import {
  addSceneFavorite,
  listSceneFavorites,
  MAX_SCENE_FAVORITES_PER_IDENTITY,
  removeSceneFavorite,
} from "../scene-favorites.ts";
import { identityTrusted, requestIdentityOf } from "./shared.ts";

// trim 后再判长度：前端收藏 id 已 trim，服务端不归一会让「 make-ppt 」
// 与「make-ppt」成为两行，列表里出现肉眼看不见的重复收藏
const bodyInput = z.object({
  sceneId: z
    .string()
    .max(128)
    .transform((s) => s.trim())
    .pipe(z.string().min(1).max(64)),
});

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
      // 存在校验：只收静态场景包或已保存的生成场景。此前任意字符串都落库，
      // 登录身份可按 240/min 注入垃圾行，全量回传列表随之无界放大。
      // 本机合并上来的旧 id 若场景已下线/改名会在这里被拒——前端静默
      // 保留本机副本，不弹错，属可接受的清理语义。
      const { sceneId } = parsed.data;
      const exists =
        scenePackById(sceneId) !== null ||
        (/^gen-[0-9a-f]{12}$/.test(sceneId) && (await getGeneratedScene(ctx.repo, sceneId)) !== null);
      if (!exists) {
        reply.code(404);
        return { error: "SCENE_NOT_FOUND", message: "场景不存在" };
      }
      const added = await addSceneFavorite(ctx.repo, identity, sceneId);
      if (!added) {
        reply.code(400);
        return {
          error: "FAVORITES_LIMIT",
          message: `场景收藏已达上限 ${MAX_SCENE_FAVORITES_PER_IDENTITY} 个`,
        };
      }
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
      const sceneId = ((req.params as { sceneId: string }).sceneId ?? "").trim();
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
