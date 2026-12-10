/**
 * 覆盖率补测 batch 3（tokens / health-audit / navsphere storage）。
 *
 * 背景：W5 criticalFiles 中 tokens.ts lines 89.69%（floor 90.80）、
 * health-audit.ts lines 91.04%（floor 96）+ branches 66.67%（floor 75.86）、
 * navsphere.ts lines 83.91%（floor 86.25）+ branches 66.02%（floor 68.47）。
 * 全部走真实 HTTP 路径；平替探活目标用本机拒绝端口，确定性走 dead 分支。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { ASSET_DOC_DIR } from "../src/storage.ts";

let llmMode: "invalid-items" | "not-json" | "valid" | "empty-content" | "empty-array" = "invalid-items";
let llmServer: Server;
let llmBase = "";

async function startLlmStub(): Promise<void> {
  llmServer = createServer((req, res) => {
    req.on("data", () => {});
    req.on("end", () => {
      const content =
        llmMode === "not-json"
          ? "这不是 JSON"
          : llmMode === "empty-content"
            ? ""
            : llmMode === "empty-array"
              ? "[]"
              : llmMode === "valid"
                ? JSON.stringify([{ title: "模型平替站", url: "https://model-alt.example.com", reason: "功能相近且稳定" }])
                : JSON.stringify([{ title: "", url: "not-a-url", reason: "" }]);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "chatcmpl-stub", object: "chat.completion", model: "stub-model",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
      }));
    });
  });
  await new Promise<void>((resolve) => llmServer.listen(0, "127.0.0.1", resolve));
  const addr = llmServer.address();
  llmBase = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/v1`;
}

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, enabled: false },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
let dir2: string;
let ctx2: AppContext;
let app2: Awaited<ReturnType<typeof buildServer>>;
let categoryId = "";

beforeAll(async () => {
  await startLlmStub();
  dir = mkdtempSync(join(tmpdir(), "navhub-cov3-tokens-"));
  ctx = await createContext(loadConfig({
    ...base, sqlitePath: join(dir, "api.db"),
    llm: { baseUrl: llmBase, apiKey: "stub-key", model: "stub-model", timeoutMs: 5000, allowPrivateNetwork: true },
  }));
  app = await buildServer(ctx);
  await app.ready();
  categoryId = await ctx.repo.ensureUncategorized();

  dir2 = mkdtempSync(join(tmpdir(), "navhub-cov3-tokenlimit-"));
  ctx2 = await createContext(loadConfig({
    ...base, sqlitePath: join(dir2, "api.db"), tokenPolicy: { maxActiveTokens: 1 },
    llm: { baseUrl: llmBase, apiKey: "stub-key", model: "stub-model", timeoutMs: 5000, allowPrivateNetwork: true },
  }));
  app2 = await buildServer(ctx2);
  await app2.ready();
});

afterAll(async () => {
  await app.close(); await ctx.close(); rmSync(dir, { recursive: true, force: true });
  await app2.close(); await ctx2.close(); rmSync(dir2, { recursive: true, force: true });
  await new Promise<void>((resolve) => llmServer.close(() => resolve()));
});

describe("tokens 凭据管理错误路径", () => {
  let tokenId = "";
  let tokenId2 = "";

  it("创建：过期时间在过去/超上限/scopes 无效 → 400；合法 → 201", async () => {
    const past = await app.inject({ method: "POST", url: "/api/tokens", payload: { name: "cov3-past", expiresAt: Date.now() - 1000 } });
    expect(past.statusCode).toBe(400);
    const tooLong = await app.inject({ method: "POST", url: "/api/tokens", payload: { name: "cov3-long", expiresAt: Date.now() + 400 * 86400_000 } });
    expect(tooLong.statusCode).toBe(400);
    const badScopes = await app.inject({ method: "POST", url: "/api/tokens", payload: { name: "cov3-scopes", scopes: "bogus" } });
    expect(badScopes.statusCode).toBe(400);
    const ok = await app.inject({ method: "POST", url: "/api/tokens", payload: { name: "cov3-main", scopes: "read,write", expiresAt: Date.now() + 86400_000 } });
    expect(ok.statusCode).toBe(201);
    tokenId = ok.json().id;
    const ok2 = await app.inject({ method: "POST", url: "/api/tokens", payload: { name: "cov3-second", scopes: "read" } });
    expect(ok2.statusCode).toBe(201);
    tokenId2 = ok2.json().id;
  });

  it("同名创建 → 409", async () => {
    const dup = await app.inject({ method: "POST", url: "/api/tokens", payload: { name: "cov3-main", scopes: "read" } });
    expect(dup.statusCode).toBe(409);
  });

  it("PATCH：scopes 无效 400；过期时间非法 400；改名撞名 409；不存在 404；合法改名+改期 200", async () => {
    const badScopes = await app.inject({ method: "PATCH", url: `/api/tokens/${tokenId}`, payload: { scopes: "bogus" } });
    expect(badScopes.statusCode).toBe(400);
    const badExpiry = await app.inject({ method: "PATCH", url: `/api/tokens/${tokenId}`, payload: { expiresAt: Date.now() - 5 } });
    expect(badExpiry.statusCode).toBe(400);
    const clash = await app.inject({ method: "PATCH", url: `/api/tokens/${tokenId2}`, payload: { name: "cov3-main" } });
    expect(clash.statusCode).toBe(409);
    const missing = await app.inject({ method: "PATCH", url: "/api/tokens/no-such-id", payload: { name: "x" } });
    expect(missing.statusCode).toBe(404);
    const ok = await app.inject({ method: "PATCH", url: `/api/tokens/${tokenId}`, payload: { name: "cov3-renamed", scopes: "read", expiresAt: Date.now() + 2 * 86400_000 } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().name).toBe("cov3-renamed");
  });

  it("轮换/吊销/删除：不存在 404；轮换过期时间非法 400；合法轮换与吊销删除", async () => {
    const rotateMissing = await app.inject({ method: "POST", url: "/api/tokens/no-such-id/rotate", payload: {} });
    expect(rotateMissing.statusCode).toBe(404);
    const rotateBad = await app.inject({ method: "POST", url: `/api/tokens/${tokenId}/rotate`, payload: { expiresAt: Date.now() - 5 } });
    expect(rotateBad.statusCode).toBe(400);
    const rotated = await app.inject({ method: "POST", url: `/api/tokens/${tokenId}/rotate`, payload: { expiresAt: Date.now() + 86400_000 } });
    expect(rotated.statusCode).toBe(200);
    expect(rotated.json().token).toBeTruthy();
    const revokeMissing = await app.inject({ method: "POST", url: "/api/tokens/no-such-id/revoke", payload: {} });
    expect(revokeMissing.statusCode).toBe(404);
    const revoked = await app.inject({ method: "POST", url: `/api/tokens/${tokenId2}/revoke`, payload: {} });
    expect(revoked.statusCode).toBe(200);
    const deleteMissing = await app.inject({ method: "DELETE", url: "/api/tokens/no-such-id" });
    expect(deleteMissing.statusCode).toBe(404);
    const deleted = await app.inject({ method: "DELETE", url: `/api/tokens/${tokenId2}` });
    expect(deleted.statusCode).toBe(204);
  });

  it("未吊销凭据达上限 → 409 limit", async () => {
    const first = await app2.inject({ method: "POST", url: "/api/tokens", payload: { name: "only-one", scopes: "read" } });
    expect(first.statusCode).toBe(201);
    const second = await app2.inject({ method: "POST", url: "/api/tokens", payload: { name: "second-one", scopes: "read" } });
    expect(second.statusCode).toBe(409);
  });
});

describe("health-audit apply 自愈分支", () => {
  async function seedSite(url: string, status?: string): Promise<string> {
    const site = await ctx.repo.createSite({ url, title: `夹具 ${url}`, categoryId });
    if (status) await ctx.repo.updateSite(site.id, { status: status as never });
    return site.id;
  }

  // P1-2 线C 新语义（断言按新行为改写）：dismiss 只驳回提案、站点保持 broken；
  // 旧断言「dismiss 归档站点」与新口径冲突。归档走独立的 archive 动作（下一用例）。
  it("dismiss：只驳回提案不归档站点；无提案时落 dismissed 裁决记录且报告不再带回占位", async () => {
    const id = await seedSite("https://dismiss-fixture.example.com", "broken");
    const res = await app.inject({ method: "POST", url: "/api/admin/audit/apply", payload: { siteId: id, action: "dismiss" } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.action).toBe("dismiss");
    expect(body.proposal?.status).toBe("dismissed");
    expect(body.proposal?.kind).toBe("archive");
    // 站点保持 broken 可见（驳回建议 ≠ 不要这个站）
    expect((await ctx.repo.getSite(id))?.status).toBe("broken");
    // 裁决已落库：报告里该站不再以「无提案占位」出现
    const report = await app.inject({ method: "GET", url: "/api/admin/audit/report" });
    expect(report.statusCode).toBe(200);
    expect(report.json().summary.issues.map((i: { siteId: string }) => i.siteId)).not.toContain(id);
  });

  it("dismiss 带 proposalId：驳回指定 pending 提案，站点保持 broken", async () => {
    const id = await seedSite("https://dismiss-proposal.example.com", "broken");
    const proposal = await ctx.repo.upsertHealingProposal({
      siteId: id,
      kind: "replacement",
      targetUrl: "https://dismiss-peer.example.com",
      evidence: { siteUrl: "https://dismiss-proposal.example.com" },
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: { siteId: id, action: "dismiss", proposalId: proposal.id },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().proposal?.id).toBe(proposal.id);
    expect(res.json().proposal?.status).toBe("dismissed");
    expect((await ctx.repo.getSite(id))?.status).toBe("broken");
    expect(await ctx.repo.getActiveHealingProposal(id)).toBeNull();
  });

  it("archive：采纳 archive 提案归档站点且提案 adopted", async () => {
    const id = await seedSite("https://archive-proposal.example.com", "broken");
    const proposal = await ctx.repo.upsertHealingProposal({
      siteId: id,
      kind: "archive",
      targetUrl: null,
      evidence: { siteUrl: "https://archive-proposal.example.com" },
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: { siteId: id, action: "archive", proposalId: proposal.id },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().action).toBe("archive");
    expect(res.json().proposal?.id).toBe(proposal.id);
    expect(res.json().proposal?.status).toBe("adopted");
    expect((await ctx.repo.getSite(id))?.status).toBe("archived");
  });

  it("archive 无提案（带失效 proposalId / 不带）：照样归档，proposal 如实为 null", async () => {
    const withBogus = await seedSite("https://archive-bogus.example.com", "broken");
    const bogus = await app.inject({
      method: "POST",
      url: "/api/admin/audit/apply",
      payload: { siteId: withBogus, action: "archive", proposalId: "no-such-proposal" },
    });
    expect(bogus.statusCode).toBe(200);
    expect(bogus.json().proposal).toBeNull();
    expect((await ctx.repo.getSite(withBogus))?.status).toBe("archived");

    const plain = await seedSite("https://archive-plain.example.com", "broken");
    const res = await app.inject({ method: "POST", url: "/api/admin/audit/apply", payload: { siteId: plain, action: "archive" } });
    expect(res.statusCode).toBe(200);
    expect(res.json().proposal).toBeNull();
    expect((await ctx.repo.getSite(plain))?.status).toBe("archived");
  });

  it("wayback 幂等：已是快照地址的坏站恢复 active 并审计；活跃快照站直接 alreadyHealed", async () => {
    const brokenId = await seedSite("https://web.archive.org/web/20200101000000/https://old.example.com", "broken");
    const healed = await app.inject({ method: "POST", url: "/api/admin/audit/apply", payload: { siteId: brokenId, action: "wayback" } });
    expect(healed.statusCode).toBe(200);
    expect(healed.json()).toMatchObject({ healed: true, alreadyHealed: true });
    expect((await ctx.repo.getSite(brokenId))?.status).toBe("active");
    const again = await app.inject({ method: "POST", url: "/api/admin/audit/apply", payload: { siteId: brokenId, action: "wayback" } });
    expect(again.statusCode).toBe(200);
    expect(again.json().alreadyHealed).toBe(true);
  });

  it("replacement：缺 targetUrl 400；目标被非活跃条目占用 409；目标探活 dead 422", async () => {
    const brokenId = await seedSite("https://repl-broken.example.com", "broken");
    const noTarget = await app.inject({ method: "POST", url: "/api/admin/audit/apply", payload: { siteId: brokenId, action: "replacement" } });
    expect(noTarget.statusCode).toBe(400);

    await seedSite("https://repl-occupied.example.com", "archived");
    const occupied = await app.inject({ method: "POST", url: "/api/admin/audit/apply", payload: { siteId: brokenId, action: "replacement", targetUrl: "https://repl-occupied.example.com" } });
    expect(occupied.statusCode).toBe(409);
    expect(occupied.json().reason).toBe("target_occupied_inactive");

    const dead = await app.inject({ method: "POST", url: "/api/admin/audit/apply", payload: { siteId: brokenId, action: "replacement", targetUrl: "http://127.0.0.1:9/dead" } });
    expect(dead.statusCode).toBe(422);
    expect(dead.json().healed).toBe(false);
  });

  it("recommend-alternative：模型结构不可用 → invalid-model-output；非 JSON → 语法错误降级", async () => {
    const brokenId = await seedSite("https://rec-broken.example.com", "broken");
    await seedSite("https://rec-peer.example.com");
    llmMode = "invalid-items";
    const invalid = await app.inject({ method: "POST", url: `/api/sites/${brokenId}/recommend-alternative`, payload: {} });
    expect(invalid.statusCode).toBe(200);
    expect(invalid.json().degradedReason).toBe("invalid-model-output");
    llmMode = "not-json";
    const notJson = await app.inject({ method: "POST", url: `/api/sites/${brokenId}/recommend-alternative`, payload: {} });
    expect(notJson.statusCode).toBe(200);
    expect(notJson.json().degradedReason).toBe("syntaxerror");
  });

  it("recommend-alternative：模型回空内容 → empty-model-output；回空数组 → invalid-model-output", async () => {
    const brokenId = await seedSite("https://rec-empty.example.com", "broken");
    llmMode = "empty-content";
    const empty = await app.inject({ method: "POST", url: `/api/sites/${brokenId}/recommend-alternative`, payload: {} });
    expect(empty.statusCode).toBe(200);
    expect(empty.json().model).toBe("fallback-heuristics");
    expect(empty.json().aiDegraded).toBe("error");
    expect(empty.json().degradedReason).toBe("empty-model-output");
    llmMode = "empty-array";
    const emptyArray = await app.inject({ method: "POST", url: `/api/sites/${brokenId}/recommend-alternative`, payload: {} });
    expect(emptyArray.statusCode).toBe(200);
    expect(emptyArray.json().degradedReason).toBe("invalid-model-output");
  });

  // 显式超时：推荐前要真探活模型候选（candidate-probe），与 health-audit-api 同款放宽
  it("recommend-alternative：模型回合法 JSON → 用模型候选并如实带回 model", async () => {
    const brokenId = await seedSite("https://rec-valid.example.com", "broken");
    llmMode = "valid";
    const res = await app.inject({ method: "POST", url: `/api/sites/${brokenId}/recommend-alternative`, payload: {} });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.model).toBe("stub-model");
    expect(body.aiDegraded).toBeUndefined();
    expect(body.recommendations).toHaveLength(1);
    expect(body.recommendations[0].title).toBe("模型平替站");
    expect(body.recommendations[0].url).toBe("https://model-alt.example.com");
    expect(body.recommendations[0].source).toBe("ai");
  }, 30_000);
});

describe("navsphere storage 文档面", () => {
  it("缺 path 400（读与版本）；版本端点返回版本", async () => {
    const noPath = await app.inject({ method: "GET", url: "/api/storage" });
    expect(noPath.statusCode).toBe(400);
    const noPathVer = await app.inject({ method: "GET", url: "/api/storage/version" });
    expect(noPathVer.statusCode).toBe(400);
    const ver = await app.inject({ method: "GET", url: "/api/storage/version?path=navigation.json" });
    expect(ver.statusCode).toBe(200);
    expect(ver.json().path).toBe("navigation.json");
  });

  it("navigation.json ETag：首读带 etag，If-None-Match 命中 304", async () => {
    const first = await app.inject({ method: "GET", url: "/api/storage?path=navigation.json" });
    expect(first.statusCode).toBe(200);
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();
    const second = await app.inject({ method: "GET", url: "/api/storage?path=navigation.json", headers: { "if-none-match": etag } });
    expect(second.statusCode).toBe(304);
  });

  it("大文档写入触发 8MB 警告分支且写入成功", async () => {
    const big = "x".repeat(8_600_000);
    const res = await app.inject({ method: "PUT", url: "/api/storage", payload: { path: "cov3/big-note.json", content: JSON.stringify({ blob: big }) } });
    expect(res.statusCode).toBe(200);
  }, 30_000);

  it("品牌资产上传→删除→重复删除 404", async () => {
    const png1x1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
    const up = await app.inject({ method: "POST", url: "/api/site/asset", payload: { kind: "logo", mime: "image/png", data: png1x1 } });
    expect(up.statusCode).toBe(200);
    expect(up.json().success).toBe(true);
    const assetPath = up.json().url as string;
    expect(assetPath).toBeTruthy();
    // 删除端点吃资产文档 path（服务端拼名 + .json），不是公开 url。
    const docPath = `${ASSET_DOC_DIR}/${up.json().name}.json`;
    const del = await app.inject({ method: "DELETE", url: "/api/storage", payload: { path: docPath } });
    expect(del.statusCode).toBe(200);
    const delAgain = await app.inject({ method: "DELETE", url: "/api/storage", payload: { path: docPath } });
    expect(delAgain.statusCode).toBe(404);
  });
});
