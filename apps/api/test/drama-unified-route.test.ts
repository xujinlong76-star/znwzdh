/**
 * GET /api/drama/unified 读侧回退守卫（F8/N4）。
 *
 * 数据卷文件损坏或 items 为空时必须回退仓库基线；任务永不写空
 * 文件，空 items 只可能是损坏/截断，不能当好文件遮蔽基线。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseUnifiedFileContent,
  sanitizeDramaSources,
} from "../src/routes/drama-unified.ts";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

describe("parseUnifiedFileContent", () => {
  it("非空 items 视为可用", () => {
    const parsed = parseUnifiedFileContent(
      JSON.stringify({ snapshotDate: "2026-12-11", total: 1, items: [{ title: "剧" }] }),
    );
    expect(parsed?.snapshotDate).toBe("2026-12-11");
  });

  it("items 为空视为坏文件（继续回退下一候选）", () => {
    expect(parseUnifiedFileContent(JSON.stringify({ snapshotDate: "2026-12-11", items: [] }))).toBeNull();
  });

  it("items 非数组或 JSON 损坏视为坏文件", () => {
    expect(parseUnifiedFileContent(JSON.stringify({ items: "x" }))).toBeNull();
    expect(parseUnifiedFileContent("{not json")).toBeNull();
  });
});

describe("GET /api/drama/unified 路由层回退（F8）", () => {
  const dir = mkdtempSync(join(tmpdir(), "navhub-drama-route-"));
  let ctx: AppContext;
  let app: Awaited<ReturnType<typeof buildServer>>;

  beforeAll(async () => {
    // 数据卷候选（dirname(sqlite)/dist）放一个 items 为空的坏文件
    mkdirSync(join(dir, "dist"), { recursive: true });
    writeFileSync(
      join(dir, "dist", "dramas.unified.json"),
      JSON.stringify({ snapshotDate: "2026-12-11", total: 0, items: [] }),
      "utf8",
    );
    ctx = await createContext(
      loadConfig({
        mode: "lite",
        sqlitePath: join(dir, "route.db"),
        embedding: {
          model: "m",
          endpoint: "https://hf-mirror.com",
          dtype: "q8",
          cacheDir: join(dir, "models"),
          dim: 512,
          enabled: false,
        },
        llm: { baseUrl: "https://api.deepseek.com", apiKey: null, model: "deepseek-chat", timeoutMs: 3000 },
        fetch: {
          timeoutMs: 1000,
          maxBytes: 65536,
          maxRedirects: 1,
          allowPrivateNetworks: false,
          userAgent: "NavHubTest/0.1",
        },
        corsOrigins: ["*"],
      }),
    );
    app = await buildServer(ctx);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("数据卷坏文件（items 空）时回退仓库基线，不返回空", async () => {
    const res = await app.inject({ method: "GET", url: "/api/drama/unified" });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { status: string; total: number; items: unknown[] };
    expect(body.status).toBe("ok");
    expect(body.total).toBeGreaterThan(0);
    expect(body.items.length).toBeGreaterThan(0);
  });

  it("快照带 sources 时净化透传，旧快照省略（PR1）", async () => {
    const file = join(dir, "dist", "dramas.unified.json");
    const sources = [
      { kind: "rankings", name: "搜短剧热播榜", url: "https://www.soduanju.com/paihang/rebo.html" },
      { kind: "calendar", name: "搜短剧预约榜", url: "https://www.soduanju.com/paihang/yuyue.html" },
      { kind: "rankings", name: "evil", url: "https://evil.example.com/" },
    ];
    writeFileSync(
      file,
      JSON.stringify({
        snapshotDate: "2026-12-11",
        total: 1,
        items: [{ title: "剧" }],
        sources,
      }),
      "utf8",
    );
    const res = await app.inject({ method: "GET", url: "/api/drama/unified" });
    expect(res.statusCode).toBe(200);
    expect(res.json().sources).toEqual(sources.slice(0, 2));

    writeFileSync(
      file,
      JSON.stringify({ snapshotDate: "2026-12-11", total: 1, items: [{ title: "剧" }] }),
      "utf8",
    );
    const legacy = await app.inject({ method: "GET", url: "/api/drama/unified" });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.json()).not.toHaveProperty("sources");
  });
});

describe("sources 来源标注净化透传（PR1）", () => {
  const good = [
    { kind: "rankings", name: "搜短剧热播榜", url: "https://www.soduanju.com/paihang/rebo.html" },
    { kind: "rankings", name: "搜短剧热搜榜", url: "https://www.soduanju.com/paihang/reso.html" },
    { kind: "rankings", name: "搜短剧收藏榜", url: "https://www.soduanju.com/paihang/shoucang.html" },
    { kind: "calendar", name: "搜短剧预约榜", url: "https://www.soduanju.com/paihang/yuyue.html" },
  ];

  it("合规四条原样透传（顺序 rebo→reso→shoucang→calendar）", () => {
    expect(sanitizeDramaSources(good)).toEqual(good);
  });

  it("旧快照无 sources / 非数组时省略，不编造", () => {
    expect(sanitizeDramaSources(undefined)).toBeUndefined();
    expect(sanitizeDramaSources("x")).toBeUndefined();
    expect(sanitizeDramaSources([])).toBeUndefined();
  });

  it("投毒条目丢弃：非 https、非 soduanju host、非字符串、空名、坏 kind", () => {
    const poisoned = [
      ...good,
      { kind: "rankings", name: "http", url: "http://www.soduanju.com/paihang/rebo.html" },
      { kind: "rankings", name: "evil", url: "https://evil.example.com/paihang/rebo.html" },
      { kind: "rankings", name: 42, url: "https://www.soduanju.com/paihang/rebo.html" },
      { kind: "rankings", name: "  ", url: "https://www.soduanju.com/paihang/rebo.html" },
      { kind: "rankings", name: "x", url: "javascript:alert(1)" },
      { kind: "other", name: "x", url: "https://www.soduanju.com/paihang/rebo.html" },
      "not-an-object",
    ];
    expect(sanitizeDramaSources(poisoned)).toEqual(good);
  });

  it("上限 8 条，全丢弃时省略", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      kind: "rankings",
      name: `榜${i}`,
      url: "https://www.soduanju.com/paihang/rebo.html",
    }));
    expect(sanitizeDramaSources(many)).toHaveLength(8);
    expect(
      sanitizeDramaSources([{ kind: "rankings", name: "x", url: "https://evil.example.com/" }]),
    ).toBeUndefined();
  });
});
