/**
 * 投稿闭环 A+B 守卫（2026-12-24，156 派单包 §5 四条先红点）。
 * 旧代码下必红：
 *  1. PATCH reject 无 reasonCode 现 200（期望 400）；带码后回执含码+中文 label，
 *     内部备注不外发；approve 后 reasonCode=null、detailPath 指向 /site/{slug}。
 *  2. archived 投稿同 URL 重投现 409（期望 201 同 siteId 复活、回执 pending、
 *     管理员第二轮通知）；pending 同 URL 409 带原 receiptNumber 且队列仍 1 单；
 *     active 同 URL 409 带 detailPath；普通 archived 站同 URL 409 不复活不泄露。
 *  3. pending 队列严格 createdAt 升序（FIFO），不被 popularity 倒序截断/重排。
 * 迁移守卫在 packages/store/test/submission-reason-code-migration.test.ts。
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
const admin = { authorization: "Bearer loop-admin-token" };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-loop-a-"));
  const config = loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "loop.db"),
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
  await ctx.repo.createCategory({ id: "cat-loop", title: "工具" });
  await ctx.repo.createApiToken({ name: "loop-admin", tokenHash: hashToken("loop-admin-token"), scopes: "admin" });
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

let ipSeq = 0;
async function submit(title: string, url: string) {
  // 每投独立 IP：投稿限流 5/小时/身份+IP，守卫多投不得互相 429
  return app.inject({
    method: "POST",
    url: "/api/submissions",
    remoteAddress: `10.162.0.${++ipSeq}`,
    payload: { title, url, description: `${title} 简介`, categoryId: "cat-loop" },
  });
}

async function receipt(siteId: string) {
  const res = await app.inject({ method: "GET", url: `/api/submissions/receipt/${siteId}` });
  expect(res.statusCode).toBe(200);
  return res.json().receipt;
}

async function adminPendingCount(): Promise<number> {
  const rows = await ctx.repo.raw(
    "SELECT COUNT(*) AS c FROM notification_outbox WHERE identity = ? AND kind = 'submission_pending'",
    ["$navhub:administrators"],
  );
  return Number((rows[0] as { c: unknown }).c);
}

describe("投稿闭环 A+B 守卫", () => {
  it("守卫1：reject 无码 400；带码回执含码+label 且备注不外发；approve 码为 null 且带 detailPath", async () => {
    const post = await submit("Loop One", "https://loop-one.example/");
    expect(post.statusCode).toBe(201);
    const siteId = post.json().siteId as string;

    const noCode = await app.inject({
      method: "PATCH", url: `/api/submissions/${siteId}`, headers: admin,
      payload: { action: "reject", reason: "内部备注XYZ" },
    });
    expect(noCode.statusCode).toBe(400);
    expect((await receipt(siteId)).status).toBe("pending");

    const badCode = await app.inject({
      method: "PATCH", url: `/api/submissions/${siteId}`, headers: admin,
      payload: { action: "reject", reasonCode: "not_a_code" },
    });
    expect(badCode.statusCode).toBe(400);

    const rejected = await app.inject({
      method: "PATCH", url: `/api/submissions/${siteId}`, headers: admin,
      payload: { action: "reject", reasonCode: "low_quality", reason: "内部备注XYZ" },
    });
    expect(rejected.statusCode).toBe(200);
    const r1 = await receipt(siteId);
    expect(r1.status).toBe("rejected");
    expect(r1.reasonCode).toBe("low_quality");
    expect(typeof r1.reasonCodeLabel).toBe("string");
    expect(r1.reasonCodeLabel.length).toBeGreaterThan(0);
    expect(JSON.stringify(r1)).not.toContain("内部备注XYZ");
    expect(r1.detailPath ?? null).toBeNull();

    const approved = await app.inject({
      method: "PATCH", url: `/api/submissions/${siteId}`, headers: admin,
      payload: { action: "approve" },
    });
    expect(approved.statusCode).toBe(200);
    const r2 = await receipt(siteId);
    expect(r2.status).toBe("approved");
    expect(r2.reasonCode ?? null).toBeNull();
    expect(r2.reasonCodeLabel ?? null).toBeNull();
    expect(typeof r2.detailPath).toBe("string");
    expect(r2.detailPath).toMatch(/^\/site\/.+/);
  });

  it("守卫2：三路分流——pending 回原号、active 带 detailPath、archived 复活同 siteId、普通 archived 不复活", async () => {
    const post = await submit("Loop Two", "https://loop-two.example/");
    expect(post.statusCode).toBe(201);
    const siteId = post.json().siteId as string;
    const number = post.json().receipt.number as number;
    const noticesBefore = await adminPendingCount();

    // pending 同 URL：409 + 原回执号，不建新单
    const dupPending = await submit("Loop Two Again", "https://loop-two.example/");
    expect(dupPending.statusCode).toBe(409);
    expect(dupPending.json().siteId).toBe(siteId);
    expect(dupPending.json().receiptNumber).toBe(number);
    expect(dupPending.json().status).toBe("pending");

    // 驳回后重投：201 同 siteId 复活，回执 pending，管理员第二轮通知
    const rejected = await app.inject({
      method: "PATCH", url: `/api/submissions/${siteId}`, headers: admin,
      payload: { action: "reject", reasonCode: "needs_info", reason: "缺简介" },
    });
    expect(rejected.statusCode).toBe(200);
    const resubmit = await submit("Loop Two V2", "https://loop-two.example/");
    expect(resubmit.statusCode).toBe(201);
    expect(resubmit.json().siteId).toBe(siteId);
    expect(resubmit.json().receipt.number).toBe(number);
    const r = await receipt(siteId);
    expect(r.status).toBe("pending");
    expect(r.title).toBe("Loop Two V2");
    expect(r.reasonCode ?? null).toBeNull();
    expect(await adminPendingCount()).toBe(noticesBefore + 1);

    // 通过后同 URL：409 + detailPath
    const approved = await app.inject({
      method: "PATCH", url: `/api/submissions/${siteId}`, headers: admin,
      payload: { action: "approve" },
    });
    expect(approved.statusCode).toBe(200);
    const dupActive = await submit("Loop Two V3", "https://loop-two.example/");
    expect(dupActive.statusCode).toBe(409);
    expect(dupActive.json().detailPath).toMatch(/^\/site\/.+/);

    // 普通 archived 站（非投稿来源）：409，不复活
    const plain = await ctx.repo.createSite({
      url: "https://loop-plain.example/", title: "Plain Archived",
      categoryId: "cat-loop", status: "archived", source: "seed",
    });
    const dupPlain = await submit("Plain Resubmit", "https://loop-plain.example/");
    expect(dupPlain.statusCode).toBe(409);
    expect((await ctx.repo.getSite(plain.id))?.status).toBe("archived");
    expect((await ctx.repo.getSite(plain.id))?.title).toBe("Plain Archived");
  });

  it("守卫3：pending 队列 FIFO（createdAt 升序），popularity 倒序不影响", async () => {
    const ids: string[] = [];
    for (const name of ["fifo-a", "fifo-b", "fifo-c"]) {
      const site = await ctx.repo.createSite({
        url: `https://${name}.example/`, title: name,
        categoryId: "cat-loop", status: "pending", source: "submission",
      });
      ids.push(site.id);
    }
    // 最老 popularity 最低、最新最高：旧排序（popularity DESC）必倒序
    const base = Date.now() - 10_000;
    for (let i = 0; i < ids.length; i++) {
      await ctx.repo.run(
        "UPDATE sites SET created_at = ?, popularity_score = ? WHERE id = ?",
        [base + i * 1000, i * 100, ids[i]],
      );
    }
    const res = await app.inject({ method: "GET", url: "/api/submissions?status=pending" });
    expect(res.statusCode).toBe(200);
    const queue = (res.json().submissions as Array<{ siteId: string; created_at: string }>)
      .filter((s) => ids.includes(s.siteId));
    expect(queue.map((s) => s.siteId)).toEqual(ids);
    const times = queue.map((s) => Date.parse(s.created_at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it("守卫1b：蜜罐字段预留——website/formStartedAt 可选且未知字段不报错", async () => {
    const res = await app.inject({
      method: "POST", url: "/api/submissions", remoteAddress: "10.162.1.1",
      payload: {
        title: "Loop Honey", url: "https://loop-honey.example/",
        description: "蜜罐契约", categoryId: "cat-loop",
        website: "", formStartedAt: Date.now() - 5000,
      },
    });
    expect(res.statusCode).toBe(201);
    // 蜜罐被填（机器人）→ 400，不建单
    const bot = await app.inject({
      method: "POST", url: "/api/submissions", remoteAddress: "10.162.1.2",
      payload: {
        title: "Loop Bot", url: "https://loop-bot.example/",
        description: "机器人", categoryId: "cat-loop",
        website: "https://spam.example/", formStartedAt: Date.now() - 5000,
      },
    });
    expect(bot.statusCode).toBe(400);
    expect(await ctx.repo.findSiteByUrl("https://loop-bot.example/")).toBeNull();
  });
});
