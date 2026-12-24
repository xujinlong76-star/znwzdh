/**
 * 前端错误上报覆盖率补测：覆盖率门禁 run 47748868789 报
 * errors.ts lines 85.71% < floor 86.36%（缺 3 行）。
 *
 * 既有 client-errors.test.ts 只覆盖 POST 上报与 GET 聚合视图；
 * DELETE /api/admin/client-errors（清空聚合）没有任何 HTTP 覆盖。
 * 本文件只补 DELETE：清空后聚合视图 total 归零，且空库再删仍 200。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const FP = "abcdef123456";

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-errors-coverage-"));
  ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", cacheDir: join(dir, "models"), dim: 512, enabled: false },
    llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
  }));
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("DELETE /api/admin/client-errors 覆盖率补测", () => {
  it("清空聚合：上报 2 次后 total=2，DELETE 后 total=0", async () => {
    for (let i = 0; i < 2; i++) {
      const post = await app.inject({
        method: "POST",
        url: "/api/errors",
        payload: { kind: "chunk", fingerprint: FP, path: "/hot", digest: "digest-cov" },
      });
      expect(post.statusCode).toBe(204);
    }
    const before = await app.inject({ method: "GET", url: "/api/admin/client-errors" });
    expect(before.statusCode).toBe(200);
    expect((before.json() as { total: number }).total).toBe(2);

    const cleared = await app.inject({ method: "DELETE", url: "/api/admin/client-errors" });
    expect(cleared.statusCode).toBe(200);
    expect(cleared.json()).toMatchObject({ ok: true });

    const after = await app.inject({ method: "GET", url: "/api/admin/client-errors" });
    expect(after.statusCode).toBe(200);
    expect((after.json() as { total: number }).total).toBe(0);
    expect(((after.json() as { recent: unknown[] }).recent)).toEqual([]);
  });

  it("空库再删仍 200，不报错", async () => {
    const res = await app.inject({ method: "DELETE", url: "/api/admin/client-errors" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true });
  });
});
