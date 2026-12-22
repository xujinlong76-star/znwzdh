/**
 * 投稿回执闭环（P1）：提交后拿到回执编号，凭回执可查审核状态。
 *
 * 覆盖：
 *  1. POST /api/submissions 成功响应带 receipt（number/siteId/status/submittedAt）；
 *  2. GET /api/submissions/receipt/:siteId 无身份可查 pending，审核后同步 approved+原因；
 *  3. 未知编号 404；非投稿站点不外泄（404）。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

vi.mock("../src/llm-config.ts", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../src/llm-config.ts")>();
  return {
    ...orig,
    resolveLlm: vi.fn(async () => ({
      provider: { apiKey: "", model: "test-model", baseUrl: "", provider: "openai" },
      fallbacks: [],
      source: "test",
    })),
  };
});

import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { hashToken } from "../src/auth.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-receipt-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "receipt.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
    identitySecret: "test-secret",
    identitySignatureStrict: false,
  });
  ctx = await createContext(config);
  app = await buildServer(ctx);
  await app.ready();
  await ctx.repo.createCategory({ id: "cat-ai", title: "AI 工具" });
  await ctx.repo.createApiToken({ name: "receipt-admin", tokenHash: hashToken("receipt-admin-token"), scopes: "admin" });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("投稿回执：提交得编号，凭编号查状态", () => {
  it("POST 成功带 receipt，GET receipt 查 pending，审核通过后同步 approved", async () => {
    const post = await app.inject({
      method: "POST",
      url: "/api/submissions",
      payload: { title: "Receipt Tool", url: "https://receipt-tool.example/", description: "回执测试", categoryId: "cat-ai" },
    });
    expect(post.statusCode).toBe(201);
    const body = post.json();
    expect(body.receipt).toBeTruthy();
    expect(body.receipt.siteId).toBe(body.siteId);
    expect(typeof body.receipt.number).toBe("number");
    expect(body.receipt.number).toBeGreaterThan(0);
    expect(body.receipt.status).toBe("pending");
    expect(body.receipt.submittedAt).toBeGreaterThan(0);

    const pending = await app.inject({ method: "GET", url: `/api/submissions/receipt/${body.siteId}` });
    expect(pending.statusCode).toBe(200);
    const p = pending.json();
    expect(p.ok).toBe(true);
    expect(p.receipt.number).toBe(body.receipt.number);
    expect(p.receipt.status).toBe("pending");
    expect(p.receipt.title).toBe("Receipt Tool");
    expect(p.receipt.reviewedAt).toBeNull();

    const patch = await app.inject({
      method: "PATCH",
      url: `/api/submissions/${body.siteId}`,
      headers: { authorization: "Bearer receipt-admin-token" },
      payload: { action: "approve" },
    });
    expect(patch.statusCode).toBe(200);

    const approved = await app.inject({ method: "GET", url: `/api/submissions/receipt/${body.siteId}` });
    expect(approved.statusCode).toBe(200);
    const a = approved.json();
    expect(a.receipt.status).toBe("approved");
    expect(a.receipt.reason).toContain("已通过");
    expect(a.receipt.reviewedAt).toBeGreaterThan(0);
  });

  it("未知编号 404，非投稿站点 404 不外泄", async () => {
    const unknown = await app.inject({ method: "GET", url: "/api/submissions/receipt/no-such-id" });
    expect(unknown.statusCode).toBe(404);

    const plain = await ctx.repo.createSite({
      url: "https://plain-site.example/",
      title: "Plain",
      categoryId: "cat-ai",
      status: "active",
      source: "seed",
    });
    const res = await app.inject({ method: "GET", url: `/api/submissions/receipt/${plain.id}` });
    expect(res.statusCode).toBe(404);
  });
});
