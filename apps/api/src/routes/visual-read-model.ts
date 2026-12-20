import type { AppContext } from "../context.ts";

const SAMPLE = 200;
const TTL = 30_000;
const categories = {
  jobs: "任务队列",
  crawl: "采集",
  plugin: "插件体检",
  video: "视频维护",
  probe: "站点巡检",
} as const;
type Group = keyof typeof categories;
type Lane = "queued" | "running" | "succeeded" | "failed";
type Row = Record<string, unknown>;

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function lane(status: unknown): Lane | null {
  if (status === "pending" || status === "retrying" || status === "queued") return "queued";
  if (status === "running" || status === "cancelling") return "running";
  if (status === "done") return "succeeded";
  if (status === "failed" || status === "dead_letter") return "failed";
  return null;
}

function group(kind: unknown): Group {
  if (kind === "plugin_audit" || kind === "plugin_url_health") return "plugin";
  if (kind === "health_check") return "probe";
  if (kind === "crawl_sources" || kind === "crawl_fetch" || kind === "crawl_moderate") return "crawl";
  if (typeof kind === "string" && kind.startsWith("drama_")) return "video";
  return "jobs";
}

export function cached<T>(read: () => Promise<T>) {
  let ready: { value: T; expires: number } | undefined;
  let pending: Promise<T> | undefined;
  return () => {
    if (ready && ready.expires > Date.now()) return Promise.resolve(ready.value);
    pending ??= read().then(value => {
      ready = { value, expires: Date.now() + TTL };
      return value;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}

async function optional<T>(read: () => Promise<T>): Promise<T | null> {
  try { return await read(); } catch { return null; }
}

function external(state: "ok" | "issue" | "unknown", note: string, latencyMs: number | null = null, errorRate: number | null = null) {
  return { state, note, latencyMs, errorRate };
}

export async function readHealth(ctx: AppContext) {
  const now = Date.now();
  const start = performance.now();
  const ping = await optional(() => ctx.repo.raw("SELECT 1 AS ok"));
  const latencyMs = Math.round(performance.now() - start);
  if (!ping) {
    const unknown = external("unknown", "数据库未就绪，无法读取上游样本");
    return { sampledAt: now, engine: ctx.config.mode === "lite" ? "SQLite" : "PostgreSQL",
      db: external("issue", "数据库探测失败", latencyMs), hot: unknown, crawl: unknown, ai: unknown, audit: null };
  }
  const [audit, hotRows, crawlRows, aiRows] = await Promise.all([
    optional(() => ctx.repo.siteHealthTotals()),
    optional(() => ctx.repo.raw("SELECT status FROM hotlist_sources ORDER BY last_attempt_at DESC LIMIT 30")),
    optional(() => ctx.repo.raw("SELECT status FROM crawl_tasks ORDER BY id LIMIT 100")),
    optional(() => ctx.repo.raw("SELECT ok, latency_ms FROM llm_usage WHERE created_at >= ? ORDER BY created_at DESC LIMIT 100", [now - 86_400_000])),
  ]);
  const hotFailed = hotRows?.filter(r => r.status === "failed").length ?? 0;
  const crawlDone = crawlRows?.filter(r => r.status === "done" || r.status === "dead_letter") ?? [];
  const crawlFailed = crawlDone.filter(r => r.status === "dead_letter").length;
  const aiFailed = aiRows?.filter(r => Number(r.ok) === 0).length ?? 0;
  return { sampledAt: now, engine: ctx.config.mode === "lite" ? "SQLite" : "PostgreSQL",
    db: external("ok", "数据库只读探测成功", latencyMs),
    hot: hotRows?.length ? external(hotFailed ? "issue" : "ok", `热榜源最近状态：${hotFailed}/${hotRows.length} 失败（最多 30 源）`, null, hotFailed / hotRows.length) : external("unknown", "无热榜采集记录或数据源不可用"),
    crawl: crawlDone.length ? external(crawlFailed ? "issue" : "ok", `采集终态样本：${crawlFailed}/${crawlDone.length} 进入死信（最多 100 个任务）`, null, crawlFailed / crawlDone.length) : external("unknown", "无可用于计算的采集终态样本"),
    ai: aiRows?.length ? external(aiFailed ? "issue" : "ok", `过去 24 小时最近 ${aiRows.length} 次 AI 调用：${aiFailed} 次失败`, numberOrNull(aiRows[0]?.latency_ms), aiFailed / aiRows.length) : external("unknown", "24 小时内暂无 AI 调用或未采集"),
    audit,
  };
}

export async function readJobs(ctx: AppContext) {
  const [jobs, crawl] = await Promise.all([
    ctx.repo.raw("SELECT id, kind, status, duration_ms FROM jobs ORDER BY created_at DESC, id DESC LIMIT 201"),
    optional(() => ctx.repo.raw("SELECT id, status FROM crawl_tasks ORDER BY id LIMIT 201")),
  ]);
  const groups = Object.entries(categories).map(([key, label]) => ({
    key, label, queued: 0, running: 0, succeeded: 0, failed: 0,
  }));
  const durations: { group: Group; ms: number }[] = [];
  const failures: { label: string; href: string }[] = [];
  function add(row: Row, key: Group, inQueue: boolean) {
    const bucket = groups.find(item => item.key === key);
    const status = lane(row.status);
    if (!bucket || !status) return;
    if (status === "queued") bucket.queued++;
    else if (status === "running") bucket.running++;
    else if (status === "succeeded") bucket.succeeded++;
    else bucket.failed++;
    const ms = numberOrNull(row.duration_ms);
    if (durations.length < 18 && (status === "succeeded" || status === "failed") && ms && inQueue) durations.push({ group: key, ms });
    if (status !== "failed" || failures.length >= 8) return;
    const id = typeof row.id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(row.id) ? row.id : null;
    const href = key === "plugin" && row.kind === "plugin_audit" && id
      ? "/admin/plugin-health/jobs/" + id
      : !inQueue ? "/admin/crawl-ops" : id ? "/admin/jobs?job=" + id : "/admin/jobs";
    failures.push({ label: bucket.label, href });
  }
  jobs.slice(0, SAMPLE).forEach(row => add(row, group(row.kind), true));
  crawl?.slice(0, SAMPLE).forEach(row => add(row, "crawl", false));
  return { sampledAt: Date.now(), sample: { jobs: Math.min(jobs.length, SAMPLE), crawl: crawl ? Math.min(crawl.length, SAMPLE) : null },
    capped: jobs.length > SAMPLE || Boolean(crawl && crawl.length > SAMPLE), groups, durations, failures };
}
