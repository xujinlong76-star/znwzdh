/**
 * getFileContentFresh / getFileContentFreshWithStatus：绕过 Data Cache 的实时读。
 *
 * 首页 loadHomeData 自带 'use cache' 60 秒一层，若再叠 getFileContent 的
 * 60 秒 Data Cache，中枢直写的最坏收敛会拉到 120 秒以上、顶穿 E2E 150 秒
 * 收敛预算（2026-12-09 门槛①复现）。本文件锁定新鲜读的四条口径：
 *   1. 中枢有数据 → 原样返回、degraded=false；
 *   2. 新鲜读不写进程内 contentCache：连续两次新鲜读发起两次请求，
 *      且其后普通读仍走自己的缓存链路（不被新鲜读污染）；
 *   3. 中枢返回 null / 空内容 → 回退构建期基线、degraded=true；
 *   4. 中枢 500（真异常）→ 回退基线且 console.error 可见。
 */
import { describe, expect, it, vi, beforeEach, afterAll, beforeAll } from "vitest";
import { createServer, type Server } from "node:http";

vi.mock("@/lib/auth", () => ({
  auth: () => Promise.resolve(null),
}));

const SITE_PATH = "src/navsphere/content/site.json";
const NAV_PATH = "src/navsphere/content/navigation.json";
const seenPaths: string[] = [];
let failMode: "none" | "500" = "none";

const server: Server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== "/api/storage") {
    res.writeHead(404).end();
    return;
  }
  if (failMode === "500") {
    res.writeHead(500).end("内部错误");
    return;
  }
  const path = url.searchParams.get("path") ?? "";
  seenPaths.push(path);
  res.writeHead(200, { "Content-Type": "application/json" });
  if (path.endsWith("site.json")) {
    res.end(JSON.stringify({ basic: { title: "中枢实时标题" } }));
  } else if (path.endsWith("navigation.json")) {
    res.end(JSON.stringify({ navigationItems: [] })); // 空内容：应回退基线
  } else {
    res.end("null");
  }
});

let github: typeof import("@/lib/github");

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  process.env.STORAGE_ADAPTER = "http";
  process.env.NAVHUB_STORAGE_BASE_URL = "http://127.0.0.1:" + port;
  process.env.NAVHUB_STORAGE_COOLDOWN_MS = "0";
  vi.resetModules();
  github = await import("@/lib/github");
});

afterAll(async () => {
  delete process.env.STORAGE_ADAPTER;
  delete process.env.NAVHUB_STORAGE_BASE_URL;
  delete process.env.NAVHUB_STORAGE_COOLDOWN_MS;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  seenPaths.length = 0;
  failMode = "none";
  github.invalidateContentCache();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("新鲜读（绕过 Data Cache）", () => {
  it("中枢有数据：原样返回且 degraded=false", async () => {
    const out = await github.getFileContentFreshWithStatus<{ basic?: { title?: string } }>(SITE_PATH);
    expect(out.degraded).toBe(false);
    expect(out.data.basic?.title).toBe("中枢实时标题");
  });

  it("不写进程内缓存：两次新鲜读两次请求，普通读仍自走链路", async () => {
    await github.getFileContentFresh(SITE_PATH);
    await github.getFileContentFresh(SITE_PATH);
    expect(seenPaths).toHaveLength(2); // 新鲜读不吃微缓存

    seenPaths.length = 0;
    await github.getFileContent(SITE_PATH);
    expect(seenPaths).toHaveLength(1); // 普通读未被新鲜读污染，仍发起请求
    await github.getFileContent(SITE_PATH);
    expect(seenPaths).toHaveLength(1); // 普通读第二次命中自己的微缓存
  });

  it("中枢返回空导航：回退构建期基线且 degraded=true", async () => {
    const out = await github.getFileContentFreshWithStatus<{ navigationItems?: unknown[] }>(NAV_PATH);
    expect(out.degraded).toBe(true);
    expect(Array.isArray(out.data.navigationItems)).toBe(true);
    expect((out.data.navigationItems ?? []).length).toBeGreaterThan(0); // 基线非空
  });

  it("无基线文件返回 null：回 {} 且 degraded=true", async () => {
    const out = await github.getFileContentFreshWithStatus("src/navsphere/content/user-doc.json");
    expect(out).toEqual({ data: {}, degraded: true });
  });

  it("中枢 500：回退基线且 console.error 可见", async () => {
    failMode = "500";
    const error = vi.mocked(console.error);
    const site = await github.getFileContentFresh<{ basic?: { title?: string } }>(SITE_PATH);
    expect(site.basic?.title).toBe("NavSphere导航");
    expect(error).toHaveBeenCalled();
    expect(error.mock.calls[0][0]).toContain("[storage] 读取失败");
  });
});
