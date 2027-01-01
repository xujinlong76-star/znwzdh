/**
 * 健康检查与能力探针（/api/health /ready /metrics）
 *
 * 由 server.ts 单体按域拆分而来（升级改造方案 P1-3，行为与原实现逐字节一致）。
 */
import type { FastifyPluginAsync } from "fastify";
import { renderMetrics } from "../metrics.ts";
import { snapshotCacheInfo } from "../storage.ts";
import { cachedSiteStats } from "../stats-cache.ts";

import type { AppContext } from "../context.ts";

/**
 * 构建标识（2026-12-14 部署断层拆雷）：部署时注入 NAVHUB_BUILD_SHA
 * （或 GIT_SHA / SOURCE_COMMIT）与 NAVHUB_VERSION，匿名可见——
 * 只回答「线上跑的是哪一版」。SHA 严格校验为 7–40 位十六进制，
 * 注入杂值时如实给 null，不回传原文。与 web 层 /api/health 同口径。
 */
function buildInfo(): { sha: string | null; version: string | null } {
  const rawSha = (process.env.NAVHUB_BUILD_SHA ?? process.env.GIT_SHA ?? process.env.SOURCE_COMMIT ?? "").trim();
  const sha = /^[0-9a-f]{7,40}$/i.test(rawSha) ? rawSha.toLowerCase() : null;
  const rawVersion = (process.env.NAVHUB_VERSION ?? "").trim();
  const version = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/.test(rawVersion) ? rawVersion : null;
  return { sha, version };
}

/**
 * /api/health 两处 DB 探测的单项时限。
 *
 * 旧实现对 cachedSiteStats 与 navVersionProbe 无界 await：DB 连接池耗尽或
 * 查询挂死时，探针本身无限挂住——web 层探针（3s 上限）只能报 degraded，
 * 且分不清「中枢进程挂死」与「中枢只是慢」，存活探针在唯一的用途上失效。
 * 同文件 /api/ready 早已有 2s race、stats-cache 的 metrics 面有 250ms race，
 * 这里补齐同口径：两项串行最坏 2s，仍在 web 层 3s 探针预算内留出余量。
 * 超时不改存活语义：ok 恒 true，超时如实进 db.ok=false / warnings /
 * navSnapshot 缺失，绝不用旧值冒充实时值。
 */
export const HEALTH_STATS_TIMEOUT_MS = 1_000;
export const HEALTH_PROBE_TIMEOUT_MS = 1_000;

/** 给一个探测 Promise 加有界时限；超时以带「超时」字样的错误拒绝，调用方按失败如实上报 */
async function boundedProbe<T>(probe: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      probe,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}探测超时（${timeoutMs}ms）`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// 注册健康路由：/api/health、/api/ready 与 /api/metrics（存活探针不依赖数据库）
export const healthRoutes: FastifyPluginAsync<{ ctx: AppContext }> = async (app, opts) => {
  const ctx = opts.ctx;

  /* ---------------------------- 健康与能力 ---------------------------- */

  app.get("/api/health", { config: { cache: { maxAge: 15 } } }, async () => {
    // 存活探针不依赖数据库：DB 故障时这里返回 500 会让容器被反复重启，
    // 而重启解决不了数据库问题，只会放大抖动。DB 状态交给 /ready 与 db 字段。
    let dbOk = true;
    let stats: Awaited<ReturnType<typeof ctx.repo.stats>> | null = null;
    let statsTimedOut = false;
    try {
      // 走缓存（P1-5）：探针可能被 5s 一次地轮询，COUNT 不能跟着探针走
      stats = await boundedProbe(cachedSiteStats(ctx), HEALTH_STATS_TIMEOUT_MS, "stats");
    } catch (err) {
      dbOk = false;
      statsTimedOut = err instanceof Error && err.message.includes("超时");
    }
    // 空库必须在探针里可见：ok 保持 true（存活语义不动），但 warnings 要说实话——
    // 否则 sites=0 的站会在监控里看起来完全健康（2026-11-22 :8787 空库 4 天无告警）。
    const warnings: string[] = [];
    if (statsTimedOut) {
      warnings.push(`stats 探测超时（${HEALTH_STATS_TIMEOUT_MS}ms）：DB 可能挂死或连接池耗尽，stats 如实给 null`);
    }
    if (stats?.sites === 0) {
      warnings.push("sites=0：库为空，/hot 与搜索将无结果（需跑种子）");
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
      const probe = await boundedProbe(ctx.repo.navVersionProbe(), HEALTH_PROBE_TIMEOUT_MS, "navSnapshot");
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
    const semanticReady = Boolean(ctx.embedding && ctx.vectors && ctx.embedding.ready());
    const circuit = ctx.search.getSemanticCircuitState();
    return {
      ok: true,
      build: buildInfo(),
      mode: ctx.config.mode,
      capabilities: { ...ctx.capabilities, semantic: semanticReady },
      // 熔断打开期报 degraded（语义暂不可用但已配置），不与「未配置」
      // 的 unavailable 混同（线64 缺口一可观测面）。
      semanticState: !semanticReady ? "unavailable" : circuit.state === "closed" ? "ready" : "degraded",
      semanticCircuit: circuit,
      db: { ok: dbOk },
      stats,
      warnings,
      navSnapshot,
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
    const circuit = ctx.search.getSemanticCircuitState();
    if (!dbOk) reply.code(503);
    return {
      ok: dbOk,
      mode: ctx.config.mode,
      db: { ok: dbOk, latencyMs: Date.now() - started, ...(safeDbError ? { error: safeDbError } : {}) },
      semantic,
      semanticState: !semantic ? "unavailable" : circuit.state === "closed" ? "ready" : "degraded",
      semanticCircuit: circuit,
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
};
