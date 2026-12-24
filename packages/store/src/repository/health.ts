import type { Repository } from "../repository.ts";
import { computeConsecutiveFailures, isBotBlockedHealthRecord } from "@navhub/core";

/** 写回一次巡检结果：更新站点健康字段与连续失败计数，并插 health_checks 行；三写同事务。失败时仅 markBroken===true 才标 broken（存活硬门槛：broken 只认死亡证据链连续 ≥2，单次超时/5xx/404 只记疑似、永不自动升格；未传=不标，升格必须由巡检显式决定）。 */
export async function updateSiteHealth(repo: Repository, siteId: string, health: {
    httpStatus: number | null
    ok: boolean
    latencyMs: number
    redirectTo: string | null
    error: string | null
    /** 失败时是否把 status 置为 broken；仅 true 标，未传/false 只记疑似不升格 */
    markBroken?: boolean | undefined
    currentStatus?: string
  }): Promise<void> {
  const now = Date.now();
  // 三条写必须同生同死：只写了 sites 而没写进 health_checks，
  // 连续失败判定（recentHealthChecks）就少算一次，站点会被误判或漏判为 broken；
  // consecutive_failures 与 health 写回 + lastCheckedAt 同一次写入、同一事务
  // 可见（03 §3.3，W1 §13 第 2 条 verdict ①），否则计数与 health 状态漂移。
  return repo.withTransaction(async () => {
  // 计数转移与 core 的 computeConsecutiveFailures 同一条规则（成功清零、
  // bot-blocked 打断链、失败 +1）；旧值读库内行（事实源），不读进程内登记。
  // bot-blocked 判定用 error 前缀（isBotBlockedHealthRecord），不用状态码猜：
  // “站点拒绝巡检抓取”是未测准、不是失败，ok === false 也必须清零，否则
  // 永久 WAF 站迟早被误标 broken（2026-10-18 事故）。
  const prevRows = await repo.raw(
    "SELECT consecutive_failures FROM sites WHERE id = ?",
    [siteId],
  );
  const previous = Number(prevRows[0]?.consecutive_failures ?? 0) || 0;
  const { consecutiveFailures } = computeConsecutiveFailures(previous, {
    ok: health.ok,
    httpStatus: health.httpStatus,
    checkedAt: now,
    botBlocked: isBotBlockedHealthRecord(health.error),
  });
  await repo.run(
    `UPDATE sites SET http_status = ?, health_ok = ?, latency_ms = ?, redirect_to = ?,
            health_error = ?, last_checked_at = ?, consecutive_failures = ?, status = ? WHERE id = ?`,
    [
      health.httpStatus, health.ok, health.latencyMs, health.redirectTo, health.error, now,
      consecutiveFailures,
      // 默认翻转（线79 F3）：旧默认「失败未传 markBroken→broken」使 MCP
      // 单次超时即标已失效，绕过阈值。现仅显式 markBroken===true 升格，
      // 其余失败保持 currentStatus、只累疑似计数。
      health.ok ? (health.currentStatus ?? "active") : (health.markBroken === true ? "broken" : (health.currentStatus ?? "active")),
      siteId,
    ],
  );
  await repo.run(
    "INSERT INTO health_checks (site_id, checked_at, ok, http_status, latency_ms, redirect_to, error) VALUES (?,?,?,?,?,?,?)",
    [siteId, now, health.ok, health.httpStatus, health.latencyMs, health.redirectTo, health.error],
  );
  });
}

/**
 * 读某站点的持久连续失败计数（sites.consecutive_failures，事实源）。
 *
 * 旧库缺列时抛 "no such column"：调用方（shouldBreak）按保守处理返回 false，
 * 不在这里吞错——缺列是迁移未跑的部署问题，读路径静默返回 0 会把“没迁移”
 * 伪装成“没失败过”。migrateColumns 在启动时补列，正常部署不会走到这里。
 */
export async function getSiteConsecutiveFailures(repo: Repository, siteId: string): Promise<number> {
  const rows = await repo.raw(
    "SELECT consecutive_failures FROM sites WHERE id = ?",
    [siteId],
  );
  const v = Number(rows[0]?.consecutive_failures ?? 0);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

// 某时段内的巡检序列（时间升序，上限 5000）
export async function healthCheckSeries(repo: Repository, since: number, limit = 5000): Promise<Array<{ siteId: string; checkedAt: number; ok: boolean; latencyMs: number | null }>> {
  const rows = await repo.raw(
    "SELECT site_id, checked_at, ok, latency_ms FROM health_checks WHERE checked_at >= ? ORDER BY checked_at ASC LIMIT ?",
    [since, limit],
  );
  return rows.map((r) => ({
    siteId: String(r.site_id),
    checkedAt: Number(r.checked_at ?? 0),
    ok: r.ok === null || r.ok === undefined ? false : Boolean(r.ok),
    latencyMs: r.latency_ms === null || r.latency_ms === undefined ? null : Number(r.latency_ms),
  }));
}

/**
 * 最近 N 次巡检结果（新→旧）。
 *
 * 用途：健康判定从「单次失败即 broken」改为「连续 N 次失败才 broken」。
 * 实测背景：50 个站点里 15 个被标 broken，其中 kubernetes.io / figma.com /
 * npmjs.com 全部可正常访问 —— 单次探测遇到 403/429/超时就会把健康站点打进
 * 冷宫，前台还可能显示「已失效」。连续失败阈值能过滤掉绝大多数抖动。
 *
 * 同时返回 error：shouldBreak 靠它识别 bot-blocked 行（见
 * health-check.task.ts 的 isBotBlockedHealthRecord）——“站点拒绝巡检抓取”
 * 是未测准、不是失败，不能算进连续失败，否则永久 WAF 站迟早被误标 broken。
 */
export async function recentHealthChecks(
  repo: Repository,
  siteId: string,
  limit = 5,
): Promise<Array<{ ok: boolean; checkedAt: number; error: string | null }>> {
  const rows = await repo.raw(
    "SELECT ok, checked_at, error FROM health_checks WHERE site_id = ? ORDER BY checked_at DESC LIMIT ?",
    [siteId, limit],
  );
  return rows.map((r) => ({
    ok: r.ok === null || r.ok === undefined ? false : Boolean(r.ok),
    checkedAt: Number(r.checked_at ?? 0),
    error: r.error === null || r.error === undefined ? null : String(r.error),
  }));
}

/** 不健康站点清单行（link-health 运营清单的取数形状）。 */
export interface UnhealthySiteRow {
  siteId: string;
  title: string;
  url: string;
  categoryId: string;
  status: string;
  enabled: boolean;
  consecutiveFailures: number;
  lastCheckedAt: number | null;
  httpStatus: number | null;
  error: string | null;
}

/**
 * 不健康站点的 WHERE（link-health 清单口径，P1-2 线C 去截断版）：
 * 已确认 broken，或最近一次巡检失败且连续失败计数 > 0（bot-blocked 行
 * 计数被清零、属「未测准」不入列，与旧逐站扫 streak 的口径一致）。
 * health_ok 的 false 字面量按方言分支（PG BOOLEAN / SQLite INTEGER），
 * 与 enabledLiteral 同一模式，不靠参数绑定布尔。
 */
function unhealthyWhere(repo: Repository): string {
  const healthFalse = repo.db.dialect === "pg" ? "s.health_ok = false" : "s.health_ok = 0";
  return (
    "s.deleted_at IS NULL AND s.status <> 'archived' AND s.status <> 'pending'" +
    ` AND (s.status = 'broken' OR (${healthFalse} AND s.last_checked_at IS NOT NULL AND s.consecutive_failures > 0))`
  );
}

/**
 * 不健康站点分页清单：broken 优先、连续失败降序、最近巡检降序。
 * 连续失败读持久列 consecutive_failures（事实源），不再逐站现扫
 * health_checks（旧实现 1000 站上限 + 每站一条 recentHealthChecks 查询）。
 * limit 钳在 1..5000；总数由 countUnhealthySites 单独给出，不静默截断。
 */
export async function listUnhealthySites(
  repo: Repository,
  filter: { limit?: number; offset?: number } = {},
): Promise<UnhealthySiteRow[]> {
  const limit = Math.min(Math.max(Math.floor(filter.limit ?? 500) || 500, 1), 5000);
  const offset = Math.max(0, Math.floor(filter.offset ?? 0) || 0);
  const rows = await repo.raw(
    "SELECT s.id, s.title, s.url, s.category_id, s.status, s.enabled, s.consecutive_failures," +
      " s.last_checked_at, s.http_status, s.health_error" +
      " FROM sites s WHERE " + unhealthyWhere(repo) +
      " ORDER BY CASE WHEN s.status = 'broken' THEN 0 ELSE 1 END ASC," +
      " s.consecutive_failures DESC, s.last_checked_at DESC, s.id ASC LIMIT ? OFFSET ?",
    [limit, offset],
  );
  return rows.map((r) => ({
    siteId: String(r.id),
    title: String(r.title ?? ""),
    url: String(r.url),
    categoryId: String(r.category_id),
    status: String(r.status),
    enabled: r.enabled === null || r.enabled === undefined ? true : Boolean(r.enabled),
    consecutiveFailures: Number(r.consecutive_failures ?? 0) || 0,
    lastCheckedAt: r.last_checked_at === null || r.last_checked_at === undefined ? null : Number(r.last_checked_at),
    httpStatus: r.http_status === null || r.http_status === undefined ? null : Number(r.http_status),
    error: r.health_error === null || r.health_error === undefined ? null : String(r.health_error),
  }));
}

/** 不健康站点总数（与 listUnhealthySites 同一 WHERE）。 */
export async function countUnhealthySites(repo: Repository): Promise<number> {
  const rows = await repo.raw(
    "SELECT COUNT(*) AS n FROM sites s WHERE " + unhealthyWhere(repo),
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * 健康总览基数（单条聚合）：存活站点总数（非 archived/pending）、
 * active/broken 计数、最近一次巡检时间。link-health 与 health-audit
 * 共用，替代旧实现「listSites 拉 500/1000 条在 JS 里数」的截断口径。
 */
export async function siteHealthTotals(repo: Repository): Promise<{
  totalLive: number;
  activeCount: number;
  brokenCount: number;
  lastPatrolAt: number | null;
}> {
  const rows = await repo.raw(
    "SELECT COUNT(*) AS total_live," +
      " SUM(CASE WHEN s.status = 'active' THEN 1 ELSE 0 END) AS active_count," +
      " SUM(CASE WHEN s.status = 'broken' THEN 1 ELSE 0 END) AS broken_count," +
      " MAX(s.last_checked_at) AS last_patrol_at" +
      " FROM sites s WHERE s.deleted_at IS NULL AND s.status <> 'archived' AND s.status <> 'pending'",
  );
  const row = rows[0] ?? {};
  return {
    totalLive: Number(row.total_live ?? 0),
    activeCount: Number(row.active_count ?? 0),
    brokenCount: Number(row.broken_count ?? 0),
    lastPatrolAt:
      row.last_patrol_at === null || row.last_patrol_at === undefined ? null : Number(row.last_patrol_at),
  };
}

/**
 * 批量最近巡检（卡片信号回填）：一条窗口查询取每站最近 limit 条
 * （新→旧），与 recentHealthChecks 同口径。窗口函数 SQLite/PG 通用。
 */
export async function recentHealthChecksBatch(
  repo: Repository,
  siteIds: string[],
  limit = 30,
): Promise<Map<string, Array<{ ok: boolean; checkedAt: number; error: string | null }>>> {
  const out = new Map<string, Array<{ ok: boolean; checkedAt: number; error: string | null }>>();
  const uniq = [...new Set(siteIds.filter(Boolean))];
  if (uniq.length === 0) return out;
  const pred = await repo.collectionIn("site_id", uniq);
  const rows = pred
    ? await repo.raw(
        "SELECT site_id, ok, checked_at, error FROM (" +
          "SELECT site_id, ok, checked_at, error, ROW_NUMBER() OVER (PARTITION BY site_id ORDER BY checked_at DESC) AS rn" +
          " FROM health_checks WHERE " +
          pred.sql +
          ") ranked WHERE rn <= ? ORDER BY site_id ASC, checked_at DESC",
        [...pred.params, limit],
      )
    : await repo.raw(
        "SELECT site_id, ok, checked_at, error FROM (" +
          "SELECT site_id, ok, checked_at, error, ROW_NUMBER() OVER (PARTITION BY site_id ORDER BY checked_at DESC) AS rn" +
          " FROM health_checks WHERE site_id IN (" +
          uniq.map(() => "?").join(", ") +
          ")) ranked WHERE rn <= ? ORDER BY site_id ASC, checked_at DESC",
        [...uniq, limit],
      );
  for (const r of rows as Array<{ site_id: unknown; ok: unknown; checked_at: unknown; error: unknown }>) {
    const id = String(r.site_id);
    const list = out.get(id) ?? [];
    list.push({
      ok: r.ok === null || r.ok === undefined ? false : Boolean(r.ok),
      checkedAt: Number(r.checked_at ?? 0),
      error: r.error === null || r.error === undefined ? null : String(r.error),
    });
    out.set(id, list);
  }
  return out;
}

/**
 * 删除 before 之前的巡检历史，返回删除条数。
 *
 * 这张表每个站点每天一行，长期只增不删；它不承载用户内容，
 * 与 llm_usage 同属"可以按 TTL 自动清理"的内部遥测。
 * 用 checked_at 而不是 created_at —— 该表没有 created_at 列。
 */
export async function pruneHealthChecks(repo: Repository, before: number): Promise<number> {
  return repo.runCount("DELETE FROM health_checks WHERE checked_at < ?", [before]);
}

// 点击计数 +1 并刷新最后访问时间。**不碰 updated_at**：计数不是内容变更，
// bump 会把 sitemap lastmod 慢性刷新成假新鲜，并短路 refetch 的新鲜度判定
// （与 setTrendScores 同纪律，守卫 site-updated-at-discipline.test.ts）。
export async function bumpVisit(repo: Repository, siteId: string): Promise<void> {
  const now = Date.now();
  await repo.run(
    "UPDATE sites SET visit_count = visit_count + 1, last_visited_at = ? WHERE id = ?",
    [now, siteId],
  );
}

/** 批量写回热度分：分批 CASE-WHEN 更新 trend_score 与 weight；不碰 updated_at。 */
export async function setTrendScores(repo: Repository, scores: Array<{ id: string; trendScore: number }>): Promise<void> {
  if (scores.length === 0) return;
  await repo.withTransaction(async () => {
    // 分批 CASE-WHEN 批量更新（P1-3）：此前逐行 UPDATE，5 万库 = 每小时 5 万条
    // 单行语句包在一个事务里。**不碰 updated_at**：trend 巡检每小时跑一次，
    // 此前顺手把 updated_at 一起刷新 → runRefetch 的「30 天没富化过」判定
    // 被慢性短路（refetch_metadata 永远认为站点是新的）；同时 sites 的 UPDATE
    // 会推进 nav_version，快照缓存与全站 ETag 每小时翻转重建。
    const BATCH = 500;
    for (let i = 0; i < scores.length; i += BATCH) {
      const chunk = scores.slice(i, i + BATCH);
      const cases = chunk.map(() => "WHEN id = ? THEN ?").join(" ");
      const scoreParams: unknown[] = [];
      for (const s of chunk) scoreParams.push(s.id, s.trendScore);
      const ids = chunk.map((s) => s.id);
      await repo.run(
        `UPDATE sites SET
            trend_score = CASE ${cases} ELSE trend_score END,
            weight = CASE ${cases} ELSE weight END
          WHERE id IN (${ids.map(() => "?").join(",")})`,
        [...scoreParams, ...scoreParams, ...ids],
      );
    }
  });
}
