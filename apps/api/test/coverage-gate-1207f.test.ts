/**
 * 覆盖率门禁补课（第 1 线，2026-12-08）：#490 合入后 main 7d0848ac 门禁
 * 剩余项中 #520（coverage-gate-1207e）未覆盖的两处残留：
 *  - enrich.ts 行 89.80% < 90.00%（差约 1 行）：/api/sites/auto 重复 URL
 *    的“已存在”早返（`if (dup)` 分支）此前无测试走到；
 *  - scenes.ts 行 < 100%：生成 save 与投稿的只读令牌 403 分支
 *   （`userDomainWriteAllowed` 拒收），需只读个人令牌夹具。
 *
 * 写法口径与 1207e / readonly-token-write-gate.test.ts 同款：
 * lite boot + app.inject；只读令牌用 generateToken + repo.createApiToken
 *（scopes "read"，ownerIdentity 固定）；富化抓取只桩 http.request，
 * 不依赖外部网络与真实 LLM 调用。
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { generateToken, hashToken } from "../src/auth.ts";

const OWNER = "credentials:coverage-line1-owner";

function liteConfig(dir: string, db: string, extra: Parameters<typeof loadConfig>[0] = {}) {
  return loadConfig({
    mode: "lite",
    sqlitePath: join(dir, db),
    auth: { enabled: false },
    embedding: { enabled: false, cacheDir: join(dir, "models") },
    llm: { apiKey: null, baseUrl: "http://127.0.0.1:9/v1" },
    fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    corsOrigins: ["*"],
    ...extra,
  });
}

async function boot(dir: string, db: string, extra: Parameters<typeof loadConfig>[0] = {}) {
  const ctx = await createContext(liteConfig(dir, db, extra));
  const app = await buildServer(ctx);
  await app.ready();
  return { ctx, app };
}

type Server = Awaited<ReturnType<typeof buildServer>>;

/* ------------------------------------------------------------------ *
 * enrich.ts：/api/sites/auto 同一 URL 第二次走 `if (dup)` 早返。
 * ------------------------------------------------------------------ */
describe("coverage-gate enrich.ts 重复 URL 早返", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Server;

  const HOST = "http://93.184.216.34";
  const HTML = `<!doctype html><html lang="zh-CN"><head><title>Example Tools</title><meta name="description" content="A curated list of developer tools for testing." /><link rel="icon" href="/favicon.ico" /></head><body>developer tools testing</body></html>`;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-f-enrich-"));
    ({ ctx, app } = await boot(dir, "enrich.db"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function stubFetch(html = HTML) {
    return vi.spyOn(http, "request").mockImplementation(((options: Record<string, unknown>, callback: (res: unknown) => void) => {
      const req = new EventEmitter() as EventEmitter & {
        write: ReturnType<typeof vi.fn>;
        end: ReturnType<typeof vi.fn>;
        destroy: ReturnType<typeof vi.fn>;
      };
      req.write = vi.fn();
      req.destroy = vi.fn();
      req.end = vi.fn(() => {
        const res = PassThrough() as PassThrough & { statusCode: number; headers: Record<string, string> };
        res.statusCode = 200;
        res.headers = { "content-type": "text/html; charset=utf-8" };
        callback(res);
        res.end(html);
      });
      return req;
    }) as unknown as typeof http.request);
  }

  it("POST /api/sites/auto：同一 URL 第二次返回 created:false“已存在”", async () => {
    stubFetch();
    const first = await app.inject({
      method: "POST",
      url: "/api/sites/auto",
      payload: { url: `${HOST}/cov-f-dup`, title: "覆盖率补课站点 f" },
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().created).toBe(true);

    const second = await app.inject({
      method: "POST",
      url: "/api/sites/auto",
      payload: { url: `${HOST}/cov-f-dup`, title: "覆盖率补课站点 f" },
    });
    expect(second.statusCode).toBe(200);
    const body = second.json();
    expect(body.created).toBe(false);
    expect(body.reason).toBe("已存在");
    expect(body.site.url).toBe(`${HOST}/cov-f-dup`);
  });
});

/* ------------------------------------------------------------------ *
 * scenes.ts：只读个人令牌写用户域两处 handler 内守卫。
 * 策略表未登记 scenes（见 shared.ts 注释与 readonly-token-write-gate
 * HANDLER_GUARDED），门禁不拦截，handler 的 403 分支须由本文件覆盖：
 *  - POST /api/scenes/generate { save: true } → 403 FORBIDDEN
 *  - POST /api/scenes/submissions → 403 READONLY_TOKEN
 * ------------------------------------------------------------------ */
describe("coverage-gate scenes.ts 只读令牌 403 分支", () => {
  let dir: string;
  let ctx: AppContext;
  let app: Server;
  let readToken = "";

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "navhub-cov-f-scenes-"));
    ({ ctx, app } = await boot(dir, "scenes.db"));
    readToken = generateToken();
    await ctx.repo.createApiToken({
      name: "cov-f-read",
      tokenHash: hashToken(readToken),
      scopes: "read",
      ownerIdentity: OWNER,
    });
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  it("POST /api/scenes/submissions：只读令牌 → 403 READONLY_TOKEN", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/scenes/submissions",
      headers: bearer(readToken),
      payload: { title: "只读投稿场景" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("READONLY_TOKEN");
  });

  it("POST /api/scenes/generate：只读令牌 + save:true → 403 FORBIDDEN", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/scenes/generate",
      headers: bearer(readToken),
      payload: { query: "做PPT的网站", save: true },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("FORBIDDEN");
  });
});
