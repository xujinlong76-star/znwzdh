/**
 * 公开读代理缓存/有界等待守卫（2026-12-23 sites 链路超时优化）：
 * 线上实测 /api/sites?limit=5 约 3.1s、limit=1000 约 7.8s、health 约 7.4s，
 * 中枢降级时每请求无缓存直打中枢、等满 30s 才 504 hub_upstream_timeout。
 * 口径（参照 #1316 有界等待）：200 文本响应进进程内缓存；新鲜期直接命中；
 * 过期后只等有界窗口，超时先供 stale、底层请求后台填充缓存；
 * 上游超时/不可用/5xx 时 stale-if-error 兜底，冷缓存仍如实 504/502。
 */
import { describe, expect, it, vi, beforeEach, afterAll, beforeAll } from "vitest";
import { createServer, type Server } from "node:http";
import { proxyHubRead, __resetHubReadCacheForTests } from "@/lib/hub-read-proxy";

let hits = 0;
let mode: "ok" | "slow" | "error500" = "ok";
let version = 1;

const server: Server = createServer((req, res) => {
  hits += 1;
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (mode === "slow") return; // 黑洞：连上不回包
  if (mode === "error500") {
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "boom" }));
    return;
  }
  if (url.pathname === "/api/sites/x") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "max-age=60" });
    res.end(JSON.stringify({ site: "x" }));
    return;
  }
  if (url.pathname === "/api/sites") {
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "max-age=60", ETag: '"v' + version + '"' });
    res.end(JSON.stringify({ sites: [{ id: "s" + version }] }));
    return;
  }
  res.writeHead(404).end();
});

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  process.env.NAVHUB_STORAGE_BASE_URL = "http://127.0.0.1:" + port;
});

afterAll(async () => {
  (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  hits = 0;
  mode = "ok";
  version = 1;
  delete process.env.NAVHUB_HUB_TIMEOUT_MS;
  __resetHubReadCacheForTests();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

const req = (q = "") => new Request("http://localhost:3000/api/sites" + q);

describe("proxyHubRead 缓存与有界等待", () => {
  it("新鲜期命中缓存：第二次不打中枢，x-hub-cache=hit", async () => {
    const first = await proxyHubRead(req("?limit=5"), ["sites"]);
    expect(first.status).toBe(200);
    const second = await proxyHubRead(req("?limit=5"), ["sites"]);
    expect(second.status).toBe(200);
    expect(second.headers.get("x-hub-cache")).toBe("hit");
    expect(await second.json()).toEqual({ sites: [{ id: "s1" }] });
    expect(hits).toBe(1);
  });

  it("不同查询串不串缓存", async () => {
    await proxyHubRead(req("?limit=5"), ["sites"]);
    version = 2;
    const other = await proxyHubRead(req("?limit=6"), ["sites"]);
    expect(await other.json()).toEqual({ sites: [{ id: "s2" }] });
    expect(hits).toBe(2);
  });

  it("缓存键段边界无歧义：含 ? 的段不命中查询串缓存、走段校验 403", async () => {
    const first = await proxyHubRead(
      new Request("http://localhost:3000/api/sites/x?y=1"),
      ["sites", "x"],
    );
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ site: "x" });
    // 段 'x?y=1' 无查询串：旧键与上条同为 sites/x?y=1 会误命中缓存；
    // 新键不撞，必须回源并被段校验拒绝，不得供出上条载荷。
    const forged = await proxyHubRead(
      new Request("http://localhost:3000/api/sites/x%3Fy%3D1"),
      ["sites", "x?y=1"],
    );
    expect(forged.status).toBe(403);
    expect(forged.headers.get("x-hub-cache")).toBeNull();
    expect(hits).toBe(1);
  });

  it("过期后上游黑洞：有界等待内供 stale，不等满上游超时", async () => {
    process.env.NAVHUB_HUB_READ_FRESH_MS = "1";
    process.env.NAVHUB_HUB_READ_STALE_WAIT_MS = "120";
    try {
      await proxyHubRead(req("?limit=5"), ["sites"]);
      await new Promise((r) => setTimeout(r, 10));
      mode = "slow";
      const started = Date.now();
      const res = await proxyHubRead(req("?limit=5"), ["sites"]);
      expect(Date.now() - started).toBeLessThan(1500);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-hub-cache")).toBe("stale");
      expect(res.headers.get("cache-control")).toContain("no-store");
      expect(await res.json()).toEqual({ sites: [{ id: "s1" }] });
    } finally {
      delete process.env.NAVHUB_HUB_READ_FRESH_MS;
      delete process.env.NAVHUB_HUB_READ_STALE_WAIT_MS;
    }
  });

  it("上游 5xx 且有 stale：stale-if-error 兜底而非透传 500", async () => {
    process.env.NAVHUB_HUB_READ_FRESH_MS = "1";
    try {
      await proxyHubRead(req("?limit=5"), ["sites"]);
      await new Promise((r) => setTimeout(r, 10));
      mode = "error500";
      const res = await proxyHubRead(req("?limit=5"), ["sites"]);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-hub-cache")).toBe("stale-if-error");
      expect(await res.json()).toEqual({ sites: [{ id: "s1" }] });
    } finally {
      delete process.env.NAVHUB_HUB_READ_FRESH_MS;
    }
  });

  it("冷缓存上游超时仍如实 504 hub_upstream_timeout（不造假数据）", async () => {
    process.env.NAVHUB_HUB_TIMEOUT_MS = "150";
    mode = "slow";
    try {
      const res = await proxyHubRead(req("?limit=9"), ["sites"]);
      expect(res.status).toBe(504);
      expect(await res.json()).toMatchObject({ code: "hub_upstream_timeout" });
    } finally {
      delete process.env.NAVHUB_HUB_TIMEOUT_MS;
    }
  });
});
