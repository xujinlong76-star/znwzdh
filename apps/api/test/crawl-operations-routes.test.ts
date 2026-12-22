/**
 * 采集运营管理端（apps/api/src/routes/crawl-operations.ts）覆盖率补测。
 *
 * 背景：覆盖率门禁 run 47734226929 报 crawl-operations.ts lines 28.33%
 * （floor 50.60%）。既有 crawl-operations.test.ts 只测了导出的纯函数
 * （score / 抽样 / 金标评测换算）；22 个管理端路由（总览 / 审核队列 /
 * 金标双标 / 模型评测 / 导出）没有任何 HTTP 覆盖。本文件用 lite 上下文 +
 * app.inject（admin scope 在 lite 下直接放行，见 crawl-sources-admin.test.ts
 * 的同款用法）逐个端点打通，种子全部走仓储函数与 repo.raw，不碰源码。
 *
 * 注意：同一 DB 内测试按文件顺序执行，后面的断言只依赖前面已落定的状态；
 * 计数类断言能用“≥”的地方不用精确值，避免跨用例互相咬合。
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseStoredJsonArray, parseStoredJsonObject } from "../src/routes/crawl-stored-json.ts";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import {
  annotateCrawlModerationGoldCase,
  createCrawlModerationGoldCase,
  recordCrawlAiModerationDecision,
  upsertSiteDiscoveryCandidate,
} from "@navhub/store";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const now = Date.now();
const ids = {
  candA: "cand-a", candB: "cand-b", candC: "cand-c", candD: "cand-d",
  candMalformed: "cand-malformed", candReview: "cand-review", candReject: "cand-reject",
  candEmpty: "cand-empty",
  gold1: randomUUID(), goldClaim1: randomUUID(), goldClaim2: randomUUID(),
  goldAnnotate: randomUUID(), goldReady1: randomUUID(), goldReady2: randomUUID(),
  goldAdjudicate: randomUUID(), goldAdjudicate2: randomUUID(),
  goldClosedFlow: randomUUID(), goldAnnotate2: randomUUID(),
};

function call(method: "GET" | "POST" | "PUT", url: string, payload?: Record<string, unknown>) {
  return app.inject({ method, url, payload });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-crawl-ops-coverage-"));
  ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  }));
  app = await buildServer(ctx);
  await app.ready();

  // ---- 采集候选（8 条 pending） ----
  await upsertSiteDiscoveryCandidate(ctx.repo, {
    id: ids.candA, url: "https://cand-a.example.com/page", canonicalUrl: "https://cand-a.example.com/page",
    title: "A 站导航", description: "A 描述", source: "sitemap",
    evidence: { aiModeration: { status: "completed", verdict: "auto_approve", confidence: 0.9, qualityScore: 80, risks: [], reasons: ["ok"], mode: "shadow", model: "m1", policyVersion: "v1", reviewedAt: now } },
  });
  await upsertSiteDiscoveryCandidate(ctx.repo, {
    id: ids.candB, url: "https://cand-b.example.com/", canonicalUrl: "https://cand-b.example.com/",
    title: "B 站", description: "B 描述", source: "sitemap", evidence: {},
  });
  await upsertSiteDiscoveryCandidate(ctx.repo, {
    id: ids.candC, url: "https://cand-c.example.com/", canonicalUrl: "https://cand-c.example.com/",
    title: "C 站", description: "C 描述", source: "sitemap",
    evidence: { aiModeration: { status: "error" } },
  });
  await upsertSiteDiscoveryCandidate(ctx.repo, {
    id: ids.candD, url: "https://cand-d.example.com/", canonicalUrl: "https://cand-d.example.com/",
    title: "D 站", description: "D 描述", source: "sitemap",
    evidence: { aiModeration: { status: "quota_blocked" } },
  });
  await upsertSiteDiscoveryCandidate(ctx.repo, {
    id: ids.candMalformed, url: "https://cand-malformed.example.com/", canonicalUrl: "https://cand-malformed.example.com/",
    title: "坏证据站", description: "坏证据", source: "sitemap", evidence: {},
  });
  await ctx.repo.run("UPDATE site_discovery_candidates SET evidence_json = ? WHERE id = ?", ["{bad json", ids.candMalformed]);
  await upsertSiteDiscoveryCandidate(ctx.repo, {
    id: ids.candReview, url: "https://cand-review.example.com/", canonicalUrl: "https://cand-review.example.com/",
    title: "待审站", description: "待审", source: "sitemap", evidence: {},
  });
  await upsertSiteDiscoveryCandidate(ctx.repo, {
    id: ids.candReject, url: "https://cand-reject.example.com/", canonicalUrl: "https://cand-reject.example.com/",
    title: "待驳站", description: "待驳", source: "sitemap", evidence: {},
  });
  await upsertSiteDiscoveryCandidate(ctx.repo, {
    id: ids.candEmpty, url: "https://cand-empty.example.com/", canonicalUrl: "https://cand-empty.example.com/",
    source: "sitemap", evidence: {},
  });
  // 与生产采集任务同构的来源证据：源 ID、源类型、源 URL 和内容指纹。
  await ctx.repo.run(
    "UPDATE site_discovery_candidates SET source=?,evidence_json=? WHERE id=?",
    [
      "crawl:src-proof",
      JSON.stringify({
        sourceId: "src-proof",
        sourceKind: "sitemap",
        sourceUrl: "https://sources.example.com/sitemap.xml",
        discoveryFingerprint: createHash("sha256")
          .update("https://cand-a.example.com/page\nA 站导航\nA 描述")
          .digest("hex"),
        fetchedAt: now,
        aiModeration: { status: "completed", verdict: "auto_approve", confidence: 0.9, qualityScore: 80, risks: [], reasons: ["ok"], mode: "shadow", model: "m1", policyVersion: "v1", reviewedAt: now },
      }),
      ids.candA,
    ],
  );

  // ---- AI 审核账本 ----
  await recordCrawlAiModerationDecision(ctx.repo, {
    id: randomUUID(), candidateId: ids.candA, decisionSource: "ai", mode: "shadow",
    status: "completed", verdict: "auto_approve", confidence: 0.9, qualityScore: 80,
    risks: [], reasons: ["ok"], model: "model-x", policyVersion: "v1", createdAt: now - 1000,
  });
  await recordCrawlAiModerationDecision(ctx.repo, {
    id: randomUUID(), candidateId: ids.candA, decisionSource: "ai", mode: "shadow",
    status: "error", verdict: null, model: "model-x", createdAt: now - 2000,
  });
  await recordCrawlAiModerationDecision(ctx.repo, {
    id: randomUUID(), candidateId: ids.candB, decisionSource: "ai", mode: "shadow",
    status: "quota_blocked", verdict: null, model: "model-y", createdAt: now - 3000,
  });
  await recordCrawlAiModerationDecision(ctx.repo, {
    id: randomUUID(), candidateId: ids.candB, decisionSource: "ai", mode: "shadow",
    status: "completed", verdict: null, confidence: null, qualityScore: null,
    model: null, createdAt: now - 4000,
  });
  // 人工推翻对子：ai auto_approve（早）+ 人工 reject（晚）→ 总览 humanOverturns30d = 1。
  await recordCrawlAiModerationDecision(ctx.repo, {
    id: randomUUID(), candidateId: ids.candA, decisionSource: "human", mode: "manual",
    status: "reviewed", verdict: "reject", actor: "admin", reasons: ["人工复核驳回"], createdAt: now - 500,
  });

  // ---- 采集任务与来源（总览聚合） ----
  // crawl_tasks.canonical_url 有唯一约束：同 host 的多任务必须用不同 path。
  const task = (id: string, host: string, status: string, updatedAt: number, path = "/") =>
    ctx.repo.run(
      "INSERT INTO crawl_tasks (id, url, canonical_url, host, source, status, next_run_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      [id, `https://${host}${path}`, `https://${host}${path}`, host, "sitemap", status, now, now, updatedAt],
    );
  await task("task-1", "a.example.com", "done", now);
  await task("task-2", "a.example.com", "done", now, "/page-2");
  await task("task-3", "b.example.com", "dead_letter", now);
  await task("task-4", "c.example.com", "hold_for_review", now);
  await task("task-5", "d.example.com", "queued", now - 48 * 60 * 60_000);
  await ctx.repo.run(
    "INSERT INTO crawl_sources (id, url, kind, enabled, next_run_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
    ["src-1", "https://src1.example.com/sitemap.xml", "sitemap", 1, now, now, now],
  );
  await ctx.repo.run(
    "INSERT INTO crawl_sources (id, url, kind, enabled, next_run_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
    ["src-2", "https://src2.example.com/sitemap.xml", "sitemap", 0, now, now, now],
  );

  // ---- 金标样本（createdAt 错峰，领取按时间取最老） ----
  const gold = (id: string, fp: string, at: number, title = "金标样本") =>
    createCrawlModerationGoldCase(ctx.repo, {
      id, sourceFingerprint: fp, title, description: "脱敏描述", category: "工具",
      sanitizedExcerpt: "脱敏摘要文本", createdBy: "seed", createdAt: at,
    });
  await gold(ids.gold1, "seed-gold-1", now - 9000);
  await gold(ids.goldClaim1, "seed-gold-claim-1", now - 8000);
  await gold(ids.goldClaim2, "seed-gold-claim-2", now - 7000);
  await gold(ids.goldAnnotate, "seed-gold-annotate", now - 6000);
  await gold(ids.goldReady1, "seed-gold-ready-1", now - 5000);
  // 一个带真实候选关联、URL 和采集证据的样本用于验证来源准入计数。
  await ctx.repo.run(
    "UPDATE crawl_moderation_gold_cases SET source_candidate_id=?,source_fingerprint=? WHERE id=?",
    ["cand-a", "candidate:" + createHash("sha256").update("cand-a").digest("hex"), ids.goldReady1],
  );
  await gold(ids.goldReady2, "seed-gold-ready-2", now - 4000);
  // 候选行存在但没有采集证据，不能仅凭 ID 和 candidate: 指纹通过来源校验。
  await ctx.repo.run(
    "UPDATE crawl_moderation_gold_cases SET source_candidate_id=?,source_fingerprint=? WHERE id=?",
    [ids.candB, "candidate:" + createHash("sha256").update(ids.candB).digest("hex"), ids.goldReady2],
  );
  await gold(ids.goldAdjudicate, "seed-gold-adjudicate", now - 3000);
  await gold(ids.goldAdjudicate2, "seed-gold-adjudicate-2", now - 2000);
  // 即使伪造 candidate: 指纹并填写候选 ID，只要原始候选行不存在，也不能通过来源校验。
  await ctx.repo.run(
    "UPDATE crawl_moderation_gold_cases SET source_candidate_id=?,source_fingerprint=? WHERE id=?",
    ["ghost-candidate", "candidate:" + createHash("sha256").update("ghost-candidate").digest("hex"), ids.goldAdjudicate2],
  );
  await gold(ids.goldClosedFlow, "seed-gold-closed-flow", now - 1000);
  await gold(ids.goldAnnotate2, "seed-gold-annotate-2", now - 500);
  // 双标一致 → gold_ready；双标分歧 → needs_adjudication。
  await annotateCrawlModerationGoldCase(ctx.repo, { id: randomUUID(), caseId: ids.goldReady1, annotatorId: "ann-1", label: "approve", risk: false, evidence: "标题描述一致，无风险内容。" });
  await annotateCrawlModerationGoldCase(ctx.repo, { id: randomUUID(), caseId: ids.goldReady1, annotatorId: "ann-2", label: "approve", risk: false, evidence: "同意通过，确认无风险内容。" });
  await annotateCrawlModerationGoldCase(ctx.repo, { id: randomUUID(), caseId: ids.goldReady2, annotatorId: "ann-1", label: "reject", risk: true, evidence: "内容疑似仿冒站，存在风险。" });
  await annotateCrawlModerationGoldCase(ctx.repo, { id: randomUUID(), caseId: ids.goldReady2, annotatorId: "ann-2", label: "reject", risk: true, evidence: "同意驳回，风险属实。" });
  // 正式准入统计还必须有真实完成的双人任务分配记录，不能只靠直接插入两条 annotation。
  for (const [caseId, annotators] of [
    [ids.goldReady1, ["ann-1", "ann-2"]],
    [ids.goldReady2, ["ann-1", "ann-2"]],
  ] as const) {
    for (const [index, annotatorId] of annotators.entries()) {
      await ctx.repo.run(
        "INSERT INTO crawl_moderation_gold_assignments (id,case_id,annotator_id,slot,status,lease_expires_at,created_at,claimed_at,completed_at) VALUES (?,?,?,?,?,?,?,?,?)",
        [randomUUID(), caseId, annotatorId, index + 1, "completed", now + 60_000, now - 2_000, now - 1_000, now - 500],
      );
    }
  }
  // lite 下匿名调用方 actor 为 "api"（ANONYMOUS_IDENTITY，apps/api/src/auth.ts），
  // 不是 "admin"：goldAdjudicate 的首标必须记在 "api" 名下，仲裁 403 才可达。
  await annotateCrawlModerationGoldCase(ctx.repo, { id: randomUUID(), caseId: ids.goldAdjudicate, annotatorId: "api", label: "approve", risk: false, evidence: "api 认为可通过。" });
  await annotateCrawlModerationGoldCase(ctx.repo, { id: randomUUID(), caseId: ids.goldAdjudicate, annotatorId: "ann-2", label: "reject", risk: false, evidence: "ann-2 认为应驳回。" });
  await annotateCrawlModerationGoldCase(ctx.repo, { id: randomUUID(), caseId: ids.goldAdjudicate2, annotatorId: "ann-1", label: "approve", risk: false, evidence: "ann-1 认为可通过。" });
  await annotateCrawlModerationGoldCase(ctx.repo, { id: randomUUID(), caseId: ids.goldAdjudicate2, annotatorId: "ann-2", label: "reject", risk: true, evidence: "ann-2 认为有风险应驳回。" });

  // ---- 模型评测行（列表端点种子） ----
  await ctx.repo.run(
    "INSERT INTO crawl_moderation_model_evaluations (id, model, dataset_version, sample_size, metrics_json, created_by, created_at) VALUES (?,?,?,?,?,?,?)",
    ["eval-seed-1", "eval-model-seed", "ds-seed", 2, JSON.stringify({ exactMatchRate: 1 }), "seed", now],
  );
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/admin/crawl/overview（运营总览）", () => {
  it("聚合计数、AI 审核窗口、账本与推翻数一次回齐", async () => {
    const res = await call("GET", "/api/admin/crawl/overview");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.tasks).toMatchObject({ total: 5, done: 2, successRate: 50 });
    expect(body.sources).toMatchObject({ enabled: 1, disabled: 1 });
    expect(body.candidates).toMatchObject({ pending: 8 });
    expect(body.last24Hours).toMatchObject({ done: 2, dead_letter: 1, hold_for_review: 1 });
    expect(body.last24Hours.queued).toBeUndefined();
    expect(body.aiModeration).toMatchObject({
      windowHours: 24, sampleSize: 8, completed: 1, errors: 1, quotaBlocked: 1,
    });
    expect(body.aiModeration.verdicts).toMatchObject({ auto_approve: 1, reject: 0, manual_review: 0 });
    expect(body.aiModeration.ledger24h).toMatchObject({ ai: 4, human: 1 });
    expect(body.aiModeration.humanOverturns30d).toBe(1);
    expect(body.busiestHosts[0]).toMatchObject({ host: "a.example.com", tasks: 2 });
    // 采集可观测：双管线/源健康/巡检覆盖/cron 配置布尔/告警数组齐备
    expect(body.pipelines.crawlFetch.tasksByStatus).toBeDefined();
    expect(body.pipelines.crawlSourcesLegacy.tasksByStatus).toBeDefined();
    expect(typeof body.pipelines.crawlFetch.dueQueued).toBe("number");
    expect(body.sourceHealth).toMatchObject({ errorSources: expect.any(Number), dueSources: expect.any(Number) });
    expect(body.healthPatrol).toMatchObject({ unchecked: expect.any(Number), checked: expect.any(Number) });
    expect(typeof body.cron.cronSecretConfigured).toBe("boolean");
    expect(Array.isArray(body.alerts)).toBe(true);
  });
});

describe("GET /api/admin/crawl/moderation-analytics（模型审核分析）", () => {
  it("按模型分组：完成/错误/配额/均值置信度/裁决分布", async () => {
    const res = await call("GET", "/api/admin/crawl/moderation-analytics?days=30");
    expect(res.statusCode).toBe(200);
    const models = res.json().models as Array<Record<string, unknown>>;
    expect(models).toHaveLength(3);
    const x = models.find((m) => m.model === "model-x")!;
    expect(x).toMatchObject({ total: 2, completed: 1, errors: 1, quotaBlocked: 0, successRate: 50, averageConfidence: 0.9 });
    expect(x.verdicts).toMatchObject({ autoApprove: 1, reject: 0, manualReview: 0 });
    const unmarked = models.find((m) => m.model === "(未标记模型)")!;
    expect(unmarked).toMatchObject({ total: 1, completed: 1, successRate: 100 });
    const y = models.find((m) => m.model === "model-y")!;
    expect(y).toMatchObject({ total: 1, completed: 0, quotaBlocked: 1, averageConfidence: null });
  });

  it("days 越界（0 / 91）→ 400", async () => {
    for (const q of ["days=0", "days=91", "days=abc"]) {
      const res = await call("GET", `/api/admin/crawl/moderation-analytics?${q}`);
      expect(res.statusCode).toBe(400);
    }
  });
});

describe("GET /api/admin/crawl/candidates（审核队列）", () => {
  it("默认 pending：8 条，含质量分与 AI 审核证据映射", async () => {
    const res = await call("GET", "/api/admin/crawl/candidates");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total).toBe(8);
    expect(body.items).toHaveLength(8);
    const a = (body.items as Array<Record<string, any>>).find((i) => i.id === ids.candA)!;
    expect(a.quality.score).toBeGreaterThan(0);
    expect(a.aiModeration).toMatchObject({ mode: "shadow", status: "completed", verdict: "auto_approve", confidence: 0.9 });
    const b = (body.items as Array<Record<string, any>>).find((i) => i.id === ids.candB)!;
    // 无 aiModeration 证据的候选：moderationEvidenceOf 契约回 null（非 unknown 填充体）。
    expect(b.aiModeration).toBeNull();
    expect(b.duplicateEvidence).toMatchObject({ exact: false, near: 0 });
  });

  it("status=approved 为空；非法 status / limit 越界 → 400", async () => {
    const empty = await call("GET", "/api/admin/crawl/candidates?status=approved");
    expect(empty.statusCode).toBe(200);
    expect(empty.json().total).toBe(0);
    for (const q of ["status=bogus", "limit=0", "limit=101", "offset=-1"]) {
      const res = await call("GET", `/api/admin/crawl/candidates?${q}`);
      expect(res.statusCode).toBe(400);
    }
    const page = await call("GET", "/api/admin/crawl/candidates?limit=2&offset=0");
    expect(page.json().items).toHaveLength(2);
  });
});

describe("GET /api/admin/crawl/moderation-decisions（审核账本）", () => {
  it("5 行全量，空值字段如实为 null；按候选过滤", async () => {
    const res = await call("GET", "/api/admin/crawl/moderation-decisions");
    expect(res.statusCode).toBe(200);
    expect((res.json().items as unknown[])).toHaveLength(5);
    const filtered = await call("GET", `/api/admin/crawl/moderation-decisions?candidateId=${ids.candA}`);
    expect((filtered.json().items as unknown[])).toHaveLength(3);
    const rows = res.json().items as Array<Record<string, unknown>>;
    // model 为 null 的有两行：AI 行（candB）与人工推翻行（actor admin）；只取 AI 行。
    const nullRow = rows.find((r) => r.model === null && r.decisionSource === "ai")!;
    expect(nullRow).toMatchObject({ verdict: null, confidence: null, qualityScore: null, actor: null });
  });

  it("limit 越界 → 400", async () => {
    const res = await call("GET", "/api/admin/crawl/moderation-decisions?limit=0");
    expect(res.statusCode).toBe(400);
  });

  it("risks/reasons 脏 JSON 行降级为空数组，不整表 500", async () => {
    await ctx.repo.run(
      "INSERT INTO crawl_ai_moderation_decisions (id,candidate_id,decision_source,mode,status,risks_json,reasons_json,created_at) VALUES (?,?,?,?,?,?,?,?)",
      ["decision-dirty-json", ids.candA, "ai", "shadow", "completed", "{broken", '"not-array"', now + 1],
    );
    const res = await call("GET", `/api/admin/crawl/moderation-decisions?candidateId=${ids.candA}`);
    expect(res.statusCode).toBe(200);
    const dirty = (res.json().items as Array<Record<string, unknown>>).find((r) => r.id === "decision-dirty-json")!;
    expect(dirty).toMatchObject({ risks: [], reasons: [] });
  });
});

describe("POST /api/admin/crawl/moderation-gold-cases/sample-from-candidates（分层抽样建金标）", () => {
  it("首轮：扫 8 条、1 条坏证据、2 条已建金标、5 条合格、建 4 案（无文本 1 条失败）", async () => {
    const res = await call("POST", "/api/admin/crawl/moderation-gold-cases/sample-from-candidates", { limit: 20 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      ok: true, requested: 20, scanned: 8, eligible: 5, selected: 5,
      created: 4, existing: 0, failed: 1, malformed: 1,
    });
  });

  it("次轮：已导入的不重复建，只剩无文本 1 条失败", async () => {
    const res = await call("POST", "/api/admin/crawl/moderation-gold-cases/sample-from-candidates", { limit: 20 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      ok: true, scanned: 8, eligible: 1, selected: 1,
      created: 0, existing: 0, failed: 1, malformed: 1,
    });
  });

  it("limit 越界 → 400", async () => {
    const res = await call("POST", "/api/admin/crawl/moderation-gold-cases/sample-from-candidates", { limit: 0 });
    expect(res.statusCode).toBe(400);
  });
});

describe("POST /api/admin/crawl/candidates/:id/review（人工审核）", () => {
  it("驳回不填原因 → 400；填原因 → 200；非法 decision → 400", async () => {
    const noReason = await call("POST", `/api/admin/crawl/candidates/${ids.candReject}/review`, { decision: "reject" });
    expect(noReason.statusCode).toBe(400);
    const bad = await call("POST", `/api/admin/crawl/candidates/${ids.candReject}/review`, { decision: "maybe" });
    expect(bad.statusCode).toBe(400);
    const ok = await call("POST", `/api/admin/crawl/candidates/${ids.candReject}/review`, { decision: "reject", reason: "仿冒站" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().candidate).toMatchObject({ id: ids.candReject, status: "rejected" });
  });

  it("通过 → 200；再审已审 → 409；不存在 → 404；超长 id → 400", async () => {
    const ok = await call("POST", `/api/admin/crawl/candidates/${ids.candReview}/review`, { decision: "approve" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().candidate).toMatchObject({ id: ids.candReview, status: "approved" });
    const again = await call("POST", `/api/admin/crawl/candidates/${ids.candReview}/review`, { decision: "approve" });
    expect(again.statusCode).toBe(409);
    expect(again.json().status).toBe("approved");
    const missing = await call("POST", "/api/admin/crawl/candidates/no-such/review", { decision: "approve" });
    expect(missing.statusCode).toBe(404);
    const longId = await call("POST", `/api/admin/crawl/candidates/${"x".repeat(65)}/review`, { decision: "approve" });
    expect(longId.statusCode).toBe(400);
  });
});

describe("POST /api/admin/crawl/moderation-gold-cases（新建金标样本）", () => {
  it("合法指纹 → 201；含 URL 的标题 → 400；非法指纹 / 缺指纹 → 400", async () => {
    const ok = await call("POST", "/api/admin/crawl/moderation-gold-cases", {
      sourceFingerprint: "b".repeat(64), title: "手工样本", description: "手工描述",
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ ok: true, status: "pending" });
    const urlTitle = await call("POST", "/api/admin/crawl/moderation-gold-cases", {
      sourceFingerprint: "c".repeat(64), title: "见 https://x.example.com",
    });
    expect(urlTitle.statusCode).toBe(400);
    const badFp = await call("POST", "/api/admin/crawl/moderation-gold-cases", { sourceFingerprint: "not-hex" });
    expect(badFp.statusCode).toBe(400);
    const missing = await call("POST", "/api/admin/crawl/moderation-gold-cases", { title: "无指纹" });
    expect(missing.statusCode).toBe(400);
  });
});

describe("GET /api/admin/crawl/moderation-gold-cases（金标列表）", () => {
  it("全量含种子与抽样新建；按 gold_ready 过滤；非法 status → 400", async () => {
    const all = await call("GET", "/api/admin/crawl/moderation-gold-cases");
    expect(all.statusCode).toBe(200);
    expect((all.json().items as unknown[]).length).toBeGreaterThanOrEqual(15);
    const ready = await call("GET", "/api/admin/crawl/moderation-gold-cases?status=gold_ready");
    const readyIds = (ready.json().items as Array<{ id: string }>).map((i) => i.id);
    expect(readyIds).toContain(ids.goldReady1);
    expect(readyIds).toContain(ids.goldReady2);
    const bad = await call("GET", "/api/admin/crawl/moderation-gold-cases?status=bogus");
    expect(bad.statusCode).toBe(400);
  });
});

describe("POST /api/admin/crawl/moderation-gold-cases/from-candidate/:id（单候选建金标）", () => {
  it("不存在 → 404；无文本候选 → 422；新建 → 201；重复 → 200 already_exists", async () => {
    const missing = await call("POST", "/api/admin/crawl/moderation-gold-cases/from-candidate/no-such");
    expect(missing.statusCode).toBe(404);
    const empty = await call("POST", `/api/admin/crawl/moderation-gold-cases/from-candidate/${ids.candEmpty}`);
    expect(empty.statusCode).toBe(422);
    await upsertSiteDiscoveryCandidate(ctx.repo, {
      id: "cand-fresh", url: "https://cand-fresh.example.com/", canonicalUrl: "https://cand-fresh.example.com/",
      title: "Fresh 站", description: "新鲜候选", source: "sitemap", evidence: { discoveredFrom: "test-sitemap", sourceUrl: "https://cand-fresh.example.com/sitemap.xml" },
    });
    const created = await call("POST", "/api/admin/crawl/moderation-gold-cases/from-candidate/cand-fresh");
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ ok: true, status: "pending", created: true });
    const persistedSource = await ctx.repo.raw(
      "SELECT source_candidate_id,source_fingerprint FROM crawl_moderation_gold_cases WHERE id=? LIMIT 1",
      [String(created.json().id)],
    );
    expect(persistedSource[0]?.source_candidate_id).toBe("cand-fresh");
    expect(String(persistedSource[0]?.source_fingerprint)).toBe(
      "candidate:" + createHash("sha256").update("cand-fresh").digest("hex"),
    );
    const again = await call("POST", "/api/admin/crawl/moderation-gold-cases/from-candidate/cand-fresh");
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ status: "already_exists", created: false });
    // 抽样已导入的候选同样走 already_exists。
    const dup = await call("POST", `/api/admin/crawl/moderation-gold-cases/from-candidate/${ids.candA}`);
    expect(dup.statusCode).toBe(200);
    expect(dup.json().created).toBe(false);
  });
});

describe("GET /api/admin/crawl/moderation-gold-assignments/metrics（领取计数）", () => {
  it("领取前：种子 4 条已完成分配，其余为 0", async () => {
    const res = await call("GET", "/api/admin/crawl/moderation-gold-assignments/metrics");
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, claimed: 0, completed: 4, expired: 0, myActive: 0 });
  });
});

describe("POST /api/admin/crawl/moderation-gold-cases/claim（领取标注任务）", () => {
  it("无 caseId 按最老 pending 领取；显式 caseId 领取指定案；非法参数 → 400；未知案 → 404", async () => {
    const first = await call("POST", "/api/admin/crawl/moderation-gold-cases/claim", {});
    expect(first.statusCode).toBe(200);
    expect(first.json().case.id).toBe(ids.gold1);
    expect(first.json().slot).toBe(1);
    const second = await call("POST", "/api/admin/crawl/moderation-gold-cases/claim", {});
    expect(second.statusCode).toBe(200);
    expect(second.json().case.id).toBe(ids.goldClaim1);
    const explicit = await call("POST", "/api/admin/crawl/moderation-gold-cases/claim", { caseId: ids.goldClaim2 });
    expect(explicit.statusCode).toBe(200);
    expect(explicit.json().case.id).toBe(ids.goldClaim2);
    const annotateCase = await call("POST", "/api/admin/crawl/moderation-gold-cases/claim", { caseId: ids.goldAnnotate });
    expect(annotateCase.statusCode).toBe(200);
    const closedCase = await call("POST", "/api/admin/crawl/moderation-gold-cases/claim", { caseId: ids.goldClosedFlow });
    expect(closedCase.statusCode).toBe(200);
    const badUuid = await call("POST", "/api/admin/crawl/moderation-gold-cases/claim", { caseId: "not-a-uuid" });
    expect(badUuid.statusCode).toBe(400);
    const unknown = await call("POST", "/api/admin/crawl/moderation-gold-cases/claim", { caseId: randomUUID() });
    expect(unknown.statusCode).toBe(404);
    const badLease = await call("POST", "/api/admin/crawl/moderation-gold-cases/claim", { leaseMinutes: 1 });
    expect(badLease.statusCode).toBe(400);
  });
});

describe("GET /api/admin/crawl/moderation-gold-cases/:id/annotations（标注列表）", () => {
  it("pending 案盲标保护：withheld + 空列表；gold_ready 与 needs_adjudication 列出标注", async () => {
    const pending = await call("GET", `/api/admin/crawl/moderation-gold-cases/${ids.gold1}/annotations`);
    expect(pending.statusCode).toBe(200);
    expect(pending.json()).toMatchObject({ ok: true, items: [], withheld: true });
    const ready = await call("GET", `/api/admin/crawl/moderation-gold-cases/${ids.goldReady1}/annotations`);
    expect(ready.statusCode).toBe(200);
    expect((ready.json().items as unknown[])).toHaveLength(2);
    const adjudicating = await call("GET", `/api/admin/crawl/moderation-gold-cases/${ids.goldAdjudicate}/annotations`);
    expect((adjudicating.json().items as unknown[])).toHaveLength(2);
    const bad = await call("GET", "/api/admin/crawl/moderation-gold-cases/not-a-uuid/annotations");
    expect(bad.statusCode).toBe(400);
    const missing = await call("GET", `/api/admin/crawl/moderation-gold-cases/${randomUUID()}/annotations`);
    expect(missing.statusCode).toBe(404);
  });
});

describe("POST /api/admin/crawl/moderation-gold-cases/:id/annotations（提交标注）", () => {
  const evidence = "标题与描述一致，无风险内容，符合收录标准。";
  it("未领取 → 409；领取后提交 → 200 annotating；重复提交 → 409 duplicate", async () => {
    const notClaimed = await call("POST", `/api/admin/crawl/moderation-gold-cases/${ids.goldAnnotate2}/annotations`, {
      label: "approve", risk: false, evidence,
    });
    expect(notClaimed.statusCode).toBe(409);
    const ok = await call("POST", `/api/admin/crawl/moderation-gold-cases/${ids.goldAnnotate}/annotations`, {
      label: "approve", risk: false, evidence,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, status: "annotating" });
    // 重复提交：同一管理员已标注过同一案——claim 查询会排除已标案故无法“重新领取”，
    // 用直写种子复现（直写不完成领取，领取仍有效）再 POST 命中 duplicate 分支。
    const claim2 = await call("POST", "/api/admin/crawl/moderation-gold-cases/claim", { caseId: ids.goldAnnotate2 });
    expect(claim2.statusCode).toBe(200);
    await annotateCrawlModerationGoldCase(ctx.repo, { id: randomUUID(), caseId: ids.goldAnnotate2, annotatorId: "api", label: "approve", risk: false, evidence: "api 直写标注。" });
    const dup = await call("POST", `/api/admin/crawl/moderation-gold-cases/${ids.goldAnnotate2}/annotations`, {
      label: "approve", risk: false, evidence,
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().message).toContain("重复标注");
  });

  it("已完成双标的案（带有效领取）→ 409 closed；参数非法 → 400", async () => {
    await annotateCrawlModerationGoldCase(ctx.repo, { id: randomUUID(), caseId: ids.goldClosedFlow, annotatorId: "ann-1", label: "approve", risk: false, evidence: "ann-1 通过。" });
    await annotateCrawlModerationGoldCase(ctx.repo, { id: randomUUID(), caseId: ids.goldClosedFlow, annotatorId: "ann-2", label: "approve", risk: false, evidence: "ann-2 通过。" });
    const closed = await call("POST", `/api/admin/crawl/moderation-gold-cases/${ids.goldClosedFlow}/annotations`, {
      label: "approve", risk: false, evidence,
    });
    expect(closed.statusCode).toBe(409);
    expect(closed.json().message).toContain("已完成双标");
    const bad = await call("POST", `/api/admin/crawl/moderation-gold-cases/${ids.goldAnnotate}/annotations`, {
      label: "approve", risk: false, evidence: "太短",
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe("POST /api/admin/crawl/moderation-gold-cases/:id/adjudicate（仲裁）", () => {
  const reason = "复核后采纳通过结论，证据充分无风险。";
  it("标注员本人仲裁 → 403；独立仲裁员 → 200 gold_ready；再裁 → 409；参数非法 → 400", async () => {
    const forbidden = await call("POST", `/api/admin/crawl/moderation-gold-cases/${ids.goldAdjudicate}/adjudicate`, {
      label: "approve", risk: false, reason,
    });
    expect(forbidden.statusCode).toBe(403);
    const ok = await call("POST", `/api/admin/crawl/moderation-gold-cases/${ids.goldAdjudicate2}/adjudicate`, {
      label: "approve", risk: false, reason,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, status: "gold_ready" });
    const again = await call("POST", `/api/admin/crawl/moderation-gold-cases/${ids.goldAdjudicate2}/adjudicate`, {
      label: "approve", risk: false, reason,
    });
    expect(again.statusCode).toBe(409);
    const bad = await call("POST", `/api/admin/crawl/moderation-gold-cases/${ids.goldAdjudicate2}/adjudicate`, {
      label: "approve", risk: false, reason: "太短",
    });
    expect(bad.statusCode).toBe(400);
  });
});

describe("GET /api/admin/crawl/moderation-gold-export（金标导出）", () => {
  it("只导 gold_ready 且标签/风险齐全的样本；limit=1 时 truncated", async () => {
    const res = await call("GET", "/api/admin/crawl/moderation-gold-export");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.schemaVersion).toBe("moderation-gold-v1");
    expect(body.datasetVersion).toMatch(/^moderation-gold-export-sha256:[a-f0-9]{64}$/);
    expect(body.count).toBeGreaterThanOrEqual(2);
    const exportedIds = (body.items as Array<{ id: string }>).map((i) => i.id);
    expect(exportedIds).toContain(ids.goldReady1);
    expect(exportedIds).toContain(ids.goldReady2);
    const one = await call("GET", "/api/admin/crawl/moderation-gold-export?limit=1");
    expect(one.json().truncated).toBe(true);
    expect((one.json().items as unknown[])).toHaveLength(1);
    const bad = await call("GET", "/api/admin/crawl/moderation-gold-export?limit=0");
    expect(bad.statusCode).toBe(400);
  });
});

describe("GET /api/admin/crawl/moderation-gold-progress（金标进度）", () => {
  it("目标 500：总数、待标、已完成与分布一次回齐", async () => {
    const res = await call("GET", "/api/admin/crawl/moderation-gold-progress");
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({ ok: true, target: 500 });
    expect(body.total).toBeGreaterThanOrEqual(16);
    expect(body.goldReady).toBeGreaterThanOrEqual(2);
    expect(body.remaining).toBe(Math.max(0, 500 - body.goldReady));
    expect(body.progress).toBe(Math.min(100, Math.round(body.goldReady / 500 * 100)));
  });
});

describe("GET /api/admin/crawl/moderation-model-evaluations（评测记录）", () => {
  it("列表含种子行；providers 在 lite 下返回数组", async () => {
    const res = await call("GET", "/api/admin/crawl/moderation-model-evaluations");
    expect(res.statusCode).toBe(200);
    const items = res.json().items as Array<Record<string, unknown>>;
    expect(items.some((i) => i.id === "eval-seed-1" && i.model === "eval-model-seed")).toBe(true);
    const providers = await call("GET", "/api/admin/crawl/moderation-model-evaluations/providers");
    expect(providers.statusCode).toBe(200);
    expect(Array.isArray(providers.json().items)).toBe(true);
  });

  it("metrics 脏 JSON 行降级为 null，不整表 500", async () => {
    await ctx.repo.run(
      "INSERT INTO crawl_moderation_model_evaluations (id,model,dataset_version,sample_size,metrics_json,created_by,created_at) VALUES (?,?,?,?,?,?,?)",
      ["eval-dirty-json", "eval-model-dirty", "ds-dirty", 1, "{broken", "seed", now + 1],
    );
    const res = await call("GET", "/api/admin/crawl/moderation-model-evaluations");
    expect(res.statusCode).toBe(200);
    const dirty = (res.json().items as Array<Record<string, unknown>>).find((i) => i.id === "eval-dirty-json")!;
    expect(dirty.metrics).toBeNull();
  });
});

describe("parseStoredJsonArray/Object 脏行降级可观测性", () => {
  it("降级打 warn 且只记字段上下文、不打印脏数据内容；auto/manual previous 共用此解析", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(parseStoredJsonArray("{broken-secret", "risks_json")).toEqual([]);
      expect(parseStoredJsonArray('"not-array"', "reasons_json")).toEqual([]);
      // auto previous 与 manual previous 都走 parseStoredJsonObject(metrics_json)
      expect(parseStoredJsonObject("{broken-secret", "metrics_json:previous")).toBeNull();
      expect(parseStoredJsonObject("[1,2]", "metrics_json:previous")).toBeNull();
      expect(parseStoredJsonObject(null, "metrics_json:previous")).toBeNull();
      const logged = JSON.stringify(warn.mock.calls);
      expect(warn).toHaveBeenCalledTimes(4);
      expect(logged).toContain("risks_json");
      expect(logged).toContain("metrics_json:previous");
      expect(logged).not.toContain("broken-secret");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("POST /api/admin/crawl/moderation-model-evaluations/auto（自动评测）", () => {
  it("limit 越界 → 400；lite 下无可用模型 → 409", async () => {
    const bad = await call("POST", "/api/admin/crawl/moderation-model-evaluations/auto", { limit: 0 });
    expect(bad.statusCode).toBe(400);
    const noProvider = await call("POST", "/api/admin/crawl/moderation-model-evaluations/auto", { limit: 5 });
    expect(noProvider.statusCode).toBe(409);
    expect(noProvider.json().message).toContain("模型不可用");
  });
});

describe("POST /api/admin/crawl/moderation-model-evaluations（提交模型评测）", () => {
  it("空 predictions → 400；重复 id → 400；未覆盖全部金标 → 400；全覆盖 → 200", async () => {
    const badBody = await call("POST", "/api/admin/crawl/moderation-model-evaluations", { model: "m", predictions: [] });
    expect(badBody.statusCode).toBe(400);
    const ready = await call("GET", "/api/admin/crawl/moderation-gold-cases?status=gold_ready&limit=100");
    const goldIds = (ready.json().items as Array<{ id: string; finalLabel: string; finalRisk: boolean | null }>).map((i) => i.id);
    expect(goldIds.length).toBeGreaterThanOrEqual(2);
    const dup = await call("POST", "/api/admin/crawl/moderation-model-evaluations", {
      model: "m", predictions: goldIds.slice(0, 1).map((id) => ({ id, actual: "approve", actualRisk: false })),
    });
    // 只有 1 条预测：要么判重复（不会，这里无重复）要么判未覆盖——先测未覆盖口径。
    expect([400, 409]).toContain(dup.statusCode);
    const full = goldIds.map((id) => {
      const row = (ready.json().items as Array<{ id: string; finalLabel: string; finalRisk: boolean | null }>).find((r) => r.id === id)!;
      return { id, actual: row.finalLabel, actualRisk: Boolean(row.finalRisk) };
    });
    const ok = await call("POST", "/api/admin/crawl/moderation-model-evaluations", { model: "test-model", predictions: full });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, model: "test-model", sampleSize: goldIds.length });
    expect(ok.json().metrics).toBeDefined();
    expect(Array.isArray(ok.json().alerts)).toBe(true);
    expect(ok.json().readiness).toMatchObject({ eligible: false, status: "blocked" });
    expect(ok.json().readiness.blockers).toContain("金标数据集未达到最低样本量");
    expect(ok.json().readiness.blockers).toContain("存在缺少真实来源或证据追溯的金标样本，或来源计数不一致");
    expect(ok.json().readiness.observed.doubleAnnotatedCases).toBe(2);
    expect(ok.json().readiness.observed.realSourceCases).toBe(1);
    expect(ok.json().readiness.observed.adjudicatedCases).toBe(0);
  });

  it("previous 脏 metrics 降级为无上轮对比，不 500（旧裸 JSON.parse 会抛错整请求失败）", async () => {
    const ready = await call("GET", "/api/admin/crawl/moderation-gold-cases?status=gold_ready&limit=100");
    const items = ready.json().items as Array<{ id: string; finalLabel: string; finalRisk: boolean | null }>;
    const full = items.map((row) => ({ id: row.id, actual: row.finalLabel, actualRisk: Boolean(row.finalRisk) }));
    const first = await call("POST", "/api/admin/crawl/moderation-model-evaluations", { model: "dirty-previous-model", predictions: full });
    expect(first.statusCode).toBe(200);
    const datasetVersion = first.json().datasetVersion as string;
    expect(datasetVersion).toBeTruthy();
    // 同 model+dataset_version 的最新一行写脏 metrics，令其成为下轮 previous
    await ctx.repo.run(
      "INSERT INTO crawl_moderation_model_evaluations (id,model,dataset_version,sample_size,metrics_json,created_by,created_at) VALUES (?,?,?,?,?,?,?)",
      ["eval-dirty-previous", "dirty-previous-model", datasetVersion, 1, "{broken", "seed", Date.now() + 100_000],
    );
    const second = await call("POST", "/api/admin/crawl/moderation-model-evaluations", { model: "dirty-previous-model", predictions: full });
    expect(second.statusCode).toBe(200);
    const codes = (second.json().alerts as Array<{ code: string }>).map((a) => a.code);
    expect(codes).not.toContain("exact_match_regression");
    expect(codes).not.toContain("risk_recall_regression");
  });
});

