/**
 * R31 Origin 校验与 publicUrl 口径一致回归（2026-12-11 58q8 公网登录事故）：
 * 部署只配了 NAVHUB_PUBLIC_URL=https://58q8.com、漏配 NAVHUB_CORS_ORIGINS
 * （默认只有 localhost:3000）时，公网浏览器登录 POST 被 R31 判 403
 * 「Origin 不在允许列表中」，而 better-auth trustedOrigins 早已把
 * publicUrl 自身 origin 视为受信——两道门槛口径不一致。
 * 修复：R31 一并放行 publicUrl 自身 origin；陌生源仍 403。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const TMP_ROOT = join(process.cwd(), "node_modules", ".cache", "origin-public-url-test");
if (!existsSync(TMP_ROOT)) mkdirSync(TMP_ROOT, { recursive: true });
const dir = mkdtempSync(join(TMP_ROOT, "navhub-origin-"));

let ctx: AppContext;
let app: FastifyInstance;
let base: string;

beforeAll(async () => {
  ctx = await createContext(
    loadConfig({
      mode: "lite" as const,
      sqlitePath: join(dir, "origin.db"),
      publicUrl: "https://58q8.com",
      // 刻意只给默认 CORS 白名单（不含公网源），复现事故部署形态
      corsOrigins: ["http://localhost:3000", "http://127.0.0.1:3000"],
      embedding: {
        model: "m",
        endpoint: "https://hf-mirror.com",
        dtype: "q8" as const,
        cacheDir: join(dir, "models"),
        dim: 512,
        enabled: false,
      },
      llm: { baseUrl: "https://api.deepseek.com", apiKey: "", model: "deepseek-chat", timeoutMs: 3000 },
      fetch: { timeoutMs: 1000, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
    }),
  );
  app = await buildServer(ctx);
  await app.listen({ port: 0, host: "127.0.0.1" });
  base = "http://127.0.0.1:" + (app.server.address() as AddressInfo).port;
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

async function signInWithOrigin(origin: string) {
  return fetch(base + "/api/auth/sign-in/email", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ email: "nobody@58q8.com", password: "wrong-password" }),
  });
}

describe("R31：publicUrl 自身 origin 必须放行（与 trustedOrigins 同口径）", () => {
  it("Origin=https://58q8.com（publicUrl 源）不再 403，落到凭证校验", async () => {
    const res = await signInWithOrigin("https://58q8.com");
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    expect(res.status).not.toBe(403);
    expect(body.error ?? "").not.toContain("Origin 不在允许列表中");
    expect(res.status).toBe(401);
  });

  it("陌生源仍 403（放行面没有扩大到任意源）", async () => {
    const res = await signInWithOrigin("https://evil.example");
    expect(res.status).toBe(403);
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    expect(body.error ?? "").toContain("Origin 不在允许列表中");
  });

  it("回环源仍放行（既有口径不变）", async () => {
    const res = await signInWithOrigin("http://localhost:3000");
    expect(res.status).toBe(401);
  });
});
