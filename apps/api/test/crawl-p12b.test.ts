/**
 * P1-2 线B 验收：候选入站 + 金标 claim + 评测入口 + crawl_moderate shadow。
 *
 * 证伪基线（修复前现行为即红例）：
 *  1. review approve 后 sites 无新行、候选 site_id 为 NULL（运营点了也无站入库）；
 *  2. claim 端点不存在（404），annotations 恒 409 not_claimed；
 *  3. moderation-evaluate 端点不存在，model_evaluations 零写入；
 *  4. crawl_moderate kind 不存在，AI 决策账本无 ai 行。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { hashToken } from "../src/auth.ts";
import { upsertSiteDiscoveryCandidate, getSiteDiscoveryCandidate } from "@navhub/store";
import {
  CrawlModerationEvaluateResponse,
  CrawlModerationGoldClaimResponse,
  CrawlModerationRunResponse,
} from "@navhub/core";

// 动态导入：守卫证伪时（实现被 stash 回基线）行为级红例仍可逐条呈现，
// 不被模块缺失的整文件导入失败掩盖。
async function loadRunCrawlModeration() {
  const mod = await import("../src/crawl-moderation-run.ts");
  return mod.runCrawlModeration;
}

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
const auth: Record<string, { authorization: string }> = {};

/** 模型桩：本地 HTTP 服务（同 ai-plugin-auditor 测试模式；fetchImpl 桩过不了 SSRF 的 DNS 检查），按请求内容返回确定性审核 JSON。 */
let stub: Server;
let stubUrl: string;
function startStub(): Promise<number> {
  return new Promise((resolve) => {
    stub = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c as Buffer));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { messages?: Array<{ content?: string }> };
        const userText = String(body.messages?.[1]?.content ?? "");
        const risky = userText.includes("诈骗") || userText.includes("scam-example");
        const content = JSON.stringify(risky
          ? { confidence: 0.99, qualityScore: 20, category: null, tags: [], risks: ["scam"], reasons: ["存在诈骗线索"], evidence: ["页面自称高收益"] }
          : { confidence: 0.96, qualityScore: 88, category: null, tags: ["工具"], risks: ["none"], reasons: ["内容真实有价值"], evidence: ["标题与正文一致"] });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          model: "stub-model",
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 100, completion_tokens: 40 },
        }));
      });
    });
    stub.listen(0, "127.0.0.1", () => resolve((stub.address() as AddressInfo).port));
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-p12b-"));
  const port = await startStub();
  stubUrl = `http://127.0.0.1:${port}/v1`;
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
    llm: { baseUrl: stubUrl, apiKey: "test-key", model: "stub-model", timeoutMs: 5000, allowPrivateNetwork: true },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
  for (const name of ["annotator-a", "annotator-b", "annotator-c", "operator"]) {
    const raw = randomBytes(32).toString("base64url");
    await ctx.repo.createApiToken({ name, tokenHash: hashToken(raw), scopes: "admin" });
    auth[name] = { authorization: "Bearer " + raw };
  }
  await ctx.repo.createCategory({ id: "cat-tools", title: "实用工具" });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  await new Promise((r) => stub.close(() => r(undefined)));
  rmSync(dir, { recursive: true, force: true });
});

function call(method: "GET" | "POST" | "PUT", url: string, who = "operator", payload?: Record<string, unknown>) {
  return app.inject({ method, url, payload, headers: auth[who] });
}

async function seedCandidate(over: Record<string, unknown> = {}) {
  const id = randomUUID();
  const url = String(over.url ?? `https://cand-${id.slice(0, 8)}.example.com/page`);
  const c = await upsertSiteDiscoveryCandidate(ctx.repo, {
    id, url, canonicalUrl: url, title: "候选站", description: "一个候选站点",
    source: "sitemap", tags: ["工具"], evidence: { tokenCount: 500 }, ...over,
  } as Parameters<typeof upsertSiteDiscoveryCandidate>[1]);
  return c;
}

describe("候选 review approve 同事务入站", () => {
  it("approve 后站点库可查且候选 siteId 回写（红例：旧行为无站）", async () => {
    const cand = await seedCandidate({ categoryId: "cat-tools" });
    const res = await call("POST", `/api/admin/crawl/candidates/${cand.id}/review`, "operator", { decision: "approve" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.siteCreated).toBe(true);
    expect(body.siteStatus).toBe("active");
    const site = await ctx.repo.findSiteByUrl(cand.url);
    expect(site).not.toBeNull();
    expect(site!.id).toBe(body.siteId);
    expect(site!.status).toBe("active");
    expect(site!.categoryId).toBe("cat-tools");
    const after = await getSiteDiscoveryCandidate(ctx.repo, cand.id);
    expect(after!.status).toBe("approved");
    expect(after!.siteId).toBe(site!.id);
  });

  it("重复候选关联既有站不重复建站（www 变体）", async () => {
    const existing = await ctx.repo.createSite({ url: "https://dup.example.com/", title: "既有站", categoryId: "cat-tools" });
    const before = (await ctx.repo.raw("SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL"))[0]!.n;
    const cand = await seedCandidate({ url: "https://www.dup.example.com/?utm_source=x" });
    const res = await call("POST", `/api/admin/crawl/candidates/${cand.id}/review`, "operator", { decision: "approve" });
    expect(res.statusCode).toBe(200);
    expect(res.json().siteCreated).toBe(false);
    expect(res.json().siteId).toBe(existing.id);
    const after = (await ctx.repo.raw("SELECT COUNT(*) AS n FROM sites WHERE deleted_at IS NULL"))[0]!.n;
    expect(Number(after)).toBe(Number(before));
    expect((await getSiteDiscoveryCandidate(ctx.repo, cand.id))!.siteId).toBe(existing.id);
  });

  it("无分类候选 pending 入站（未分类类目），不进 active", async () => {
    const cand = await seedCandidate({ categoryId: null });
    const res = await call("POST", `/api/admin/crawl/candidates/${cand.id}/review`, "operator", { decision: "approve" });
    expect(res.statusCode).toBe(200);
    expect(res.json().siteStatus).toBe("pending");
    const site = await ctx.repo.getSite(res.json().siteId);
    expect(site!.status).toBe("pending");
  });

  it("无效 URL approve 被拒且候选保持 pending、无半成品站（事务回滚）", async () => {
    const cand = await seedCandidate({ url: "ftp://bad.example.com/file" });
    const res = await call("POST", `/api/admin/crawl/candidates/${cand.id}/review`, "operator", { decision: "approve" });
    expect(res.statusCode).toBe(422);
    expect((await getSiteDiscoveryCandidate(ctx.repo, cand.id))!.status).toBe("pending");
    expect(await ctx.repo.findSiteByUrl("ftp://bad.example.com/file")).toBeNull();
  });

  it("reject 路径不变：不建站、siteId 为空", async () => {
    const cand = await seedCandidate();
    const res = await call("POST", `/api/admin/crawl/candidates/${cand.id}/review`, "operator", { decision: "reject", reason: "内容不符" });
    expect(res.statusCode).toBe(200);
    const after = await getSiteDiscoveryCandidate(ctx.repo, cand.id);
    expect(after!.status).toBe("rejected");
    expect(after!.siteId).toBeNull();
    expect(await ctx.repo.findSiteByUrl(cand.url)).toBeNull();
  });
});

describe("金标 claim 与双标流程", () => {
  let caseId: string;
  it("建样本后未领取标注恒 409；claim 后可标（红例：旧行为 claim 404）", async () => {
    const created = await call("POST", "/api/admin/crawl/moderation-gold-cases", "operator", {
      sourceFingerprint: "b".repeat(64), title: "金标样本一", category: "实用工具", sanitizedExcerpt: "脱敏正文片段",
    });
    expect(created.statusCode).toBe(201);
    caseId = created.json().id;
    const noClaim = await call("POST", `/api/admin/crawl/moderation-gold-cases/${caseId}/annotations`, "annotator-a",
      { label: "approve", risk: false, evidence: "未领取不应能标注的证据文本" });
    expect(noClaim.statusCode).toBe(409);
    const claim = await call("POST", `/api/admin/crawl/moderation-gold-cases/${caseId}/claim`, "annotator-a", {});
    expect(claim.statusCode).toBe(200);
    const claimParsed = CrawlModerationGoldClaimResponse.safeParse(claim.json());
    expect(claimParsed.success, claimParsed.success ? "" : JSON.stringify(claimParsed.error.issues)).toBe(true);
    expect(claim.json().assignment.slot).toBe(1);
    expect(claim.json().assignment.leaseExpiresAt).toBeGreaterThan(Date.now());
    const ann = await call("POST", `/api/admin/crawl/moderation-gold-cases/${caseId}/annotations`, "annotator-a",
      { label: "approve", risk: false, evidence: "内容真实有价值，建议收录" });
    expect(ann.statusCode).toBe(200);
    expect(ann.json().status).toBe("annotating");
    // 盲标：第二位提交前 annotations withheld
    const blind = await call("GET", `/api/admin/crawl/moderation-gold-cases/${caseId}/annotations`, "annotator-b");
    expect(blind.json().withheld).toBe(true);
    // 同人重复标注 409
    const dup = await call("POST", `/api/admin/crawl/moderation-gold-cases/${caseId}/annotations`, "annotator-a",
      { label: "approve", risk: false, evidence: "重复标注应当被拒绝处理" });
    expect(dup.statusCode).toBe(409);
  });

  it("第二人 claim slot2、双标不一致进仲裁、第三人仲裁到 gold_ready", async () => {
    const claimB = await call("POST", `/api/admin/crawl/moderation-gold-cases/${caseId}/claim`, "annotator-b", {});
    expect(claimB.statusCode).toBe(200);
    expect(claimB.json().assignment.slot).toBe(2);
    const claimC = await call("POST", `/api/admin/crawl/moderation-gold-cases/${caseId}/claim`, "annotator-c", {});
    expect(claimC.statusCode).toBe(409);
    const annB = await call("POST", `/api/admin/crawl/moderation-gold-cases/${caseId}/annotations`, "annotator-b",
      { label: "reject", risk: true, evidence: "发现明显的诈骗风险线索" });
    expect(annB.json().status).toBe("needs_adjudication");
    const adjByAnnotator = await call("POST", `/api/admin/crawl/moderation-gold-cases/${caseId}/adjudicate`, "annotator-a",
      { label: "reject", risk: true, reason: "标注员不得自行裁决本样本" });
    expect(adjByAnnotator.statusCode).toBe(403);
    const adj = await call("POST", `/api/admin/crawl/moderation-gold-cases/${caseId}/adjudicate`, "annotator-c",
      { label: "reject", risk: true, reason: "复核证据支持风险判定" });
    expect(adj.statusCode).toBe(200);
    expect(adj.json().status).toBe("gold_ready");
  });

  it("lease 过期后他人可重领", async () => {
    const created = await call("POST", "/api/admin/crawl/moderation-gold-cases", "operator", {
      sourceFingerprint: "c".repeat(64), title: "金标样本二",
    });
    const id2 = created.json().id;
    await call("POST", `/api/admin/crawl/moderation-gold-cases/${id2}/claim`, "annotator-a", {});
    await ctx.repo.run("UPDATE crawl_moderation_gold_assignments SET lease_expires_at=? WHERE case_id=?", [Date.now() - 1000, id2]);
    const reclaim = await call("POST", `/api/admin/crawl/moderation-gold-cases/${id2}/claim`, "annotator-b", {});
    expect(reclaim.statusCode).toBe(200);
    expect(reclaim.json().assignment.slot).toBe(1);
  });
});

describe("金标写入与审计原子性", () => {
  it("标注审计失败时回滚标注与 assignment 完成状态", async () => {
    const created = await call("POST", "/api/admin/crawl/moderation-gold-cases", "operator", {
      sourceFingerprint: "d".repeat(64), title: "审计回滚样本", sanitizedExcerpt: "用于验证严格审计失败时事务回滚",
    });
    expect(created.statusCode).toBe(201);
    const id = String(created.json().id);
    expect((await call("POST", `/api/admin/crawl/moderation-gold-cases/${id}/claim`, "annotator-a", {})).statusCode).toBe(200);

    const original = ctx.repo.auditStrict.bind(ctx.repo);
    ctx.repo.auditStrict = async () => { throw new Error("audit unavailable"); };
    let failed;
    try {
      failed = await call("POST", `/api/admin/crawl/moderation-gold-cases/${id}/annotations`, "annotator-a",
        { label: "approve", risk: false, evidence: "审计写入失败必须回滚标注状态" });
    } finally {
      ctx.repo.auditStrict = original;
    }
    expect(failed!.statusCode).toBe(500);
    const annotations = await ctx.repo.raw("SELECT id FROM crawl_moderation_gold_annotations WHERE case_id=?", [id]);
    const assignment = await ctx.repo.raw("SELECT status FROM crawl_moderation_gold_assignments WHERE case_id=? AND annotator_id='annotator-a'", [id]);
    const goldCase = await ctx.repo.raw("SELECT status FROM crawl_moderation_gold_cases WHERE id=?", [id]);
    expect(annotations).toHaveLength(0);
    expect(assignment[0]?.status).toBe("claimed");
    expect(goldCase[0]?.status).toBe("pending");
  });

  it("仲裁审计失败时回滚 gold_ready 状态", async () => {
    const created = await call("POST", "/api/admin/crawl/moderation-gold-cases", "operator", {
      sourceFingerprint: "e".repeat(64), title: "仲裁审计回滚样本",
    });
    const id = String(created.json().id);
    for (const who of ["annotator-a", "annotator-b"]) {
      expect((await call("POST", `/api/admin/crawl/moderation-gold-cases/${id}/claim`, who, {})).statusCode).toBe(200);
      const result = await call("POST", `/api/admin/crawl/moderation-gold-cases/${id}/annotations`, who,
        { label: who === "annotator-a" ? "approve" : "reject", risk: who === "annotator-a", evidence: "独立标注证据足以触发仲裁流程" });
      expect(result.statusCode).toBe(200);
    }
    const original = ctx.repo.auditStrict.bind(ctx.repo);
    ctx.repo.auditStrict = async () => { throw new Error("audit unavailable"); };
    let failed;
    try {
      failed = await call("POST", `/api/admin/crawl/moderation-gold-cases/${id}/adjudicate`, "annotator-c",
        { label: "reject", risk: true, reason: "仲裁审计失败时不应提交最终标签" });
    } finally {
      ctx.repo.auditStrict = original;
    }
    expect(failed!.statusCode).toBe(500);
    const row = await ctx.repo.raw("SELECT status,final_label FROM crawl_moderation_gold_cases WHERE id=?", [id]);
    expect(row[0]?.status).toBe("needs_adjudication");
    expect(row[0]?.final_label).toBeNull();
  });
});

describe("评测入口与 crawl_moderate shadow", () => {
  it("evaluate 跑通并落 model_evaluations 行", async () => {
    const res = await call("POST", "/api/admin/crawl/moderation-evaluate", "operator", { limit: 20 });
    expect(res.statusCode).toBe(200);
    const evalParsed = CrawlModerationEvaluateResponse.safeParse(res.json());
    expect(evalParsed.success, evalParsed.success ? "" : JSON.stringify(evalParsed.error.issues)).toBe(true);
    expect(res.json().sampleSize).toBeGreaterThanOrEqual(1);
    const rows = await ctx.repo.raw("SELECT * FROM crawl_moderation_model_evaluations");
    expect(rows.length).toBeGreaterThanOrEqual(1);
    const metrics = JSON.parse(String(rows[0]!.metrics_json)) as Record<string, unknown>;
    expect(metrics.sampleSize).toBe(res.json().sampleSize);
  });

  it("moderation-run 审计失败时回滚新任务入队", async () => {
    const original = ctx.repo.auditStrict.bind(ctx.repo);
    ctx.repo.auditStrict = async () => { throw new Error("audit unavailable"); };
    let failed;
    try {
      failed = await call("POST", "/api/admin/crawl/moderation-run", "operator", {});
    } finally {
      ctx.repo.auditStrict = original;
    }
    expect(failed!.statusCode).toBe(500);
    const jobs = await ctx.repo.raw("SELECT id FROM jobs WHERE kind='crawl_moderate'");
    expect(jobs).toHaveLength(0);
  });

  it("moderation-run 入队 crawl_moderate 并回 202 回执", async () => {
    const res = await call("POST", "/api/admin/crawl/moderation-run", "operator", {});
    expect(res.statusCode).toBe(202);
    const parsed = CrawlModerationRunResponse.safeParse(res.json());
    expect(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues)).toBe(true);
    // queued 与 jobId 必须同口径：新入队有 id，已有在途任务时为 null
    expect(res.json().queued).toBe(res.json().jobId !== null);
    const jobs = await ctx.repo.raw("SELECT id FROM jobs WHERE kind='crawl_moderate'");
    expect(jobs.length).toBeGreaterThanOrEqual(1);
  });

  it("shadow：policy 启用后写 ai 决策行与 evidence，候选状态不变", async () => {
    const cand = await seedCandidate({ url: "https://scam-example.com/landing", title: "高收益诈骗站" });
    const put = await call("PUT", "/api/admin/crawl-moderation/policy", "operator", {
      enabled: true, mode: "shadow", autoApproveConfidence: 0.93, rejectConfidence: 0.97,
      minQualityScore: 70, maxExcerptChars: 6000, maxAiReviewsPerRun: 5, requireHttps: false,
    });
    expect(put.statusCode).toBe(200);
    const runCrawlModeration = await loadRunCrawlModeration();
    const summary = await runCrawlModeration(ctx);
    expect(summary.reviewed).toBeGreaterThanOrEqual(1);
    const decisions = await ctx.repo.raw(
      "SELECT * FROM crawl_ai_moderation_decisions WHERE candidate_id=? AND decision_source='ai'", [cand.id]);
    expect(decisions.length).toBe(1);
    expect(String(decisions[0]!.mode)).toBe("shadow");
    expect(String(decisions[0]!.status)).toBe("completed");
    expect(String(decisions[0]!.verdict)).toBe("reject");
    const after = await getSiteDiscoveryCandidate(ctx.repo, cand.id);
    expect(after!.status).toBe("pending"); // shadow 永不单独放行/拒绝入站
    const ai = (after!.evidence as Record<string, unknown>).aiModeration as Record<string, unknown>;
    expect(ai.mode).toBe("shadow");
    expect(ai.verdict).toBe("reject");
    // 幂等：已完成 ai 审核的候选不重复审
    const again = await runCrawlModeration(ctx);
    expect(again.reviewed).toBe(0);
  });

  it("policy 关闭时 crawl_moderate 不写任何 ai 行", async () => {
    await call("PUT", "/api/admin/crawl-moderation/policy", "operator", {
      enabled: false, mode: "shadow", autoApproveConfidence: 0.93, rejectConfidence: 0.97,
      minQualityScore: 70, maxExcerptChars: 6000, maxAiReviewsPerRun: 5, requireHttps: false,
    });
    const cand = await seedCandidate();
    const runCrawlModeration = await loadRunCrawlModeration();
    const summary = await runCrawlModeration(ctx);
    expect(summary.reviewed).toBe(0);
    const decisions = await ctx.repo.raw(
      "SELECT * FROM crawl_ai_moderation_decisions WHERE candidate_id=? AND decision_source='ai'", [cand.id]);
    expect(decisions.length).toBe(0);
  });
});
