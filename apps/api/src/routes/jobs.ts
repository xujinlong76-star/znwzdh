/**
 * 任务队列管理路由 (Task Queue Management Routes)
 *
 * 负责后台任务的入队、明细查询、状态取消、重试、历史修剪以及 SSE 实时事件推流。
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { JobPayloadSchemas, JobPruneInput, RunJobInput, validateJobPayload } from "@navhub/core";
import { encodeKeysetCursor, InvalidKeysetCursorError, jobKeysetValues } from "@navhub/store";

import type { AppContext } from "../context.ts";
import { scopeSatisfies } from "../auth.ts";
import { ADMIN_NOTIFICATION_IDENTITY } from "../notifications.ts";
import {
  jobEnqueueScope,
  jobEventBus,
  previewDataRetention,
  requestJobAbort,
  type DataRetentionPayload,
  type JobEventPayload,
  type JobKind,
} from "../jobs.ts";
import {
  badRequest,
  created,
  forbidden,
  markCursorPaginationDeprecated,
  notFound,
  parsePagination,
  setupSseStream,
} from "./shared.ts";
import { sendError } from "../error-envelope.ts";
import { PLUGIN_AUDIT_KIND } from "../audit-queue-service.ts";
import { isPluginVisibleToCaller } from "./plugin-presentation.ts";

/**
 * plugin_audit 任务的逐包可见性（第 34 轮 F5 通用面补门）：
 * 通用任务面（列表/详情/取消/重试/事件流）此前对 plugin_audit 任务
 * 毫无门禁，绕过了 url-health 专用面的逐包可见性。口径与专用面
 * 一致：所属包缺失或对调用方不可见 → 按「任务不存在」处理。
 */
/**
 * jobs 列表游标不透明化（第 36 轮 F-N2-1）：通用 keyset 游标是
 * base64url(JSON [created_at, id]) 明文，而本列表按原始行编码游标——
 * 页尾是不可见 plugin_audit 任务时，陌生人解码游标即可拿到其 id
 * （存在性泄漏）。本路由改发 AES-256-GCM 加密游标（j1. 前缀），
 * 入站只认加密形态，明文旧游标一律 INVALID_CURSOR。密钥取服务端
 * 已有密钥材料；全缺时用进程随机密钥（重启后旧游标失效、客户端
 * 从第一页重翻，与无效游标同口径，不泄漏任何 id）。
 */
const JOBS_CURSOR_PREFIX = "j1.";
const jobsCursorFallbackKey = randomBytes(32);

function jobsCursorKey(ctx: AppContext): Buffer {
  const material =
    ctx.config.identitySecret || ctx.config.bootstrapToken || ctx.config.adminToken || "";
  return material ? createHash("sha256").update(`navhub:jobs-cursor:v1:${material}`).digest() : jobsCursorFallbackKey;
}

function encodeJobsCursor(ctx: AppContext, values: ReadonlyArray<string | number | null>): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", jobsCursorKey(ctx), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(values), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JOBS_CURSOR_PREFIX + Buffer.concat([iv, tag, body]).toString("base64url");
}

/** 入站游标 → 通用 keyset 游标；非加密形态或解密失败抛 InvalidKeysetCursorError（400）。 */
function decodeJobsCursor(ctx: AppContext, cursor: string): string {
  if (!cursor.startsWith(JOBS_CURSOR_PREFIX)) throw new InvalidKeysetCursorError();
  try {
    const raw = Buffer.from(cursor.slice(JOBS_CURSOR_PREFIX.length), "base64url");
    if (raw.length < 12 + 16 + 1) throw new Error("short");
    const decipher = createDecipheriv("aes-256-gcm", jobsCursorKey(ctx), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const plain = Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
    const values = JSON.parse(plain) as unknown;
    if (!Array.isArray(values) || values.some((v) => typeof v !== "string" && typeof v !== "number")) {
      throw new Error("shape");
    }
    return encodeKeysetCursor(values as Array<string | number>);
  } catch {
    throw new InvalidKeysetCursorError();
  }
}

function safeParseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function pluginAuditJobVisible(
  ctx: AppContext,
  req: Parameters<typeof isPluginVisibleToCaller>[1],
  job: { kind: string; payload?: unknown },
): Promise<boolean> {
  if (job.kind !== PLUGIN_AUDIT_KIND) return true;
  const payload =
    typeof job.payload === "string"
      ? (() => {
          try {
            return JSON.parse(job.payload) as unknown;
          } catch {
            return null;
          }
        })()
      : job.payload;
  const slug =
    payload && typeof payload === "object" && typeof (payload as { slug?: unknown }).slug === "string"
      ? (payload as { slug: string }).slug
      : "";
  if (!slug) return false;
  const plugin = await ctx.repo.getPluginBySlug(slug);
  return Boolean(plugin && isPluginVisibleToCaller(ctx, req, plugin));
}

// 注册任务路由：任务 CRUD / 取消 / 重试 / 剪枝、通知投递与 SSE 事件流
export const jobRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  app.get("/api/admin/notifications/deliveries", { config: { scope: "admin" } }, async (req, reply) => {
    const parsed = z.object({
      status: z.enum(["pending", "delivered", "deferred", "failed"]).optional(),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      offset: z.coerce.number().int().min(0).max(100_000).default(0),
      // Keyset 游标（M12）：传了就走 WHERE (created_at,id) 谓词，不再 OFFSET；
      // nextCursor 随页返回，无下一页时为 null。
      // @deprecated 游标分页已废弃（仍可用）：请用 limit/offset 翻页。
      cursor: z.string().max(4096).optional(),
    }).safeParse(req.query ?? {});
    if (!parsed.success) return badRequest(reply, "投递状态筛选无效", parsed.error.issues);
    if (parsed.data.cursor) markCursorPaginationDeprecated(reply);
    reply.header("cache-control", "private, no-store");
    const result = await ctx.repo.listNotificationDeliveries(parsed.data);
    return { ...result, nextOffset: parsed.data.offset + result.items.length };
  });

  app.get("/api/admin/notifications", { config: { scope: "admin" } }, async (req, reply) => {
    const { limit, offset } = parsePagination(req.query, { defaultLimit: 20, maxLimit: 50 });
    const q = (req.query ?? {}) as Record<string, unknown>;
    // Keyset 游标（M12）：传了就走 WHERE (created_at,id) 谓词，不再 OFFSET。
    // @deprecated 游标分页已废弃（仍可用）：请用 limit/offset 翻页。
    const cursor = typeof q.cursor === "string" && q.cursor ? q.cursor : undefined;
    if (cursor) markCursorPaginationDeprecated(reply);
    const [page, unread] = await Promise.all([
      ctx.repo.listNotificationsPage(ADMIN_NOTIFICATION_IDENTITY, limit, offset, false, cursor),
      ctx.repo.countUnreadNotifications(ADMIN_NOTIFICATION_IDENTITY),
    ]);
    reply.header("cache-control", "private, no-store");
    return { ...page, unread, nextOffset: offset + page.items.length };
  });

  app.post("/api/admin/notifications/read-all", { config: { scope: "admin" } }, async () => ({
    ok: true,
    marked: await ctx.repo.markAllNotificationsRead(ADMIN_NOTIFICATION_IDENTITY),
  }));

  /* ------------------------------------------------------------------ *
   * 任务队列查询与入队
   * ------------------------------------------------------------------ */

  /**
   * 手动派发任务入队（管理端 / 运维脚本使用）。后台 Runner 轮询消费。
   */
  app.post(
    "/api/jobs",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" }, scope: "write" } },
    async (req, reply) => {
      const parsed = RunJobInput.safeParse(req.body ?? {});
      if (!parsed.success) {
        return badRequest(reply, "参数无效", parsed.error.issues);
      }
      const payload = validateJobPayload(parsed.data.kind, parsed.data.payload);
      if (!payload.ok) {
        return badRequest(reply, "任务参数无效", payload.issues);
      }
      // plugin_audit 只有一个合法入队口（第 34 轮 F5）：通用面接受任意
      // payload（含 results/progress 伪造面）且无逐包可见性门禁与去重，
      // 拒绝并指路专用面（服务端组装 payload + 可见性门禁 + 幂等去重）。
      if (parsed.data.kind === PLUGIN_AUDIT_KIND) {
        return badRequest(
          reply,
          "插件体检任务请走 POST /api/plugins/url-health/jobs（带逐包可见性门禁与去重）",
        );
      }

      /**
       * 路由级别只能标一个 scope，而这条路由下既有常规巡检也有不可逆操作。
       * 破坏性 kind 在这里二次判权：write 令牌入队恢复/清空/真删 → 403。
       *
       * 权限来源（勿再写「开放模式匿名等同管理员」）：本处只读 `req.auth.scopes`。
       * 开放模式下这份 scope 由 server.ts 的 onRequest 在 `!authRequired` 时
       * 显式授予 `OPEN_MODE_SCOPES`（auth.ts:144）；`ANONYMOUS_IDENTITY` 本身
       * 保持 `scopes: []`（R04 默认安全不回退）——匿名不是天生有权限，
       * 是部署选择在 hook 里一次性装配。
       */
      const requiredScope = jobEnqueueScope(parsed.data.kind, payload.payload);
      if (!scopeSatisfies(req.auth.scopes, requiredScope)) {
        return forbidden(reply, `任务 ${parsed.data.kind} 需要 ${requiredScope} 权限（当前令牌不足）`);
      }
      if (requiredScope === "admin" && parsed.data.confirm !== true) {
        return badRequest(reply, "破坏性任务需要在请求体里显式 confirm: true");
      }

      const id = await ctx.repo.withTransaction(async () => {
        const createdId = await ctx.repo.enqueueJob(parsed.data.kind, payload.payload);
        await ctx.repo.auditStrict({
          ip: req.ip,
          actor: req.auth.actor,
          actorKind: req.auth.kind,
          action: requiredScope === "admin" ? "job.enqueue_destructive" : "job.enqueue",
          target: createdId,
          diff: { kind: parsed.data.kind, requiredScope },
        });
        return createdId;
      });

      return created(reply, { id, kind: parsed.data.kind });
    }
  );

  app.post(
    "/api/jobs/retention/preview",
    { config: { rateLimit: { max: 10, timeWindow: "1 minute" }, scope: "admin" } },
    async (req, reply) => {
      const parsed = JobPayloadSchemas.data_retention.safeParse(req.body ?? {});
      if (!parsed.success) return badRequest(reply, "保留策略参数无效", parsed.error.issues);
      const payload: DataRetentionPayload = { ...parsed.data, apply: false };
      const summary = await previewDataRetention(ctx, payload);
      await ctx.repo.audit({
        ip: req.ip,
        actor: req.auth.actor,
        actorKind: req.auth.kind,
        action: "job.retention_preview",
        target: "data_retention",
        diff: { mode: payload.mode ?? "rollup", apply: false },
      });
      return summary;
    },
  );

  /**
   * 分页筛选获取任务列表。
   *
   * 返回 `{ items, nextOffset, hasMore }` 而不是裸数组（P1-7）：任务历史是排查
   * 事故的主要入口，此前只有 limit、没有 offset —— 第 201 条以后的任务在 HTTP
   * 层完全不可达，只能直连数据库。多取一行来判定 hasMore，避免「最后一页恰好
   * 满页」时客户端还要再请求一次空页。排序带 id 第二键，保证同毫秒批量入队时
   * 翻页无重复、无遗漏。
   */
  app.get("/api/jobs", { config: { scope: "read" } }, async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, string>;
    const { limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
    // Keyset 游标（M12）：`?cursor=` 走 WHERE (created_at,id) 谓词，不再 OFFSET；
    // nextCursor 随页返回，无下一页时为 null。无效游标由全局错误处理器映射成
    // 400 INVALID_CURSOR。
    // @deprecated 游标分页已废弃（仍可用）：请用 limit/offset 翻页。
    const cursor = typeof q.cursor === "string" && q.cursor ? q.cursor : undefined;
    if (cursor) markCursorPaginationDeprecated(reply);
    // 入站游标先过不透明化解密（F-N2-1）：明文游标在此被拒，不进仓储层。
    const keysetCursor = cursor ? decodeJobsCursor(ctx, cursor) : undefined;
    const rows = await ctx.repo.listJobs(q.status, limit + 1, offset, { cursor: keysetCursor });
    // 先按原始行截断到 limit 再做可见性过滤（第 35 轮 N2）：探行
    // （第 limit+1 行）只判 hasMore，绝不进本页——旧写法把探行纳入
    // 过滤结果，首页有不可见行时探行会在本页与下一页重复出现。
    const pageRows = rows.slice(0, limit);
    // plugin_audit 任务按逐包可见性过滤（第 34 轮 F5）：不可见包的体检
    // 任务（含完整 URL 清单）不进通用列表。批量取插件建 Map 避免 N+1；
    // 分页游标仍按原始行推进，过滤只影响本页可见行数（可少于 limit），
    // 不改变翻页终止条件。
    const auditSlugs = [
      ...new Set(
        pageRows
          .filter((j) => j.kind === PLUGIN_AUDIT_KIND)
          .map((j) => {
            const p = typeof j.payload === "string" ? safeParseJson(j.payload) : j.payload;
            return p && typeof p === "object" && typeof (p as { slug?: unknown }).slug === "string"
              ? (p as { slug: string }).slug
              : "";
          })
          .filter(Boolean),
      ),
    ];
    const auditPlugins =
      auditSlugs.length > 0
        ? new Map((await ctx.repo.getPluginsBySlugs(auditSlugs)).map((p) => [p.slug, p]))
        : new Map();
    const items = pageRows.filter((j) => {
      if (j.kind !== PLUGIN_AUDIT_KIND) return true;
      const p = typeof j.payload === "string" ? safeParseJson(j.payload) : j.payload;
      const slug =
        p && typeof p === "object" && typeof (p as { slug?: unknown }).slug === "string"
          ? (p as { slug: string }).slug
          : "";
      const plugin = slug ? auditPlugins.get(slug) : undefined;
      return Boolean(plugin && isPluginVisibleToCaller(ctx, req, plugin));
    });
    const hasMore = rows.length > limit;
    // 有余行就给 nextCursor（offset 页也给，客户端可以从第 1 页直接切到游标翻页）。
    const last = hasMore ? rows[limit - 1] : undefined;
    return {
      items,
      nextOffset: offset + Math.min(limit, rows.length),
      hasMore,
      nextCursor: last ? encodeJobsCursor(ctx, jobKeysetValues(last)) : null,
    };
  });

  /**
   * 获取单个任务详情
   */
  app.get("/api/jobs/:id", { config: { scope: "read" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const job = await ctx.repo.getJob(id);
    if (!job) {
      return notFound(reply, "任务不存在");
    }
    // plugin_audit 逐包可见性（第 34 轮 F5）：不可见按不存在，不泄漏 URL 清单
    if (!(await pluginAuditJobVisible(ctx, req, job))) {
      return notFound(reply, "任务不存在");
    }
    return job;
  });

  /* ------------------------------------------------------------------ *
   * 任务生命周期控制（取消 / 重试 / 清理）
   * ------------------------------------------------------------------ */

  /**
   * 取消任务（仅处于 pending 或 running 状态的任务可被取消）。
   *
   * 返回值是**真实结果**而不是一律 "cancelled"，三种情况语义不同：
   *   - "cancelled"  pending，没有执行体可等，已直接落终态；
   *   - "cancelling" running，执行体还在跑，此刻停在「已要求停手」；
   *   真正的 cancelled 由 Runner 在 handler 于分片边界确认停手后写入；
   *   - null         已是终态，两条 UPDATE 都不命中，什么事都没做。
   */
  app.post("/api/jobs/:id/cancel", { config: { scope: "write" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const job = await ctx.repo.getJob(id);
    if (!job) {
      return notFound(reply, "任务不存在");
    }
    // plugin_audit 逐包可见性先于 scope 提级（第 34 轮 F5）：不可见按
    // 不存在，避免 403/404 差异泄漏他人任务存在性。
    if (!(await pluginAuditJobVisible(ctx, req, job))) {
      return notFound(reply, "任务不存在");
    }
    // 路由静态 scope 只保证 write；破坏性任务必须按库里真实 kind/payload 再次提级，
    // 否则 write 令牌可绕过入队时的 admin 门槛，直接取消恢复/清空/真删任务。
    const requiredScope = jobEnqueueScope(job.kind as JobKind, job.payload);
    if (!scopeSatisfies(req.auth.scopes, requiredScope)) {
      return forbidden(reply, `任务 ${job.kind} 需要 ${requiredScope} 权限（当前令牌不足）`);
    }

    const result = await ctx.repo.withTransaction(async () => {
      const changed = await ctx.repo.cancelJob(id);
      if (changed) {
        await ctx.repo.auditStrict({
          ip: req.ip, actor: req.auth.actor, actorKind: req.auth.kind,
          action: "job.cancel", target: id,
          diff: { kind: job.kind, requiredScope, result: changed },
        });
      }
      return changed;
    });

    /**
     * 终态任务：如实回「没做任何事」，不要回 200 + 一个看起来成功的消息。
     * 旧实现无条件 emit status:"cancelled" 并返回 status:"cancelled"，于是管理端
     * 对一个已经 done 的任务也会显示「已取消」——这正是 P1-4 要治的假状态。
     */
    if (!result) {
      return {
        ...sendError(reply, 409, "JOB_NOT_CANCELLABLE", `任务状态为 ${job.status}，已处于终态，未做任何变更`),
        id,
        status: job.status,
      };
    }

    /**
     * 立刻中止本进程的执行体（如果有）。
     *
     * 为什么必须补这一句：库状态改成 cancelling 只是「登记了要求」，handler 自己
     * 并不会看库——它只在分片边界读 AbortSignal 与截止时间。少了这一句，同进程
     * 按取消后执行体要等下一次任务心跳（默认 60s）读到 cancelling 才停；对没有
     * 分片让出的 handler，那就是「界面说已取消、库里还在写」。
     *
     * 返回 false 表示本进程没有它的执行体（别的实例在跑），那种情况下只能靠对方
     * 的心跳发现——这是跨实例的固有时延，不是缺陷，但要如实区分开。
     */
    const abortedLocally = requestJobAbort(id, "cancelled");

    /**
     * emit 与响应都按真实状态走：running 的任务此刻是 cancelling，写 cancelled
     * 等于给前端一个还没发生的终态（管理端会立刻给出「重试」入口，而重试会和
     * 仍在跑的执行体并发写同一批数据）。
     */
    jobEventBus.emitJobUpdate({
      jobId: id,
      kind: job.kind,
      status: result,
      attempts: job.attempts,
      timestamp: Date.now(),
    });

    return { ok: true, id, status: result, abortedLocally };
  });

  /**
   * 重试任务（针对失败或已取消的任务，重置状态为 pending 并允许立即重新认领）
   */
  app.post("/api/jobs/:id/retry", { config: { scope: "write" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const job = await ctx.repo.getJob(id);
    if (!job) {
      return notFound(reply, "任务不存在");
    }
    // plugin_audit 逐包可见性先于 scope 提级（第 34 轮 F5，与取消同口径）
    if (!(await pluginAuditJobVisible(ctx, req, job))) {
      return notFound(reply, "任务不存在");
    }
    // 重试等于再次允许执行原 payload，不能复用入队时已通过的权限结论；
    // 必须按当前任务重新计算 scope，拦住 write 令牌重试破坏性任务。
    const requiredScope = jobEnqueueScope(job.kind as JobKind, job.payload);
    if (!scopeSatisfies(req.auth.scopes, requiredScope)) {
      return forbidden(reply, `任务 ${job.kind} 需要 ${requiredScope} 权限（当前令牌不足）`);
    }
    // 仓储层的 CAS 会兜住并发，但这里先给出明确原因：
    // pending/running 重试会清零 attempts 或造成双跑，done 重试会抹掉历史结果。
    if (job.status !== "failed" && job.status !== "cancelled") {
      return sendError(reply, 409, "JOB_NOT_RETRYABLE", `任务状态为 ${job.status}，仅失败或已取消的任务可重试`);
    }

    const outcome = await ctx.repo.withTransaction(async () => {
      const result = await ctx.repo.retryJobWithResult(id);
      if (result.retried) {
        await ctx.repo.auditStrict({
          ip: req.ip, actor: req.auth.actor, actorKind: req.auth.kind,
          action: "job.retry", target: id, diff: { kind: job.kind, requiredScope },
        });
      }
      return result;
    });
    if (!outcome.retried) {
      const status = outcome.job?.status ?? "missing";
      return sendError(reply, status === "missing" ? 404 : 409,
        status === "missing" ? "JOB_NOT_FOUND" : "JOB_NOT_RETRYABLE",
        status === "missing" ? "任务不存在" : `任务状态已变为 ${status}，本次重试未执行`);
    }
    jobEventBus.emitJobUpdate({ jobId: id, kind: job.kind, status: "pending", attempts: 0, timestamp: Date.now() });
    return { ok: true, job: outcome.job };
  });

  /**
   * 批量修剪历史终态任务（清除已完成、已失败或已取消的任务）
   */
  app.post("/api/jobs/prune", { config: { scope: "admin" } }, async (req, reply) => {
    const parsed = JobPruneInput.safeParse(req.body ?? {});

    if (!parsed.success) {
      return badRequest(reply, "参数无效", parsed.error.issues);
    }

    const { olderThanDays, statuses } = parsed.data;
    const result = await ctx.repo.withTransaction(async () => {
      const pruned = await ctx.repo.pruneJobs(olderThanDays, statuses);
      await ctx.repo.auditStrict({
        ip: req.ip, actor: req.auth.actor, actorKind: req.auth.kind,
        action: "job.prune", target: "jobs",
        diff: { olderThanDays, statuses, ...pruned },
      });
      return pruned;
    });

    return { ok: true, pruned: result.pruned, olderThanDays };
  });

  /* ------------------------------------------------------------------ *
   * SSE 实时事件推流通道
   * ------------------------------------------------------------------ */

  /**
   * 全量任务实时 SSE 事件流（控制台与运维仪表盘使用）
   */
  app.get("/api/jobs/stream", { config: { scope: "read" } }, async (req, reply) => {
    setupSseStream(reply);
    reply.raw.write(": connected\n\n");

    let cleaned = false;
    let heartbeat: NodeJS.Timeout | null = null;
    // 清理 SSE 流：清心跳、摘事件监听（幂等）
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      jobEventBus.off("job", onJob);
    };

    // plugin_audit 事件按逐包可见性过滤（第 35 轮 N4）：不可见包的
    // 体检任务存在与状态变化不下发给当前调用方，与详情面掩码同口径。
    // 可见性按 jobId 缓存避免逐事件查库，但带短 TTL（第 36 轮 F-N4-1）：
    // 包在流生命周期内下架后，永久缓存会让同一连接继续收到其事件
    // （存在性/状态泄漏）；45s 后重判，下架最多延迟一个 TTL 生效。
    const AUDIT_VISIBILITY_TTL_MS = 45_000;
    const AUDIT_VISIBILITY_CACHE_MAX = 512;
    const auditVisibility = new Map<string, { promise: Promise<boolean>; expiresAt: number }>();
    const auditEventVisible = (jobId: string): Promise<boolean> => {
      const now = Date.now();
      const cached = auditVisibility.get(jobId);
      if (cached && cached.expiresAt > now) return cached.promise;
      if (cached) auditVisibility.delete(jobId);
      // 淘汰过期项并给长连接缓存封顶，避免 jobId 无界累积
      for (const [key, entry] of auditVisibility) {
        if (entry.expiresAt <= now) auditVisibility.delete(key);
      }
      while (auditVisibility.size >= AUDIT_VISIBILITY_CACHE_MAX) {
        const oldest = auditVisibility.keys().next().value;
        if (oldest === undefined) break;
        auditVisibility.delete(oldest);
      }
      const promise = (async () => {
        const job = await ctx.repo.getJob(jobId);
        return job ? pluginAuditJobVisible(ctx, req, job) : false;
      })();
      auditVisibility.set(jobId, { promise, expiresAt: now + AUDIT_VISIBILITY_TTL_MS });
      // 拒绝不缓存：下个事件重试判定，也不留未处理拒绝
      promise.catch(() => {
        if (auditVisibility.get(jobId)?.promise === promise) auditVisibility.delete(jobId);
      });
      return promise;
    };

    // 任务事件下发：写 SSE 事件帧，写失败时清理流
    const onJob = (payload: JobEventPayload) => {
      const write = () => {
        try {
          reply.raw.write(`event: job\ndata: ${JSON.stringify(payload)}\n\n`);
        } catch {
          cleanup();
        }
      };
      if (payload.kind === PLUGIN_AUDIT_KIND) {
        void auditEventVisible(payload.jobId)
          .then((visible) => {
            if (visible && !cleaned) write();
          })
          .catch(() => {
            // 可见性判定失败按不可见处理，不下发、不让流崩掉
          });
        return;
      }
      write();
    };

    jobEventBus.on("job", onJob);

    heartbeat = setInterval(() => {
      try {
        reply.raw.write(": ping\n\n");
      } catch {
        cleanup();
      }
    }, 15_000);

    req.raw.on("close", cleanup);
  });

  /**
   * 单任务实时 SSE 事件流（用于客户端追踪特定任务的完成状态）
   */
  app.get("/api/jobs/:id/events", { config: { scope: "read" } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    // plugin_audit 逐包可见性（第 34 轮 F5）：不可见任务不开事件流，
    // 避免借流确认任务存在与状态变化。
    const job = await ctx.repo.getJob(id);
    // 不存在与不可见统一 404（第 35 轮 N4）：旧写法对不存在任务开流
    // 200，两者可区分，任务存在性可探。任务 id 由服务端生成并在入队
    // 回执返回，无「先订阅后建任务」的合法调用方。
    if (!job || !(await pluginAuditJobVisible(ctx, req, job))) {
      return notFound(reply, "任务不存在");
    }
    setupSseStream(reply);
    reply.raw.write(": connected\n\n");

    let cleaned = false;
    let heartbeat: NodeJS.Timeout | null = null;
    // 清理 SSE 流：清心跳、摘事件监听（幂等）
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (heartbeat) {
        clearInterval(heartbeat);
        heartbeat = null;
      }
      jobEventBus.off(`job:${id}`, onJobUpdate);
    };

    // 单任务事件下发：写 SSE 事件帧，终态时结束流
    const onJobUpdate = (payload: JobEventPayload) => {
      try {
        reply.raw.write(`event: update\ndata: ${JSON.stringify(payload)}\n\n`);
        // 终态全集：completed/failed/cancelled。旧实现漏 cancelled——任务被
        // 取消后流永不结束，客户端靠心跳续命直至自行断开。
        if (payload.status === "completed" || payload.status === "failed" || payload.status === "cancelled") {
          cleanup();
          reply.raw.end();
        }
      } catch {
        cleanup();
      }
    };

    jobEventBus.on(`job:${id}`, onJobUpdate);

    heartbeat = setInterval(() => {
      try {
        reply.raw.write(": ping\n\n");
      } catch {
        cleanup();
      }
    }, 15_000);

    req.raw.on("close", cleanup);
  });
};
