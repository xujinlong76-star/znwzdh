/**
 * 场景包只读接口：GET /api/scenes 与 GET /api/scenes/:id
 *
 * 为什么需要：24 个场景包此前只活在 POST /api/ai/find 的进程内展开里，
 * 没有可抓取、可分享的落地页——任务型搜索流量（「做PPT的网站」「做短剧
 * 流程」）全接不住。落地页 /scenes 与 /scenes/{id} 的取数走这里。
 *
 * 口径纪律（与 ai/find 同源，逐条对齐）：
 *  - 数据单一事实源是 ai-finder.ts 的 SCENE_PACKS（定义、说明文案、intro
 *    都在那边），展开逻辑共用 scene-resolve.ts——这里不许再抄一份清单；
 *  - 站点只来自站内混合检索的真实召回（策展词法过滤），查不到的步骤
 *    整步不下发，不编造站点、不给站外 URL；
 *  - 理由文案只用本地拼装（分类 + 简介），不走模型：这是缓存友好的只读
 *    接口，不能让页面内容随模型输出漂移，更不能把本地结果冒充 AI 挑选；
 *  - 检索失败如实以 degraded 标记，不 500、不把部分结果冒充完整。
 */
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import type { AppContext } from "../context.ts";
import type { ScenePack } from "../ai-finder.ts";
import { scenePackById } from "../ai-finder.ts";
import { resolveSceneDetail, resolveSceneSummaries } from "../scene-resolve.ts";
import { generateScene } from "../scene-generate.ts";
import { getGeneratedScene, saveGeneratedScene } from "../scene-generated.ts";
import {
  createSceneSubmission,
  listSceneSubmissions,
} from "../scene-submissions.ts";
import {
  identityTrusted,
  notFound,
  requestIdentityOf,
  userDomainWriteAllowed,
} from "./shared.ts";

const generateInput = z.object({
  query: z.string().min(2, "至少说两个字想办的事").max(200, "描述太长了，浓缩到 200 字内"),
  /** true = 同时落库并返回可分享的 shareId；默认 false，保持临时清单语义 */
  save: z.boolean().optional(),
});

const submissionInput = z.object({
  title: z.string().min(2, "给场景起个名字").max(20, "标题最多 20 字"),
  description: z.string().max(120, "说明最多 120 字").optional(),
  steps: z.array(z.string().max(24)).max(8).optional(),
  sceneId: z.string().max(64).optional(),
});

// 注册场景路由：场景列表 / 详情 / 生成与投稿（公开读，生成限流）
export const scenesRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /** 场景包列表：定义顺序即默认精选顺序，计数全部按本次真实召回算 */
  app.get(
    "/api/scenes",
    { config: { scope: "public", cache: { maxAge: 60, etag: true } } },
    async () => {
      const { scenes, retrievalFailed } = await resolveSceneSummaries(ctx);
      return {
        ok: true,
        degraded: retrievalFailed ? ("error" as const) : null,
        total: scenes.length,
        scenes,
      };
    },
  );

  /**
   * 打开已保存的生成清单（/scenes/g/{id}）：按落库的步骤与检索词重新召回。
   * 不存站点快照——下架/过期的站点自然不会出现；找不到的步骤整步跳过。
   */
  app.get(
    "/api/scenes/g/:id",
    { config: { scope: "public", cache: { maxAge: 60, etag: true } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const stored = await getGeneratedScene(ctx.repo, id);
      if (!stored) return notFound(reply, `生成清单不存在或已被清理：${id}`);
      const pack: ScenePack = {
        id: stored.id,
        title: stored.title || "AI 生成清单",
        description: stored.description || `按「${stored.query}」生成的步骤清单`,
        intro: stored.query,
        steps: stored.plan.steps,
      };
      const { detail, retrievalFailed } = await resolveSceneDetail(ctx, pack);
      return {
        ok: true,
        degraded: retrievalFailed ? ("error" as const) : null,
        mode: stored.mode,
        query: stored.query,
        scene: { ...detail, generated: true },
      };
    },
  );

  /** 场景包详情：步骤顺序即建议使用顺序，每步站点均为站内真实召回 */
  app.get(
    "/api/scenes/:id",
    { config: { scope: "public", cache: { maxAge: 60, etag: true } } },
    async (req, reply) => {
      const { id } = req.params as { id: string };
      const scene = scenePackById(id);
      // 未知 id 如实 404：静默回一个空场景会让落地页生成假页面
      if (!scene) return notFound(reply, `场景包不存在：${id}`);
      const { detail, retrievalFailed } = await resolveSceneDetail(ctx, scene);
      return {
        ok: true,
        degraded: retrievalFailed ? ("error" as const) : null,
        scene: detail,
      };
    },
  );

  /**
   * 一句话生成场景包（P2）：模型拆步骤 → 每步站内真实召回。
   * 不落库、不进 sitemap：返回的是临时 detail（scene.generated=true），
   * 前端必须标「AI 生成·未审核」。同一句话 10 分钟内走缓存，不重复计费。
   */
  app.post(
    "/api/scenes/generate",
    { config: { scope: "public", rateLimit: { max: 6, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const parsed = generateInput.safeParse(req.body ?? {});
      if (!parsed.success) {
        reply.code(400);
        return { error: "INVALID_REQUEST", message: parsed.error.issues[0]?.message || "请求参数错误" };
      }
      const identity = identityTrusted(ctx, req as never) ? requestIdentityOf(req as never) : null;
      const result = await generateScene(ctx, parsed.data.query, identity);
      let shareId: string | null = null;
      if (parsed.data.save) {
        // W340-S1：生成仍匿名可用，落库（保存并分享）必须要有可信身份。
        // identity 在上面已按 identityTrusted 取过；配了 identitySecret 时
        // identityTrusted 对匿名请求也恒 true，所以这里必须用「拿到身份」
        // （identity 非 null）判据，不能单看 identityTrusted，否则 save:true
        // 会无界写 scene_generated（该表无 TTL/上限）。
        if (!identity) {
          reply.code(401);
          return { error: "UNAUTHORIZED", message: "保存生成清单需登录，匿名生成不受影响" };
        }
        // P0-3：落库是写操作，只读个人令牌不得保存（匿名/会话生成不受影响）
        if (!userDomainWriteAllowed(req as never, "write")) {
          reply.code(403);
          return { error: "FORBIDDEN", message: "当前令牌为只读，无法保存生成清单" };
        }
        shareId = await saveGeneratedScene(ctx.repo, {
          query: parsed.data.query,
          plan: result.plan,
          mode: result.mode,
          createdBy: identity,
        });
      }
      return {
        ok: true,
        mode: result.mode,
        degraded: result.degraded,
        scene: result.scene,
        shareId,
        notice:
          result.mode === "ai"
            ? "步骤由 AI 拆解，站点全部来自站内收录；这是一份未审核的临时清单。"
            : result.degraded === "quota"
              ? "今天的 AI 额度已用完，下面是按你的原话检索到的站点（未拆步骤）。"
              : result.degraded === "unconfigured"
                ? "AI 还没配置密钥，下面是按你的原话检索到的站点（未拆步骤）。"
                : "AI 暂时没拆出可用的步骤，下面是按你的原话检索到的站点。",
      };
    },
  );

  /**
   * 场景包投稿（UGC，P2）：标题 + 说明 + 步骤名，落库待复核，按条计 +200 经验。
   * 只收文本，不收站点 id/URL：站点由编辑复核后配置，避免用户输入直接污染召回源。
   */
  app.post(
    "/api/scenes/submissions",
    { config: { scope: "public", rateLimit: { max: 10, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const identity = requestIdentityOf(req as never);
      if (!identity) {
        reply.code(400);
        return { error: "MISSING_IDENTITY", message: "先登录或在当前浏览器生成匿名身份后再投稿" };
      }
      if (!identityTrusted(ctx, req as never)) {
        reply.code(401);
        return { error: "UNAUTHORIZED", message: "需要 Bearer token" };
      }
      if (!userDomainWriteAllowed(req as never, "write")) {
        reply.code(403);
        return { error: "READONLY_TOKEN", message: "当前令牌为只读，无法投稿" };
      }
      const parsed = submissionInput.safeParse(req.body ?? {});
      if (!parsed.success) {
        reply.code(400);
        return { error: "INVALID_REQUEST", message: parsed.error.issues[0]?.message || "请求参数错误" };
      }
      if (parsed.data.sceneId && !scenePackById(parsed.data.sceneId)) {
        reply.code(400);
        return { error: "INVALID_REQUEST", message: `场景包不存在：${parsed.data.sceneId}` };
      }
      const result = await createSceneSubmission(ctx.repo, {
        identity,
        title: parsed.data.title,
        description: parsed.data.description ?? null,
        steps: parsed.data.steps,
        sceneId: parsed.data.sceneId ?? null,
      });
      reply.code(201);
      return { ok: true, ...result };
    },
  );

  /** 我的投稿与累计经验（同一身份口径；前端用来显示 +200 与总分） */
  app.get(
    "/api/scenes/submissions/mine",
    { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const identity = requestIdentityOf(req as never);
      if (!identity) {
        reply.code(400);
        return { error: "MISSING_IDENTITY", message: "先登录或在当前浏览器生成匿名身份" };
      }
      if (!identityTrusted(ctx, req as never)) {
        reply.code(401);
        return { error: "UNAUTHORIZED", message: "需要 Bearer token" };
      }
      const result = await listSceneSubmissions(ctx.repo, identity);
      return { ok: true, identity, ...result };
    },
  );
};
