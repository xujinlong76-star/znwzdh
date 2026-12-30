import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { signIdentity } from "../src/identity-signature.ts";

/**
 * 场景收藏写入口守卫：只收存在的场景（静态包 / 已保存生成场景），
 * sceneId 先 trim 再判长。此前任意字符串都落库，登录身份可按
 * 240/min 注入垃圾行，GET/POST/DELETE 全量回传列表无界放大。
 */
const SECRET = "test-secret-please-rotate";
const USER = "github:u-scene-fav";

const base = {
  mode: "lite" as const,
  embedding: {
    model: "Xenova/bge-small-zh-v1.5",
    endpoint: "https://hf-mirror.com",
    dtype: "q8",
    dim: 512,
    enabled: false,
  },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

const headers = () => ({
  "x-navhub-user-id": USER,
  "x-navhub-identity-signature": signIdentity(SECRET, USER),
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-scene-fav-"));
  ctx = await createContext(
    loadConfig({ ...base, sqlitePath: join(dir, "scene-fav.db"), identitySecret: SECRET, identitySignatureStrict: false }),
  );
  app = await buildServer(ctx);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /api/me/scene-favorites 存在校验与归一", () => {
  it("不存在的 sceneId 回 404 且不落库", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/me/scene-favorites",
      headers: headers(),
      payload: { sceneId: "no-such-scene-xyz" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe("SCENE_NOT_FOUND");

    const list = await app.inject({ method: "GET", url: "/api/me/scene-favorites", headers: headers() });
    expect(list.json().items).toEqual([]);
  });

  it("伪造的 gen-* id（未保存）同样回 404", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/me/scene-favorites",
      headers: headers(),
      payload: { sceneId: "gen-0123456789ab" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("真实场景包可收藏，带空白的同一 id 归一为一行", async () => {
    const first = await app.inject({
      method: "POST",
      url: "/api/me/scene-favorites",
      headers: headers(),
      payload: { sceneId: "make-ppt" },
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().items).toEqual(["make-ppt"]);

    const padded = await app.inject({
      method: "POST",
      url: "/api/me/scene-favorites",
      headers: headers(),
      payload: { sceneId: "  make-ppt  " },
    });
    expect(padded.statusCode).toBe(201);
    expect(padded.json().items).toEqual(["make-ppt"]);
  });

  it("纯空白 sceneId 回 400", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/me/scene-favorites",
      headers: headers(),
      payload: { sceneId: "   " },
    });
    expect(res.statusCode).toBe(400);
  });
});
