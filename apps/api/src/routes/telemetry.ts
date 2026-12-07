/**
 * 统计与事件上报（画像/LinUCB 闭环）
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import type { RetrievalChannel } from "@navhub/core";
import { refreshUserProfile } from "../profile-service.ts";
import { identityTrusted, requestIdentityOf, resolveCanonicalIdentity } from "./shared.ts";

import { z } from "zod";
import type { AppContext } from "../context.ts";
import { cachedSiteStats } from "../stats-cache.ts";
import { sendError } from "../error-envelope.ts";

// 注册遥测路由：统计、事件与 Web Vitals 上报（公开）
export const telemetryRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* ------------------------------ 统计 ------------------------------ */

  // 计数走进程内缓存（P1-5）：SSE 心跳、health 探针与这里共用同一次刷新
  app.get("/api/stats", { config: { scope: "read" } }, async () => cachedSiteStats(ctx));

  /**
   * 事件上报（前端点击/收藏等行为）。
   * kind 白名单：防止脏 kind 污染画像聚合与统计 —— 这里就是事件字典的唯一真相源，
   * 客户端的联合类型必须与之逐字一致（守卫测试两侧同断言）。
   * click 事件联动 visit_count（热度排序的原始信号）。
   *
   * vault_*（首页 DIY 云端金库面）：此前这条链路零埋点 —— 实测 events 791 行里
   * kind LIKE '%vault%'|'%diy%'|'%backup%'|'%conflict%'|'%p2p%' 命中 0 行、
   * user_vault_sync 0 行，所以「有没有人真的在用云端金库」「有多少人撞到 VAULT_CLEARED」
   * 都无从回答。分支不拆成多个 kind（同一行为在不同版本叫法不一致会让漏斗对不齐），
   * 而是 kind + outcome + code 三段：outcome 是有界枚举（成败本身），
   * code 是原因码（长度受限，禁止塞内容/密码/条数）。
   */
  const EVENT_KINDS = [
    "click", "favorite", "unfavorite", "impression", "dismiss",
    // 插件市场漏斗（浏览 → 安装点击 → 安装成功/卸载在服务端路由补记）
    "plugin_view", "plugin_install_click", "plugin_uninstall_click", "plugin_rollback_click", "plugin_share",
    // 云端金库漏斗：对表（分母）/ 推送 / 拉取解密 / 永久删除
    "vault_status", "vault_sync", "vault_pull", "vault_delete",
    // DIY 入口漏斗（U-155）：外观点击=分母、开启=分子、Ctrl+E=快捷键使用占比
    "diy_appearance_click", "diy_open_click", "diy_shortcut_e",
    // 登录后「本机偏好 → 云端」交接：只在交接被尝试时上报，
    // 云端已有行的正常运行不发消息（否则分母会被每次页面加载灌满）。
    "settings_handoff",
    /**
     * 点击投递的失败/修复面（低基数、只在「差点丢了」时发）：
     * click 成功送达本身就是事件，不需要再报一次；这个 kind 只记
     * 入队（failed/enqueued）、补送成功（success/drained）、按同意删除（deleted/consent_off）。
     * 有了它，「点击 → 落库」的分母才不再只能靠 visit_count 为 0 反推。
     */
    "click_delivery",
    /**
     * 首访成功导航率（北极星，PRD:14 / SPEC:19）：一个会话一条基线 + 成功后一条，
     * 用既有 outcome 的 'empty'（基线）/ 'success'（成功导航）区分；不新增布尔字段。
     */
    "first_visit_navigation",
  ] as const;

  /** outcome 词表（有界）：每条分支的成败，与各 kind 组合后仍能一笔画出漏斗 */
  const EVENT_OUTCOMES = [
    "success", "failed", "conflict", "empty", "deleted", "absent", "no_identity",
  ] as const;

  /**
   * 公开写端点：字段一律有界。
   *
   * 此前 siteId/query/categoryId 没有长度上限——匿名调用方可以用 4MB 的 query 把
   * events 表与画像聚合撑爆（全局 bodyLimit 只拦字节，不拦「一条事件写多长」）。
   * 限流 120 次/分钟：正常前端一次交互最多几条事件，批量埋点走的是离线出箱而不是这里。
   */
  app.post("/api/events", {
    // 测试进程放宽，避免套件内多次上报被限流互相拖累（与 archive 等路由同口径）
    config: { scope: "public", rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 120, timeWindow: "1 minute" } },
    bodyLimit: 16 * 1024,
  }, async (req, reply) => {
    const body = z.object({
      kind: z.enum(EVENT_KINDS),
      siteId: z.string().max(128).optional(),
      query: z.string().max(512).optional(),
      categoryId: z.string().max(128).optional(),
      /** 插件事件归属（plugin_view / plugin_install_click / plugin_uninstall_click / plugin_share） */
      pluginSlug: z.string().max(80).optional(),
      channel: z.enum(["exact", "fts", "pinyin", "semantic", "personal"]).optional(),
      /** 结果名次（1 起）：点击归因需要位置，才能区分「第一命中」与「翻到第五个才点」 */
      position: z.number().int().min(1).max(200).optional(),
      dwellSeconds: z.number().min(0).max(3600).optional(),
      interactionType: z.enum(["click", "copy", "bounce"]).optional(),
      /**
       * 点击来源：搜索结果与 AI 回复里的引用是两种不同的行为。
       * 没有这个字段，「引用点击率」的分子与普通站点点击混在一起，永远算不出来。
       */
      source: z.enum(["search", "copilot_citation"]).optional(),
      /** 业务分支结果（vault_* 必带；其余 kind 可选） */
      outcome: z.enum(EVENT_OUTCOMES).optional(),
      /** 原因码：conflict 的成因、HTTP 状态、失败类别。长度受限，不是内容字段 */
      code: z.string().max(32).optional(),
      /** 身份标识（登录 userId 或匿名 anonId），用于归属画像聚合 */
      userId: z.string().max(64).optional(),
      anonId: z.string().max(64).optional(),
      /**
       * 客户端幂等键：端侧「点击出箱」会在回到线上后重放同一条证据，
       * 没有这个键，重放就会给 `visit_count` 多加 1（该列本机实测 99.8% 为 0，
       * 是排序的次键，重复计数会被小分母放大成错误排名）。
       * 字符集与长度必须受限：它会被拼进 `meta LIKE ?` 的匹配模式。
       */
      eventId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
      /** 首访会话级标识（sessionStorage，关标签即失效）；不能用设备级 anonId 代替 */
      sessionId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
      /** 客户端事件时刻（毫秒）：重放时保住真实点击时间，不被服务端 now() 抹平 */
      clientCreatedAt: z.number().int().positive().optional(),
    }).safeParse(req.body ?? {});
    if (!body.success) { return sendError(reply, 400, undefined, "参数无效", body.error.issues); }
    const rawIdentity = requestIdentityOf(req as never);
    if (rawIdentity && !identityTrusted(ctx, req as never)) {
      return sendError(reply, 401, undefined, "需要 Bearer token");
    }
    const identity = rawIdentity ? await resolveCanonicalIdentity(ctx, rawIdentity) : null;
    let telemetryEnabled = true;
    if (identity) {
      const settings = await ctx.repo.getUserSettings(identity).catch(() => {
        // 可选读取：读不到按缺省值处理，调用方已处理空值。
        return null;
      });
      if (settings && settings.telemetryEnabled === false) {
        telemetryEnabled = false;
      }
    }

    const recordedIdentity = telemetryEnabled ? identity : null;

    const meta =
      recordedIdentity || body.data.pluginSlug || body.data.outcome || body.data.code || body.data.position !== undefined || body.data.source || body.data.sessionId
        ? {
            ...(recordedIdentity ? { identity: recordedIdentity } : {}),
            ...(body.data.pluginSlug ? { slug: body.data.pluginSlug } : {}),
            ...(body.data.outcome ? { outcome: body.data.outcome } : {}),
            ...(body.data.code ? { code: body.data.code } : {}),
            ...(body.data.position !== undefined ? { position: body.data.position } : {}),
            ...(body.data.source ? { source: body.data.source } : {}),
            ...(body.data.sessionId ? { sessionId: body.data.sessionId } : {}),
          }
        : undefined;
    // 遥测事件不阻断主操作（与其余 recordEvent 调用点保持一致的容错语义）
    // `false` = 幂等键命中（端侧出箱重放）；此时后面的三个副作用一个都不能再走。
    // 读失败时 store 放行插入并返回 true，故 `.catch` 的 undefined 也按「已插入」处理。
    const inserted = await ctx.repo
      .recordEvent(body.data.kind, {
        siteId: body.data.siteId,
        query: body.data.query,
        categoryId: body.data.categoryId,
        meta,
        eventId: body.data.eventId,
        clientCreatedAt: body.data.clientCreatedAt,
      })
      .catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });
    const replayed = inserted === false;
    if (!replayed && body.data.kind === "click" && body.data.siteId) {
      await ctx.repo.bumpVisit(body.data.siteId).catch(() => {
        // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
      });
    }
    // 在线强化学习闭环：全局模型只接受真实令牌 owner 或域分离的 v3 登录签名。
    // 旧 v1/v2 签名不区分 user/anon，匿名签名可被改头迁移，因此不能给全局模型背书。
    const signature = req.identitySignature;
    const hasBackedUserIdentity = Boolean(
      req.auth.ownerIdentity || (signature?.mode === "v3" && signature.purpose === "user"),
    );
    if (
      !replayed && recordedIdentity && hasBackedUserIdentity && body.data.query && body.data.channel &&
      (body.data.kind === "click" || body.data.kind === "favorite" || body.data.kind === "dismiss")
    ) {
      const targetChannel: RetrievalChannel = body.data.channel;
      const explicitReward =
        body.data.kind === "favorite" ? 2.0 : body.data.kind === "dismiss" ? -0.5 : undefined;
      ctx.search.recordFeedback(targetChannel, body.data.query, {
        reward: explicitReward,
        dwellSeconds: body.data.dwellSeconds,
        interactionType: body.data.interactionType,
      });
    }
    // 行为变化 -> 刷新个性化画像（节流 60s，失败静默）；重放不再刷一次
    if (!replayed && recordedIdentity && (body.data.kind === "click" || body.data.kind === "favorite" || body.data.kind === "unfavorite")) {
      void refreshUserProfile(ctx, recordedIdentity);
    }
    return { ok: true };
  });

  /* ---------------------------- Web Vitals ---------------------------- */

  const VITAL_NAMES = ["LCP", "INP", "CLS", "TTFB", "FCP"] as const;

  // 同样是无鉴权公开写：限流 + 小体积上限，防止被当免费的 events 写入通道刷表
  app.post("/api/vitals", {
    config: {
      scope: "public",
      rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 120, timeWindow: "1 minute" },
    },
    bodyLimit: 8 * 1024,
  }, async (req, reply) => {
    const body = z.object({
      name: z.enum(VITAL_NAMES),
      value: z.number().finite().min(0).max(600_000),
      rating: z.enum(["good", "needs-improvement", "poor"]).optional(),
      path: z.string().max(200).optional(),
    }).safeParse(req.body ?? {});
    if (!body.success) {
      return sendError(reply, 400, undefined, "参数无效", body.error.issues);
    }
    await ctx.repo.recordEvent("vitals", { meta: body.data }).catch(() => {
      // 审计/遥测类写库是尽力而为：失败不阻断主操作，写失败即丢弃。
    });
    reply.code(204);
    return null;
  });
};
