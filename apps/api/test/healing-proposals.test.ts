/**
 * P1-2 线C 死链闭环守卫：提案自动生成+落库、采纳/驳回状态机、清单去截断。
 *
 * 守卫先在修复前代码上证伪（红例）：
 *  1. broken 站无提案生成、site_self_healing 无入队点（巡检标 broken 后 jobs 表无自愈任务）；
 *  2. 提案证据含通配拼接的 wayback URL（旧 waybackFallbackUrl 现算即红例）；
 *  3. link-health 1001+ 站截断 + 逐站 recentHealthChecks 查询计数（造 1500 站红例）；
 *  4. health-audit report 501+ broken 站截断（旧 listSites({limit:500})）。
 *
 * 真实路径：巡检真跑（handleHealthCheck）→ 首次转 broken 入队 → JobRunner tick
 * 执行自愈 → 提案落库带真证据 → apply 采纳（复用 p0a-r 写前验证）→ 站恢复；
 * 站自愈恢复（巡检 200）→ 提案 expired。Availability API 与平替探活以受控桩
 * 应答（应答形状照搬官方文档；探活分类本身有独立守卫）。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { JobRunner, type JobRunHandle } from "../src/jobs.ts";
import { handleHealthCheck } from "../src/jobs/tasks/health-check.task.ts";

/** Availability API 应答桩：按目标 URL 返回不同快照情形 */
const availabilityByUrl = new Map<string, unknown>();
/** 巡检探活桩：URL → HTTP 状态（缺省 404）；恢复用例改 200 */
const patrolStatusByUrl = new Map<string, number>();

vi.mock("@navhub/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@navhub/ai")>();
  return {
    ...actual,
    guardedFetch: async (url: string, opts?: unknown) => {
      if (url.startsWith("https://archive.org/wayback/available")) {
        const target = decodeURIComponent(new URL(url).searchParams.get("url") ?? "");
        const payload = availabilityByUrl.get(target) ?? { archived_snapshots: {} };
        return { status: 200, body: JSON.stringify(payload), headers: {}, finalUrl: url };
      }
      if (url.includes(".example")) {
        const status = patrolStatusByUrl.get(url) ?? 404;
        return {
          status,
          body: status === 200 ? "<html><head><title>ok</title></head><body>正常站点内容，足够长的正文用于通过内容判定。</body></html>" : "not found",
          headers: {},
          finalUrl: url,
          contentType: "text/html",
          truncated: false,
        };
      }
      return (actual.guardedFetch as (u: string, o?: unknown) => Promise<unknown>)(url, opts);
    },
  };
});

/** 平替探活桩：peer-ok 判 verified，peer-dead 判 dead，其余 unverified */
vi.mock("../src/candidate-probe.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/candidate-probe.ts")>();
  return {
    ...actual,
    probeCandidateUrl: async (url: string) =>
      url.includes("peer-ok")
        ? { grade: "verified", ok: true, status: 200, latencyMs: 1, reason: "测试桩：目标可达" }
        : url.includes("peer-dead")
          ? { grade: "dead", ok: false, status: 404, latencyMs: 1, reason: "测试桩：目标 404" }
          : { grade: "unverified", ok: false, latencyMs: 1, reason: "测试桩：未能验证" },
  };
});

const runHandle = (): JobRunHandle => ({
  jobId: "test-healing",
  runToken: "test-healing-token",
  kind: "health_check",
  signal: new AbortController().signal,
  deadlineAt: 0,
  shouldStop: () => false,
});

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let categoryId: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-healing-proposals-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "healing.db"),
    embedding: { enabled: false },
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
  const cat = await ctx.repo.createCategory({ title: "自愈闭环类目" });
  categoryId = cat.id;
});

afterAll(async () => {
  await app?.close();
  await ctx?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** 对单站跑一轮巡检（走真实 handleHealthCheck 的 siteId 路径） */
async function patrol(siteId: string) {
  await handleHealthCheck(ctx, { siteId }, runHandle(), async () => {
    throw new Error("siteId 路径不应调用 getTargets");
  });
}

/** 跑 JobRunner tick 直到队列清空（上限防死循环） */
async function drainJobs() {
  const runner = new JobRunner(ctx, { intervalMs: 1000 });
  for (let i = 0; i < 20; i++) {
    const { processed } = await runner.tick();
    if (processed === 0) break;
  }
}

function proposalRows(siteId: string) {
  return ctx.db.sqlite!
    .prepare("SELECT id, site_id, kind, target_url, target_title, evidence_json, status FROM site_healing_proposals WHERE site_id = ? ORDER BY created_at ASC")
    .all(siteId) as Array<{ id: string; site_id: string; kind: string; target_url: string | null; target_title: string | null; evidence_json: string; status: string }>;
}

function pendingHealingJobs() {
  return ctx.db.sqlite!
    .prepare("SELECT id, payload, status FROM jobs WHERE kind = 'site_self_healing' AND status IN ('pending','running','retrying')")
    .all() as Array<{ id: string; payload: string; status: string }>;
}

async function seedSite(suffix: string, url: string, status: "active" | "broken" = "active", tags: string[] = []) {
  return ctx.repo.createSite({ title: `站点-${suffix}`, url, categoryId, status, tags });
}

/** 连巡两轮使站点首次转 broken（阈值 2） */
async function breakSite(siteId: string) {
  await patrol(siteId);
  await patrol(siteId);
  expect((await ctx.repo.getSite(siteId))?.status).toBe("broken");
}

describe("P1-2 线C 死链提案闭环", () => {
  it("broken 首次转态入队自愈；有真快照 → wayback 提案落库，证据无通配 URL", async () => {
    const deadUrl = "https://heal-snap.example/old";
    const snapshotUrl = "http://web.archive.org/web/20230101000000/https://heal-snap.example/old";
    availabilityByUrl.set(deadUrl, {
      archived_snapshots: { closest: { available: true, url: snapshotUrl, timestamp: "20230101000000", status: "200" } },
    });
    const site = await seedSite("snap", deadUrl);

    await breakSite(site.id);
    // 转态即入队（修复前：jobs 表恒无 site_self_healing）
    expect(pendingHealingJobs().length).toBeGreaterThan(0);

    await drainJobs();
    const rows = proposalRows(site.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe("wayback");
    expect(rows[0]!.status).toBe("pending");
    expect(rows[0]!.target_url).toBe(snapshotUrl);
    const evidence = JSON.parse(rows[0]!.evidence_json);
    expect(evidence.snapshotTimestamp).toBe("20230101000000");
    expect(evidence.consecutiveFailures).toBeGreaterThanOrEqual(2);
    // 通配拼接 URL 不得进证据（旧 waybackFallbackUrl 即红例）
    expect(rows[0]!.evidence_json).not.toContain("web.archive.org/web/*");
    expect(rows[0]!.target_url).not.toContain("/web/*/");
  });

  it("无快照但有 verified 平替 → replacement 提案；dead 平替不作目标", async () => {
    await seedSite("peer-ok", "https://peer-ok.example/tool", "active", ["git"]);
    await seedSite("peer-dead", "https://peer-dead.example/tool", "active", ["git"]);
    const deadUrl = "https://heal-repl.example/gone";
    availabilityByUrl.set(deadUrl, { archived_snapshots: {} });
    const site = await seedSite("repl", deadUrl, "active", ["git"]);

    await breakSite(site.id);
    await drainJobs();

    const rows = proposalRows(site.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe("replacement");
    expect(rows[0]!.target_url).toBe("https://peer-ok.example/tool");
    const evidence = JSON.parse(rows[0]!.evidence_json);
    expect(evidence.probeGrade).toBe("verified");
    expect(rows[0]!.evidence_json).not.toContain("web.archive.org/web/*");
  });

  it("无快照无 verified 平替 → archive 提案（附 saveUrl 建议，无通配证据）", async () => {
    const deadUrl = "https://heal-arch.example/lost";
    availabilityByUrl.set(deadUrl, { archived_snapshots: {} });
    // 独立类目：无同类平替
    const loneCat = await ctx.repo.createCategory({ title: "孤类目" });
    const site = await ctx.repo.createSite({ title: "孤站", url: deadUrl, categoryId: loneCat.id, status: "active" });

    await breakSite(site.id);
    await drainJobs();

    const rows = proposalRows(site.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe("archive");
    expect(rows[0]!.target_url).toBeNull();
    const evidence = JSON.parse(rows[0]!.evidence_json);
    expect(evidence.saveUrl).toContain("web.archive.org/save");
    expect(rows[0]!.evidence_json).not.toContain("web.archive.org/web/*");
  });

  it("站恢复 active → 活跃提案自动 expired", async () => {
    const url = "https://heal-recover.example/back";
    availabilityByUrl.set(url, { archived_snapshots: {} });
    const site = await seedSite("recover", url);
    await breakSite(site.id);
    await drainJobs();
    expect(proposalRows(site.id)[0]!.status).toBe("pending");

    patrolStatusByUrl.set(url, 200);
    await patrol(site.id);
    expect((await ctx.repo.getSite(site.id))?.status).toBe("active");
    expect(proposalRows(site.id)[0]!.status).toBe("expired");
  });

  it("apply 采纳 wayback 提案：站恢复、提案 adopted（写前验证复用 p0a-r）", async () => {
    const deadUrl = "https://heal-adopt.example/old";
    const snapshotUrl = "http://web.archive.org/web/20220615000000/https://heal-adopt.example/old";
    availabilityByUrl.set(deadUrl, {
      archived_snapshots: { closest: { available: true, url: snapshotUrl, timestamp: "20220615000000", status: "200" } },
    });
    const site = await seedSite("adopt", deadUrl);
    await breakSite(site.id);
    await drainJobs();
    const proposal = proposalRows(site.id)[0]!;
    expect(proposal.kind).toBe("wayback");

    const res = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: { siteId: site.id, action: "wayback", proposalId: proposal.id },
    });
    expect(res.statusCode, res.payload).toBe(200);
    expect(res.json().healed).toBe(true);
    const after = await ctx.repo.getSite(site.id);
    expect(after?.url).toBe(snapshotUrl);
    expect(after?.status).toBe("active");
    expect(proposalRows(site.id)[0]!.status).toBe("adopted");
  });

  it("dismiss 只驳回提案不归档站点；sweep 不对已驳回（URL 未变）站点重复生成", async () => {
    const deadUrl = "https://heal-dismiss.example/old";
    availabilityByUrl.set(deadUrl, { archived_snapshots: {} });
    const site = await seedSite("dismiss", deadUrl);
    await breakSite(site.id);
    await drainJobs();
    const proposal = proposalRows(site.id)[0]!;

    const res = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: { siteId: site.id, action: "dismiss", proposalId: proposal.id },
    });
    expect(res.statusCode, res.payload).toBe(200);
    // 修复前 dismiss 直接归档站点；新口径：站点保持 broken，只驳回提案
    expect((await ctx.repo.getSite(site.id))?.status).toBe("broken");
    expect(proposalRows(site.id)[0]!.status).toBe("dismissed");

    // 每日 sweep 不应把运营刚驳回的提案立刻再生出来
    await ctx.repo.enqueueJob("site_self_healing", { sweep: true });
    await drainJobs();
    const rows = proposalRows(site.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("dismissed");
  });

  it("sweep 兜底：直接造 broken 站（无转态入队）→ sweep 生成提案", async () => {
    const deadUrl = "https://heal-sweep.example/old";
    availabilityByUrl.set(deadUrl, { archived_snapshots: {} });
    const site = await seedSite("sweep", deadUrl, "broken");
    expect(proposalRows(site.id)).toHaveLength(0);

    await ctx.repo.enqueueJob("site_self_healing", { sweep: true });
    await drainJobs();
    const rows = proposalRows(site.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("pending");
  });

  it("report 读提案表：issues 带 proposalId/kind，waybackRecoveryUrl 只给真快照", async () => {
    const res = await app.inject({ method: "GET", url: "/api/admin/audit/report" });
    expect(res.statusCode, res.payload).toBe(200);
    const body = res.json();
    const snapIssue = body.summary.issues.find((i: any) => i.url === "https://heal-snap.example/old");
    expect(snapIssue).toBeDefined();
    expect(snapIssue.proposalKind).toBe("wayback");
    expect(snapIssue.proposalId).toBeTruthy();
    expect(snapIssue.waybackRecoveryUrl).toBe("http://web.archive.org/web/20230101000000/https://heal-snap.example/old");
    for (const issue of body.summary.issues) {
      expect(issue.waybackRecoveryUrl ?? "").not.toContain("/web/*/");
    }
  });
});

describe("P1-2 线C 清单去截断（1500 站）", () => {
  let bigCtx: AppContext;
  let bigApp: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    const config = loadConfig({
      mode: "lite",
      sqlitePath: join(dir, "big.db"),
      embedding: { enabled: false },
    });
    bigCtx = await createContext(config);
    bigApp = await buildServer(bigCtx);
    await bigApp.ready();
    await bigCtx.repo.createCategory({ id: "cat-big", title: "大库类目" });
    const now = Date.now();
    const insert = bigCtx.db.sqlite!.prepare(
      `INSERT INTO sites (id, url, title, category_id, status, enabled, sort, health_ok, http_status,
                          health_error, last_checked_at, consecutive_failures, created_at, updated_at)
       VALUES (?, ?, ?, 'cat-big', 'broken', 1, ?, 0, 503, 'HTTP 503', ?, 3, ?, ?)`,
    );
    const tx = bigCtx.db.sqlite!.transaction(() => {
      for (let i = 0; i < 1500; i++) {
        insert.run(`big-${i}`, `https://big-${i}.example.com`, `大库站-${i}`, i, now - i * 1000, now, now);
      }
    });
    tx();
  });

  afterAll(async () => {
    await bigApp?.close();
    await bigCtx?.close();
  });

  it("link-health：1500 broken 站清单无截断且查询为常数批（非逐站 N+1）", async () => {
    let rawCalls = 0;
    const repo = bigCtx.repo as unknown as { raw: (...args: unknown[]) => Promise<unknown> };
    const originalRaw = repo.raw.bind(repo);
    repo.raw = async (...args: unknown[]) => {
      rawCalls++;
      return originalRaw(...args);
    };
    try {
      const res = await bigApp.inject({ method: "GET", url: "/api/admin/link-health?limit=2000" });
      expect(res.statusCode, res.payload).toBe(200);
      const body = res.json();
      expect(body.summary.brokenCount).toBe(1500);
      expect(body.summary.totalSites).toBe(1500);
      expect(body.total).toBe(1500);
      expect(body.items).toHaveLength(1500);
      expect(body.items.some((i: any) => i.siteId === "big-1499")).toBe(true);
      expect(body.items[0].consecutiveFailures).toBe(3);
      // 修复前：listSites(1000) 截断 + 逐候选 recentHealthChecks（raw 调用 ≥1500）
      expect(rawCalls).toBeLessThan(30);
    } finally {
      repo.raw = originalRaw;
    }
  });

  it("health-audit report：600 broken 站计数精确（旧 limit:500 截断红例）", async () => {
    // 1500 站已在库：brokenCount 必须报 1500 而非被 500 截断后的数字
    const res = await bigApp.inject({ method: "GET", url: "/api/admin/audit/report" });
    expect(res.statusCode, res.payload).toBe(200);
    const body = res.json();
    expect(body.summary.brokenCount).toBe(1500);
    expect(body.summary.totalSites).toBe(1500);
  });
});
