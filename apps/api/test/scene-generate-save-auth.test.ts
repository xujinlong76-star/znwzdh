/**
 * POST /api/scenes/generate 的 save 分支身份闸（W340-S1）：
 * 生成仍匿名可用，只有落库的 save:true 需要身份。
 * 三态守卫：匿名 save:true→401、登录 save:true→200 且落库、匿名 save:false→200 无 shareId。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";

const SECRET = "scene-save-auth-secret";
const USER = "github:scene-save-user";
const signedHeaders = {
  "x-navhub-user-id": USER,
  "x-navhub-identity-signature": signIdentity(SECRET, USER),
};

const base = {
  mode: "lite" as const,
  embedding: { model: "Xenova/bge-small-zh-v1.5", endpoint: "https://hf-mirror.com", dtype: "q8", dim: 512, enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-scene-save-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "api.db"), identitySecret: SECRET , identitySignatureStrict: false /* R05 收尾（2026-12-05）：STRICT 默认已改为 true；本文件用 v1 签名，显式钉在兼容窗口。 */}));
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  if (app) await app.close();
  if (ctx) await ctx.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const generate = (payload: object, headers?: Record<string, string>) =>
  app.inject({ method: "POST", url: "/api/scenes/generate", payload, headers });

describe("POST /api/scenes/generate · save 分支身份闸（W340-S1）", () => {
  it("匿名 save:true → 401，不落库（不返回 shareId）", async () => {
    const res = await generate({ query: "给猫做生日海报", save: true });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe("UNAUTHORIZED");
  });

  it("匿名 save:false → 200，仍可生成临时清单且无 shareId", async () => {
    const res = await generate({ query: "给猫做生日海报", save: false });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; shareId: string | null };
    expect(body.ok).toBe(true);
    expect(body.shareId).toBeNull();
  });

  it("登录 save:true → 200，shareId 落库且分享页可读", async () => {
    const res = await generate({ query: "给猫做生日海报", save: true }, signedHeaders);
    expect(res.statusCode).toBe(200);
    const body = res.json() as { ok: boolean; shareId: string | null };
    expect(body.ok).toBe(true);
    expect(typeof body.shareId).toBe("string");
    const share = await app.inject({ method: "GET", url: `/api/scenes/g/${body.shareId}` });
    expect(share.statusCode).toBe(200);
  });
});
