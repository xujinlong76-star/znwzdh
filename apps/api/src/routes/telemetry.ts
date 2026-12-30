/**
 * 统计与事件上报（画像/LinUCB 闭环）
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import { TelemetryEventBody, TelemetryVitalsBody, type RetrievalChannel } from "@navhub/core";
import { refreshUserProfile } from "../profile-service.ts";
import { identityTrusted, parseTimeWindow, requestIdentityOf, resolveCanonicalIdentity } from "./shared.ts";
import {
  aggregateSearchTelemetry,
  MAX_SEARCH_TELEMETRY_ROWS,
  type SearchTelemetryRow,
} from "../search-telemetry.ts";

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
   * 轻量搜索量测聚合端点（只读，运维/管理 read 域）：
   * 返回聚合搜索量、零结果率、日盐 HMAC-SHA256 UV（daily-sum）、分日曲线与 Top 零结果词；
   * 绝不返回 IP、identity 或 uvHash 原值。
   */
  app.get(
    "/api/telemetry/search/summary",
    {
      config: {
        scope: "read",
        cache: { maxAge: 15 },
        rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 60, timeWindow: "1 minute" },
      },
    },
    async (req) => {
      const q = (req.query ?? {}) as Record<string, unknown>;
      const days = parseTimeWindow(q, "days", 7, 1, 90);
      const limit = parseTimeWindow(q, "limit", 20, 1, 50);
      const nowMs = Date.now();
      const since = nowMs - days * 86_400_000;
      const rawRows = await ctx.repo.raw(
        "SELECT kind, query, meta, created_at FROM events " +
          "WHERE kind IN ('search', 'zero_result') AND created_at >= ? " +
          "ORDER BY created_at DESC LIMIT ?",
        [since, MAX_SEARCH_TELEMETRY_ROWS],
      );
      const rows: SearchTelemetryRow[] = rawRows.map((r) => ({
        kind: String(r.kind ?? ""),
        query: r.query == null ? null : String(r.query),
        meta:
          typeof r.meta === "string" || (r.meta && typeof r.meta === "object")
            ? (r.meta as string | Record<string, unknown>)
            : null,
        created_at: Number(r.created_at ?? 0),
      }));
      return aggregateSearchTelemetry(rows, {
        days,
        limit,
        nowMs,
        truncated: rawRows.length >= MAX_SEARCH_TELEMETRY_ROWS,
      });
    },
  );

  /**
   * 事件上报（前端点击/收藏等行为）。
   * kind 白名单与请求体 schema 单源在 core 契约（contracts/telemetry.ts，
   * ADR-0010 阶段 A）：这里只消费 TelemetryEventBody，不再就地定义字典——
   * 客户端联合类型从同一份契约派生，两侧逐字一致由类型系统保证。
   * click 事件联动 visit_count（热度排序的原始信号）。
   * 限流 120 次/分钟：正常前端一次交互最多几条事件，批量埋点走的是离线出箱而不是这里。
   */
  app.post("/api/events", {
    // 测试进程放宽，避免套件内多次上报被限流互相拖累（与 archive 等路由同口径）
    config: { rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 120, timeWindow: "1 minute" } },
    bodyLimit: 16 * 1024,
  }, async (req, reply) => {
    const body = TelemetryEventBody.safeParse(req.body ?? {});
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
      recordedIdentity || body.data.pluginSlug || body.data.outcome || body.data.code || body.data.position !== undefined || body.data.source || body.data.sessionId || body.data.sceneId || body.data.stepIndex !== undefined
        ? {
            ...(recordedIdentity ? { identity: recordedIdentity } : {}),
            ...(body.data.pluginSlug ? { slug: body.data.pluginSlug } : {}),
            ...(body.data.outcome ? { outcome: body.data.outcome } : {}),
            ...(body.data.code ? { code: body.data.code } : {}),
            ...(body.data.position !== undefined ? { position: body.data.position } : {}),
            ...(body.data.source ? { source: body.data.source } : {}),
            ...(body.data.sessionId ? { sessionId: body.data.sessionId } : {}),
            ...(body.data.sceneId ? { sceneId: body.data.sceneId } : {}),
            ...(body.data.stepIndex !== undefined ? { stepIndex: body.data.stepIndex } : {}),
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

  // 同样是无鉴权公开写：限流 + 小体积上限，防止被当免费的 events 写入通道刷表；
  // 请求体 schema 同源在 core 契约 TelemetryVitalsBody
  app.post("/api/vitals", {
    config: {
      scope: "public",
      rateLimit: { max: process.env.NODE_ENV === "test" ? 10_000 : 120, timeWindow: "1 minute" },
    },
    bodyLimit: 8 * 1024,
  }, async (req, reply) => {
    const body = TelemetryVitalsBody.safeParse(req.body ?? {});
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
