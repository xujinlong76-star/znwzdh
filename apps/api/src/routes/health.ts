/**
 * 健康检查与能力探针（/api/health /ready /metrics /warmup）
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import { renderMetrics } from "../metrics.ts";
import { snapshotCacheInfo } from "../storage.ts";
import { cachedSiteStats } from "../stats-cache.ts";
import { evaluateMailReadiness } from "../mail-readiness.ts";

import type { AppContext } from "../context.ts";

export const healthRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* ---------------------------- 健康与能力 ---------------------------- */

  app.get("/api/health", { config: { cache: { maxAge: 15 } } }, async () => {
    // 存活探针不依赖数据库：DB 故障时这里返回 500 会让容器被反复重启，
    // 而重启解决不了数据库问题，只会放大抖动。DB 状态交给 /ready 与 db 字段。
    let dbOk = true;
    let stats: Awaited<ReturnType<typeof ctx.repo.stats>> | null = null;
    try {
      // 走缓存（P1-5）：探针可能被 5s 一次地轮询，COUNT 不能跟着探针走
      stats = await cachedSiteStats(ctx);
    } catch {
      dbOk = false;
    }
    // 空库必须在探针里可见：ok 保持 true（存活语义不动），但 warnings 要说实话——
    // 否则 sites=0 的站会在监控里看起来完全健康（2026-11-22 :8787 空库 4 天无告警）。
    const warnings: string[] = [];
    if (stats?.sites === 0) {
      warnings.push("sites=0：库为空，/hot 与搜索将无结果（需跑种子）");
    }
    // 邮件就绪（上线门槛③）：health 只上报不改 ok（存活语义），
    // 生产未就绪进 warnings 让监控可见；硬判定在 /api/ready。
    const mail = await evaluateMailReadiness(ctx.mail);
    if (!mail.ready) {
      warnings.push(`mail 未就绪：${mail.detail}`);
    }
    /**
     * 快照一致性判据（升级改造方案 P1-1）。
     *
     * 刻意不影响 `ok`：版本号读不到只是「缓存退回 TTL」，不是服务故障，
     * 但它必须在这里可见 —— 因为 bump 触发器没建起来时**没有任何请求会报错**，
     * 只有多实例一致性的上限悄悄从「立即」变回 30s。
     * 探针自身失败（权限受限的 PG 目录查询）按「全缺」上报，让不确定显示出来。
     */
    let navSnapshot: { version: number | null; triggersMissing: number; cached: boolean; ttlMs: number } | undefined;
    try {
      const probe = await ctx.repo.navVersionProbe();
      const cache = snapshotCacheInfo();
      navSnapshot = {
        version: probe.version,
        triggersMissing: probe.missing.length,
        cached: cache.cached,
        ttlMs: cache.ttlMs,
      };
    } catch {
      navSnapshot = undefined;
    }
    return {
      ok: true,
      mode: ctx.config.mode,
      capabilities: { ...ctx.capabilities, semantic: Boolean(ctx.embedding && ctx.vectors && ctx.embedding.ready()) },
      db: { ok: dbOk },
      stats,
      warnings,
      navSnapshot,
      mail: {
        configured: mail.configured,
        mode: mail.mode,
        ready: mail.ready,
        describe: ctx.mail.describe(),
        detail: mail.detail,
      },
      embedding: ctx.embedding?.stats ? { cache: ctx.embedding.stats() } : undefined,
    };
  });

  /**
   * 就绪探针：compose healthcheck / depends_on 应指 /ready。
   *
   * 旧实现恒返回 ok:true，只报告 embedding/fts 的装配状态——数据库文件被删、
   * PG 断连、连接池耗尽时容器仍显示 healthy，restart 策略永远不会触发。
   * 现在真实 ping 一次数据库；失败返回 503，让编排层把流量摘走并触发重启。
   * embedding 是可选能力（首次部署要下载模型），不参与就绪判定。
   */
  app.get("/api/ready", async (req, reply) => {
    const started = Date.now();
    let dbOk = false;
    let dbError: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        ctx.repo.raw("SELECT 1 AS ok"),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("数据库探测超时（2s）")), 2_000);
        }),
      ]);
      dbOk = true;
    } catch (err) {
      dbError = err instanceof Error ? err.message : String(err);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!dbOk && dbError) {
      req.log.error({ err: dbError }, "Database readiness probe failed");
    }
    const safeDbError = dbError ? (dbError.includes("超时") ? dbError : "数据库连接失败") : null;
    const embeddingReady = ctx.embedding ? ctx.embedding.ready() : false;
    const semantic = Boolean(ctx.embedding && ctx.vectors && embeddingReady);
    // 邮件就绪参与判定：生产 SMTP 不可达/未配置（且未 opt-in 日志投递）时
    // 判未就绪，让编排层摘流量并暴露问题，而不是等用户注册时才发现收不到信。
    // verify 结果在 transport 内缓存（成功 60s/失败 15s），探针轮询不打爆 SMTP。
    const mail = await evaluateMailReadiness(ctx.mail);
    const ready = dbOk && mail.ready;
    if (!ready) reply.code(503);
    return {
      ok: ready,
      mode: ctx.config.mode,
      db: { ok: dbOk, latencyMs: Date.now() - started, ...(safeDbError ? { error: safeDbError } : {}) },
      mail: {
        configured: mail.configured,
        mode: mail.mode,
        ready: mail.ready,
        describe: ctx.mail.describe(),
        detail: mail.detail,
      },
      semantic,
      embeddingReady,
      fts: Boolean(ctx.fts),
      // 内存兜底向量库到达容量上限后为 true（检索仍可用但召回不完整）——
      // 降级不该静默：调用方据此决定是否提示"重建向量库 / 启用 sqlite-vec"。
      vectorDegraded: Boolean(ctx.vectors?.degraded),
    };
  });

  /**
   * Prometheus 指标（文本格式）。
   * 权限位 read：开放模式（默认）与 /api/health 一样可匿名抓取；
   * 一旦开启 NAVHUB_AUTH_REQUIRED，抓取方需带 read 及以上 scope 的 Bearer token。
   * 刻意只暴露有界基数的维度与聚合计数，不含任何站点内容/身份信息。
   */
  app.get("/api/metrics", { config: { scope: "read" } }, async (_req, reply) => {
    reply.header("content-type", "text/plain; version=0.0.4; charset=utf-8");
    return renderMetrics(ctx);
  });

  /**
   * 显式预热 embedding 模型。
   * 默认惰性加载（不拖慢启动），需要时可主动调用（例如部署完成后预热）。
   */
  app.post("/api/warmup", { config: { scope: "write" } }, async () => {
    const t0 = Date.now();
    if (!ctx.embedding) return { ok: false, reason: "embedding 未启用" };
    const ok = await ctx.embedding.warmup();
    return { ok, tookMs: Date.now() - t0, model: ctx.config.embedding.model, dim: ctx.config.embedding.dim };
  });
};
