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
import { parseUnifiedFileContent } from "../src/routes/drama-unified.ts";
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
});
