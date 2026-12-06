import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";
import { ASSET_DOC_DIR } from "../src/storage.ts";

// 构造一张合法的纯色 PNG（真 IHDR/IDAT/CRC），供 POST /api/site/asset 服务端复验
function makePng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const crcTable: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable.push(c >>> 0);
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = rgb[0];
    row[2 + x * 3] = rgb[1];
    row[3 + x * 3] = rgb[2];
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// R11 后资产只能经 POST /api/site/asset 落库；返回服务端拼出的 name/path
async function uploadAsset(kind: string, width: number, height: number, rgb: [number, number, number]) {
  const res = await app.inject({
    method: "POST",
    url: "/api/site/asset",
    payload: { kind, mime: "image/png", data: makePng(width, height, rgb).toString("base64") },
  });
  expect(res.statusCode).toBe(200);
  const body = res.json() as { name: string; url: string };
  return { name: body.name, url: body.url, path: `${ASSET_DOC_DIR}/${body.name}.json` };
}

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-retention-admin-"));
  ctx = await createContext(loadConfig({
    mode: "lite",
    sqlitePath: join(dir, "api.db"),
    auth: { required: false },
    embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, cacheDir: join(dir, "models"), enabled: false },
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

describe("任务入队与保留策略预演路由", () => {
  it("POST /api/jobs 拒绝未知字段，不会按默认参数入队", async () => {
    const before = (await ctx.repo.listJobs(undefined, 200)).length;
    const res = await app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: { kind: "purge_trash", payload: { olderThan: 1 } },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("任务参数无效");
    expect((await ctx.repo.listJobs(undefined, 200)).length).toBe(before);
  });

  it("retention/preview 即使收到 apply:true 也只统计，不删事件或遥测", async () => {
    const old = Date.now() - 400 * 86_400_000;
    await ctx.repo.recordEvent("click", { siteId: null, meta: { identity: "preview" } });
    ctx.db.sqlite!.prepare("UPDATE events SET created_at = ? WHERE rowid = last_insert_rowid()").run(old);
    ctx.db.sqlite!.prepare("INSERT INTO health_checks (site_id, checked_at, ok) VALUES (?,?,1)").run("preview-old", old);
    ctx.db.sqlite!.prepare(
      "INSERT INTO llm_usage (id, scenario, source, model, ok, created_at) VALUES (?,?,?,?,1,?)",
    ).run("preview-old", "chat", "test", "m", old);

    const res = await app.inject({
      method: "POST",
      url: "/api/jobs/retention/preview",
      payload: { mode: "rollup", apply: true, telemetryDays: 90 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().apply).toBe(false);
    expect(res.json().telemetry).toMatchObject({ healthChecks: 1, llmUsage: 1 });
    expect(Number(ctx.db.sqlite!.prepare("SELECT COUNT(*) AS count FROM events WHERE kind = 'click'").get()?.count)).toBe(1);
    expect(Number(ctx.db.sqlite!.prepare("SELECT COUNT(*) AS count FROM health_checks WHERE site_id = 'preview-old'").get()?.count)).toBe(1);
    expect(Number(ctx.db.sqlite!.prepare("SELECT COUNT(*) AS count FROM llm_usage WHERE id = 'preview-old'").get()?.count)).toBe(1);
    expect(ctx.db.sqlite!.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'events_daily'").get()).toBeUndefined();
  });
});

describe("品牌资产删除边界", () => {
  it("只列举和删除命名白名单内的资产，不提供通用 KV 删除", async () => {
    const logo = await uploadAsset("logo", 8, 8, [10, 20, 30]);
    const apple = await uploadAsset("appleTouchIcon", 180, 180, [40, 50, 60]);
    const assetPath = logo.path;
    const applePath = apple.path;
    const otherDocPath = `${ASSET_DOC_DIR}/notes.json`;
    // R11：通用 PUT 对资产目录恒 403，非白名单文档只能直写 KV 模拟存量数据
    const genericPut = await app.inject({
      method: "PUT",
      url: "/api/storage",
      payload: { path: otherDocPath, content: JSON.stringify({ path: otherDocPath }) },
    });
    expect(genericPut.statusCode).toBe(403);
    const now = Date.now();
    ctx.db.sqlite!.prepare(
      "INSERT INTO jobs (id, kind, payload, status, created_at, updated_at) VALUES (?, 'kv', ?, 'done', ?, ?)",
    ).run(`kv:doc:${otherDocPath}`, JSON.stringify({ path: otherDocPath }), now, now);

    const listed = await app.inject({ method: "GET", url: "/api/storage/list" });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().assets.map((asset: { path: string }) => asset.path)).toEqual(expect.arrayContaining([assetPath, applePath]));
    expect(listed.json().assets).toHaveLength(2);

    const rejected = await app.inject({
      method: "DELETE",
      url: "/api/storage",
      payload: { path: otherDocPath },
    });
    expect(rejected.statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: `/api/storage?path=${encodeURIComponent(otherDocPath)}` })).json()).toEqual({ path: otherDocPath });

    const deleted = await app.inject({
      method: "DELETE",
      url: "/api/storage",
      payload: { path: assetPath },
    });
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toEqual({ ok: true, path: assetPath });
    expect((await app.inject({ method: "GET", url: `/api/storage?path=${encodeURIComponent(assetPath)}` })).json()).toBeNull();

    const missing = await app.inject({
      method: "DELETE",
      url: "/api/storage",
      payload: { path: assetPath },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("已保存的引用不可删除，清空保存后才能删除且不能重新引用已删资源", async () => {
    const { name, path } = await uploadAsset("logo", 8, 8, [70, 80, 90]);
    const configPath = "src/navsphere/content/site.json";
    const config = { appearance: { logo: `/api/site/asset/${name}` } };
    const saved = await app.inject({ method: "PUT", url: "/api/storage", payload: { path: configPath, content: JSON.stringify(config) } });
    expect(saved.statusCode).toBe(200);
    const listed = (await app.inject({ method: "GET", url: "/api/storage/list" })).json();
    expect(listed.assets.find((asset: { path: string }) => asset.path === path).references).toEqual(["appearance.logo"]);
    const blocked = await app.inject({ method: "DELETE", url: "/api/storage", payload: { path } });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.body).toContain("appearance.logo");
    await app.inject({ method: "PUT", url: "/api/storage", payload: { path: configPath, content: JSON.stringify({ appearance: { logo: "" } }) } });
    expect((await app.inject({ method: "DELETE", url: "/api/storage", payload: { path } })).statusCode).toBe(200);
    const staleSave = await app.inject({ method: "PUT", url: "/api/storage", payload: { path: configPath, content: JSON.stringify(config) } });
    expect(staleSave.statusCode).toBe(409);
    expect(staleSave.body).toContain("appearance.logo");
  });

  it("并发保存与删除只能一方成功，不会留下悬空引用", async () => {
    const { name, path } = await uploadAsset("pwaIcon192", 192, 192, [100, 110, 120]);
    const configPath = "src/navsphere/content/site.json";
    const [saved, deleted] = await Promise.all([
      app.inject({ method: "PUT", url: "/api/storage", payload: { path: configPath, content: JSON.stringify({ appearance: { pwaIcon192: `/api/site/asset/${name}` } }) } }),
      app.inject({ method: "DELETE", url: "/api/storage", payload: { path } }),
    ]);
    expect([saved.statusCode, deleted.statusCode].sort()).toEqual([200, 409]);
    const stored = (await app.inject({ method: "GET", url: `/api/storage?path=${encodeURIComponent(configPath)}` })).json();
    const asset = (await app.inject({ method: "GET", url: `/api/storage?path=${encodeURIComponent(path)}` })).json();
    if (stored.appearance?.pwaIcon192) expect(asset).not.toBeNull();
  });

  it("绝对地址、编码名及查询串也会被计入已保存引用", async () => {
    const { name, path } = await uploadAsset("ogImage", 16, 9, [130, 140, 150]);
    await app.inject({ method: "PUT", url: "/api/storage", payload: {
      path: "src/navsphere/content/site.json",
      content: JSON.stringify({ basic: { ogImage: `https://navhub.example.com/api/site/asset/${encodeURIComponent(name).replace("ogImage", "%6fgImage")}?v=1` } }),
    } });
    expect((await app.inject({ method: "DELETE", url: "/api/storage", payload: { path } })).statusCode).toBe(409);
  });

  it("配置损坏时拒绝把资源误判为孤儿", async () => {
    const { path } = await uploadAsset("logo", 8, 8, [160, 170, 180]);
    ctx.db.sqlite!.prepare("UPDATE jobs SET payload = ? WHERE id = 'kv:site-config'").run("{invalid");
    try {
      expect((await app.inject({ method: "DELETE", url: "/api/storage", payload: { path } })).statusCode).toBe(503);
      expect((await app.inject({ method: "GET", url: "/api/storage/list" })).statusCode).toBe(503);
      expect((await app.inject({ method: "GET", url: `/api/storage?path=${encodeURIComponent(path)}` })).json()).toMatchObject({ kind: "logo", encoding: "base64" });
    } finally {
      ctx.db.sqlite!.prepare("UPDATE jobs SET payload = ? WHERE id = 'kv:site-config'").run("{}");
    }
  });
});
