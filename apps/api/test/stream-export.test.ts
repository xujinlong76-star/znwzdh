/**
 * 导出端点契约（方案 2026-10-23 · P1-7）。
 *
 * 三个导出端点是「用户把数据带走」的唯一通道，此前零测试：
 * `GET /api/export/bookmarks.html`、`GET /api/export/backup.json`、
 * `GET /api/me/export`。这里锁 content-type / content-disposition 与内容完整性，
 * 防止某次重构把 attachment 头或编码丢掉（浏览器会直接把 JSON 渲染成页面）。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBackupEnvelope } from "@navhub/core";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8" as const, dim: 512, enabled: false },
  llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 5000 },
  fetch: { timeoutMs: 1500, maxBytes: 65536, maxRedirects: 1, allowPrivateNetworks: false, userAgent: "NavHubExportTest/0.1" },
  corsOrigins: ["*"],
};

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-export-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "export.db") } as never));
  app = await buildServer(ctx);
  await app.ready();

  const cat = await ctx.repo.createCategory({ id: "cat-export", title: "导出测试类目", slug: "export-test" });
  await ctx.repo.createSite({
    url: "https://export.example.com/one",
    title: "导出测试站点",
    description: "用于验证导出端点",
    categoryId: cat.id,
  });
});

afterAll(async () => {
  await app.close();
  await new Promise((r) => setTimeout(r, 30));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows 上 SQLite 句柄释放有延迟，临时目录交给系统回收
  }
});

describe("导出端点", () => {
  it("书签 HTML：attachment + text/html，且包含站点标题", async () => {
    const res = await app.inject({ method: "GET", url: "/api/export/bookmarks.html" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect(res.headers["content-disposition"]).toContain("navhub-bookmarks.html");
    expect(res.body).toContain("NETSCAPE");
    expect(res.body).toContain("导出测试站点");
  });

  it("冷备 JSON：attachment + application/json，v2 信封可解包且包含站点", async () => {
    const res = await app.inject({ method: "GET", url: "/api/export/backup.json" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.headers["content-disposition"]).toContain(".nhbak.json");
    // P1-5 起冷备是 v2 信封：顶层只有明文头 + payload，站点在 payload.sites，
    // 顶层不再有 sites 数组（v1 旧形态）。断言信封头齐全且计数与载荷一致，
    // 再用恢复侧同一解包器打开——导出包必须能被恢复端读回且完整性已校验。
    const parsed = JSON.parse(res.body) as {
      schemaVersion?: unknown;
      encryption?: unknown;
      payloadSha256?: unknown;
      exportedAt?: unknown;
      counts?: { categories?: number; sites?: number };
      payload?: {
        categories?: Array<{ id?: string }>;
        sites?: Array<{ url?: string }>;
      };
    };
    expect(parsed.schemaVersion).toBe(2);
    expect(parsed.encryption).toBeNull();
    expect(parsed.payloadSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof parsed.exportedAt).toBe("number");
    expect(Array.isArray(parsed.payload?.sites)).toBe(true);
    expect(parsed.counts?.sites).toBe(parsed.payload?.sites?.length);
    expect(parsed.counts?.categories).toBe(parsed.payload?.categories?.length);
    expect(parsed.payload?.sites?.some((s) => String(s.url ?? "").includes("export.example.com/one"))).toBe(true);

    const opened = await openBackupEnvelope(res.body);
    expect(opened.valid).toBe(true);
    expect(opened.integrity).toBe("verified");
    expect(opened.schemaVersion).toBe(2);
    expect(opened.backup?.sites.some((s) => String(s.url ?? "").includes("export.example.com/one"))).toBe(true);
    expect(opened.backup?.categories.some((c) => c.id === "cat-export")).toBe(true);
  });

  it("个人数据导出：attachment + JSON，含收藏/设置等字段", async () => {
    const res = await app.inject({ method: "GET", url: "/api/me/export?anonId=anon-export-user" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.headers["content-disposition"]).toContain("attachment");
    expect(res.headers["content-disposition"]).toContain("navhub-export-");
    const payload = JSON.parse(res.body) as Record<string, unknown>;
    for (const key of ["favorites", "favoriteFolders", "searchHistory", "settings", "crdt"]) {
      expect(payload).toHaveProperty(key);
    }
  });
});
