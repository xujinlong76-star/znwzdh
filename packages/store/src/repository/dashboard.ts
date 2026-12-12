import type { Repository } from "../repository.ts";
import type { DbRow } from "../driver.ts";
import { readWithDbGate } from "../db-access.ts";
import type {
  CategoryDistributionItem,
  DashboardOverview,
  SecurityOverview,
} from "./records.ts";

/** 管理端总览：站点 / 类目 / 标签 / 收藏计数 + 24h 指标（新增、健康、任务、事件、DIY 漏斗）+ 存储与用户域指标，并发一次取齐。 */
export async function dashboardOverview(repo: Repository): Promise<DashboardOverview> {
// 单值计数查询：取首行 c 列，缺失按 0 计
  const one = async (q: string, p: unknown[] = []) => Number((await repo.raw(q, p))[0]?.c ?? 0);
  const now = Date.now();
  const since24h = now - 86_400_000;

  // 2026-12-12 优化：原 27 条独立 COUNT 在 IO 争抢时逐条打盘（overview 23.7s）。
  // 合并为按状态/类型分组的单条聚合（配合覆盖索引），语义与原逐条计数一致。
  const siteStatusRows = await repo.raw(
    "SELECT status, COUNT(*) AS c FROM sites WHERE deleted_at IS NULL GROUP BY status",
    []
  );
  const byStatus = new Map(siteStatusRows.map((r) => [String(r.status), Number(r.c ?? 0)]));
  const activeEnabledRow = (
    await repo.raw(
      "SELECT COUNT(*) AS c FROM sites WHERE status = 'active' AND enabled = " + repo.enabledLiteral + " AND deleted_at IS NULL",
      []
    )
  )[0];

  const [
    categoriesCount, tagsCount, collectionsCount, favoritesCount,
    newSites24h, trashedSites,
    healthStats24h,
    jobsAgg,
    auditAgg,
    eventsAgg,
    storageMetrics,
  ] = await Promise.all([
    one("SELECT COUNT(*) AS c FROM categories"),
    one("SELECT COUNT(*) AS c FROM tags"),
    one("SELECT COUNT(*) AS c FROM collections"),
    one("SELECT COUNT(*) AS c FROM favorites WHERE deleted_at IS NULL"),
    one("SELECT COUNT(*) AS c FROM sites WHERE created_at >= ? AND deleted_at IS NULL", [since24h]),
    one("SELECT COUNT(*) AS c FROM sites WHERE deleted_at IS NOT NULL"),
    (async () => {
      const r = (
        await repo.raw(
          "SELECT COUNT(*) AS total, COALESCE(SUM(ok), 0) AS ok_count, AVG(latency_ms) AS avg_latency FROM health_checks WHERE checked_at >= ?",
          [since24h]
        )
      )[0];
      const total = Number(r?.total ?? 0);
      const okCount = Number(r?.ok_count ?? 0);
      const avg = r?.avg_latency === null || r?.avg_latency === undefined ? null : Number(r.avg_latency);
      const rate = total > 0 ? Math.round((okCount / total) * 1000) / 10 : null;
      const avgLatencyMs = avg === null ? null : Math.round(avg);
      return { total, failed: total - okCount, rate, avgLatencyMs };
    })(),
    // KV 存储借住 jobs 表（kind='kv', status='done'）：它不是任务，计入会虚高成功率
    (async () => {
      const r = (
        await repo.raw(
          "SELECT " +
            "SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS total24h, " +
            "SUM(CASE WHEN status = 'done' AND created_at >= ? THEN 1 ELSE 0 END) AS done24h, " +
            "SUM(CASE WHEN status = 'failed' AND created_at >= ? THEN 1 ELSE 0 END) AS failed24h, " +
            "SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending, " +
            "SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END) AS running " +
            "FROM jobs WHERE kind <> 'kv'",
          [since24h, since24h, since24h]
        )
      )[0];
      return {
        total24h: Number(r?.total24h ?? 0),
        done24h: Number(r?.done24h ?? 0),
        failed24h: Number(r?.failed24h ?? 0),
        pending: Number(r?.pending ?? 0),
        running: Number(r?.running ?? 0),
      };
    })(),
    (async () => {
      const r = (
        await repo.raw(
          "SELECT COUNT(*) AS total, SUM(CASE WHEN action LIKE 'auth.%' THEN 1 ELSE 0 END) AS auth_failures FROM audit_logs WHERE created_at >= ?",
          [since24h]
        )
      )[0];
      return { total: Number(r?.total ?? 0), authFailures: Number(r?.auth_failures ?? 0) };
    })(),
    (async () => {
      const rows = await repo.raw(
        "SELECT kind, COUNT(*) AS c FROM events WHERE created_at >= ? GROUP BY kind",
        [since24h]
      );
      const byKind = new Map(rows.map((r) => [String(r.kind), Number(r.c ?? 0)]));
      const total = [...byKind.values()].reduce((a, b) => a + b, 0);
      return { byKind, total };
    })(),
    repo.dbStorageMetrics(),
  ]);

  const totalSites = [...byStatus.values()].reduce((a, b) => a + b, 0);
  const activeSites = Number(activeEnabledRow?.c ?? 0);
  const brokenSites = byStatus.get("broken") ?? 0;
  const pendingSites = byStatus.get("pending") ?? 0;
  const archivedSites = byStatus.get("archived") ?? 0;
  const jobsTotal24h = jobsAgg.total24h;
  const jobsCompleted24h = jobsAgg.done24h;
  const jobsFailed24h = jobsAgg.failed24h;
  const jobsPending = jobsAgg.pending;
  const jobsRunning = jobsAgg.running;
  const auditLogs24h = auditAgg.total;
  const authFailures24h = auditAgg.authFailures;
  const eventsTotal24h = eventsAgg.total;
  const searches24h = eventsAgg.byKind.get("search") ?? 0;
  const clicks24h = eventsAgg.byKind.get("click") ?? 0;
  const zeroResults24h = eventsAgg.byKind.get("zero_result") ?? 0;
  // U-155：DIY 入口漏斗三数，与既有三 kind 计数同一查询模式、同一 Promise.all
  const diyAppearanceClicks24h = eventsAgg.byKind.get("diy_appearance_click") ?? 0;
  const diyOpenClicks24h = eventsAgg.byKind.get("diy_open_click") ?? 0;
  const diyShortcutE24h = eventsAgg.byKind.get("diy_shortcut_e") ?? 0;

  return {
    overview: {
      totalSites,
      activeSites,
      brokenSites,
      pendingSites,
      archivedSites,
      trashedSites,
      categories: categoriesCount,
      tags: tagsCount,
      collections: collectionsCount,
      favorites: favoritesCount,
    },
    metrics24h: {
      newSites: newSites24h,
      healthChecks: healthStats24h.total,
      healthFailed: healthStats24h.failed,
      healthRate: healthStats24h.rate,
      avgLatencyMs: healthStats24h.avgLatencyMs,
      jobsTotal: jobsTotal24h,
      jobsCompleted: jobsCompleted24h,
      jobsFailed: jobsFailed24h,
      jobsPending,
      jobsRunning,
      auditLogs: auditLogs24h,
      authFailures: authFailures24h,
      eventsTotal: eventsTotal24h,
      searches: searches24h,
      clicks: clicks24h,
      zeroResults: zeroResults24h,
      // U-155：DIY 入口漏斗三数（管理页 KPI 展示为可选后续，本轮只进返回体）
      diyAppearanceClicks: diyAppearanceClicks24h,
      diyOpenClicks: diyOpenClicks24h,
      diyShortcutE: diyShortcutE24h,
    },
    storage: storageMetrics,
    userCenter: await userCenterMetrics(repo),
  };
}

/**
 * 用户域运营指标（T19）：DAU / 7 日活跃 / 收藏分布。
 * events.identity 独立列让 DAU 是一条聚合 SQL；收藏分布按身份 GROUP 后在
 * 应用层算分位（SQLite 的 percentile 无内置函数，双方言下应用层分位最省事）。
 */
async function userCenterMetrics(repo: Repository) {
  const since24h = Date.now() - 86_400_000;
  const dauRow = (
    await repo.raw(
      "SELECT COUNT(DISTINCT identity) AS c FROM events WHERE identity IS NOT NULL AND created_at >= ?",
      [since24h],
    )
  )[0];

  // 7 日 DAU：按 UTC 天聚合（运营口径，切日以 UTC 为准并如实展示 day 字符串）
  const since7d = Date.now() - 7 * 86_400_000;
  const dauRows = await repo.raw(
    "SELECT CAST(created_at / 86400000 AS INTEGER) AS day_bucket, COUNT(DISTINCT identity) AS c " +
      "FROM events WHERE identity IS NOT NULL AND created_at >= ? GROUP BY day_bucket ORDER BY day_bucket ASC",
    [since7d],
  );
// UTC 天桶（自 epoch 起的天数）转 YYYY-MM-DD 日期串
  const dayStr = (bucket: number) => new Date(bucket * 86_400_000).toISOString().slice(0, 10);
  const dau7d = dauRows.map((r) => ({ day: dayStr(Number(r.day_bucket)), count: Number(r.c ?? 0) }));

  const favRows = await repo.raw(
    "SELECT user_id, COUNT(*) AS c FROM favorites WHERE deleted_at IS NULL GROUP BY user_id",
  );
  const counts = favRows.map((r) => Number(r.c ?? 0)).sort((a, b) => a - b);
  const identitiesWithFavorites = counts.length;
  const sum = counts.reduce((acc, n) => acc + n, 0);
  const pick = (q: number): number | null =>
    counts.length === 0 ? null : counts[Math.min(counts.length - 1, Math.floor(q * counts.length))] ?? null;

  return {
    dau: Number(dauRow?.c ?? 0),
    dau7d,
    identitiesWithFavorites,
    avgFavoritesPerIdentity: identitiesWithFavorites > 0 ? Math.round((sum / identitiesWithFavorites) * 10) / 10 : null,
    favoritesP50: pick(0.5),
    favoritesP95: pick(0.95),
  };
}

/** 一级类目站点分布：各根类目站点数、占比与 broken 数，按站点数倒序取前 limit 个。 */
export async function categorySiteDistribution(repo: Repository, limit = 10): Promise<CategoryDistributionItem[]> {
  const totalRow = (await repo.raw("SELECT COUNT(*) AS c FROM sites WHERE deleted_at IS NULL", []))[0];
  const total = Number(totalRow?.c ?? 0);

  // 2026-12-12 优化：原 OR 连接对每个根类目全表扫 sites（255×6962 行访问），
  // IO 争抢时单查数秒。改为先按类目预聚合（两次索引扫描 + 去重），语义一致：
  // category_id 与 sub_category_id 同值时只计一次（第二支排除同值行）。
  const rows = await repo.raw(
    "SELECT c.id, c.title, c.icon, COALESCE(a.cnt, 0) AS site_count, COALESCE(a.brk, 0) AS broken_count " +
    "FROM categories c " +
    "LEFT JOIN (" +
    "SELECT cid, COUNT(DISTINCT sid) AS cnt, SUM(brk) AS brk FROM (" +
    "SELECT category_id AS cid, id AS sid, CASE WHEN status = 'broken' THEN 1 ELSE 0 END AS brk FROM sites WHERE deleted_at IS NULL AND category_id IS NOT NULL " +
    "UNION ALL " +
    "SELECT sub_category_id AS cid, id AS sid, CASE WHEN status = 'broken' THEN 1 ELSE 0 END AS brk FROM sites WHERE deleted_at IS NULL AND sub_category_id IS NOT NULL AND (category_id IS NULL OR sub_category_id <> category_id)" +
    ") GROUP BY cid" +
    ") a ON a.cid = c.id " +
    "WHERE c.parent_id IS NULL " +
    "ORDER BY site_count DESC LIMIT ?",
    [limit]
  );

  return rows.map((r) => {
    const siteCount = Number(r.site_count ?? 0);
    const brokenCount = Number(r.broken_count ?? 0);
    const percentage = total > 0 ? Math.round((siteCount / total) * 1000) / 10 : 0;
    return {
      id: String(r.id),
      title: String(r.title),
      icon: r.icon ? String(r.icon) : null,
      siteCount,
      percentage,
      brokenCount,
    };
  });
}

/** 存储指标：库文件大小（sqlite 走 PRAGMA，pg 走 pg_database_size）+ 10 张主表行数；取不到按 0 / null 退化。 */
export async function dbStorageMetrics(repo: Repository): Promise<{ dbSizeBytes: number | null; walSizeBytes: number | null; tableCounts: Record<string, number> }> {
  let dbSizeBytes: number | null = null;
  let walSizeBytes: number | null = null;

  if (repo.db.dialect === "sqlite" && repo.db.sqlite) {
    const sqlite = repo.db.sqlite;
    try {
      dbSizeBytes = await readWithDbGate(repo.db, () => {
        const pageCount = Number((sqlite.prepare("PRAGMA page_count").get() as DbRow | undefined)?.["page_count"] ?? 0);
        const pageSize = Number((sqlite.prepare("PRAGMA page_size").get() as DbRow | undefined)?.["page_size"] ?? 4096);
        return pageCount * pageSize;
      });
    } catch {
      // 兼容在非原生支持 PRAGMA 环境下的退化
    }
  } else if (repo.db.dialect === "pg" && repo.db.pg) {
    try {
      const res = await repo.raw("SELECT pg_database_size(current_database()) AS size", []);
      dbSizeBytes = Number(res[0]?.size ?? 0);
    } catch {
      // pg error fallback
    }
  }

// 单表行数：查不到按 0 计
  const one = async (table: string) => {
    try {
      const r = await repo.raw("SELECT COUNT(*) AS c FROM " + table, []);
      return Number(r[0]?.c ?? 0);
    } catch {
      return 0;
    }
  };

  const tables = ["sites", "categories", "tags", "events", "health_checks", "audit_logs", "jobs", "embeddings", "favorites", "api_tokens"];
  const counts = await Promise.all(tables.map(one));
  const tableCounts: Record<string, number> = {};
  for (let i = 0; i < tables.length; i++) {
    tableCounts[tables[i]!] = counts[i] ?? 0;
  }

  return { dbSizeBytes, walSizeBytes, tableCounts };
}

/** 安全总览：近 N 小时鉴权失败 Top 10（按 action + ip）、失败总数、最近审计与 API token 三态统计。 */
export async function securityOverview(repo: Repository, hours = 24): Promise<SecurityOverview> {
  const since = Date.now() - hours * 3600_000;
  const failuresRows = await repo.raw(
    "SELECT action, ip, COUNT(*) AS cnt, MAX(created_at) AS last_at FROM audit_logs WHERE action LIKE 'auth.%' AND created_at >= ? GROUP BY action, ip ORDER BY cnt DESC LIMIT 10",
    [since]
  );
  const totalFailuresRow = (await repo.raw(
    "SELECT COUNT(*) AS c FROM audit_logs WHERE action LIKE 'auth.%' AND created_at >= ?",
    [since]
  ))[0];

  const recentAudits = (await repo.raw(
    // 别名全小写：PG 折叠未加引号别名且 io.raw 统一小写键，驼峰别名在 PG 上读不到
    "SELECT id, actor, actor_kind AS actorkind, action, target, created_at AS createdat FROM audit_logs ORDER BY created_at DESC LIMIT 10",
    []
  )).map((r) => ({
    id: Number(r.id),
    actor: String(r.actor),
    actorKind: String(r.actorkind),
    action: String(r.action),
    target: r.target ? String(r.target) : null,
    createdAt: Number(r.createdat),
  }));

  const now = Date.now();
  const tokenRows = await repo.raw("SELECT expires_at, revoked_at FROM api_tokens", []);
  let activeTokens = 0;
  let expiredTokens = 0;
  let revokedTokens = 0;
  for (const t of tokenRows) {
    if (t.revoked_at !== null) {
      revokedTokens++;
    } else if (t.expires_at !== null && Number(t.expires_at) < now) {
      expiredTokens++;
    } else {
      activeTokens++;
    }
  }

  return {
    recentFailures: failuresRows.map((r) => ({
      action: String(r.action),
      ip: r.ip ? String(r.ip) : null,
      count: Number(r.cnt ?? 0),
      lastAt: Number(r.last_at ?? 0),
    })),
    totalAuthFailures24h: Number(totalFailuresRow?.c ?? 0),
    recentAudits,
    tokenStats: {
      total: tokenRows.length,
      active: activeTokens,
      expired: expiredTokens,
      revoked: revokedTokens,
    },
  };
}

// 任务队列积压：pending 与 running 各多少
export async function jobsQueueDepth(repo: Repository): Promise<{ pending: number; running: number }> {
// 单值计数查询：取首行 c 列，缺失按 0 计
  const one = async (q: string, p: unknown[] = []) => Number((await repo.raw(q, p))[0]?.c ?? 0);
  const [pending, running] = await Promise.all([
    one("SELECT COUNT(*) AS c FROM jobs WHERE status = 'pending'", []),
    one("SELECT COUNT(*) AS c FROM jobs WHERE status = 'running'", []),
  ]);
  return { pending, running };
}
