/**
 * 公开只读代理（hub-read-proxy）：
 * 起一个真实 node:http 假中枢，验证：
 *   1. /api/sites、/api/categories、/api/hotlist 查询串原样透传，状态码与
 *      响应体原样回传，中枢的 cache-control / etag 透传给浏览器；
 *   2. [id] 与 [id]/similar 路径段逐段编码（空格等字符不改写 URL 结构）；
 *   3. 上游 404 原样透传（不是代理自己造的 404）；
 *   4. 条件请求（if-none-match）命中时上游 304 → 代理回 304 空体；
 *   5. 上游空体 → 代理补 '{}'，前端 JSON.parse 不炸；
 *   6. Authorization 绝不转发；X-Forwarded-For 只透传规范化后的条目；
 *   7. 中枢连不上 → 502 hub_upstream_unavailable；中枢超时 → 504
 *      hub_upstream_timeout（与 /api/hub 代理的三态口径一致）。
 */
import { describe, expect, it, vi, beforeEach, afterAll, beforeAll } from "vitest";
import { createServer, type Server } from "node:http";
import { proxyHubRead, __resetHubReadCacheForTests } from "@/lib/hub-read-proxy";

/* ---------------- 假中枢 ---------------- */

let lastRequest: { url: string; headers: Record<string, string | string[] | undefined> } | null = null;

const server: Server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  lastRequest = { url: req.url ?? "", headers: { ...req.headers } };
  const json = (status: number, body: unknown, extra: Record<string, string> = {}) => {
    res.writeHead(status, { "Content-Type": "application/json", ...extra });
    res.end(JSON.stringify(body));
  };
  if (url.pathname === "/api/sites" && url.searchParams.get("slow") === "1") {
    // 超时用例：接受连接但永不响应，等代理的 deadline 掐断
    return;
  }
  if (url.pathname === "/api/sites") {
    if (req.headers["if-none-match"] === '"v1"') {
      res.writeHead(304, { ETag: '"v1"', "Cache-Control": "max-age=60" });
      res.end();
      return;
    }
    if (url.searchParams.get("limited") === "1") {
      // 中枢限流形态：429 + Retry-After/x-ratelimit-* + x-request-id（回显请求关联头）
      json(429, { error: "请求过于频繁，请稍后再试" }, {
        "Retry-After": "42",
        "X-Request-Id": String(req.headers["x-request-id"] ?? "hub-generated-id"),
        "X-RateLimit-Limit": "60",
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": "42",
      });
      return;
    }
    json(200, { sites: [{ id: "s1", title: "站一" }], query: url.searchParams.toString() }, { "Cache-Control": "max-age=60", ETag: '"v1"' });
    return;
  }
  const siteMatch = url.pathname.match(/^\/api\/sites\/([^/]+)(\/similar)?$/);
  if (siteMatch) {
    const id = decodeURIComponent(siteMatch[1]);
    if (id === "missing") {
      json(404, { error: "站点不存在" });
      return;
    }
    if (id === "empty") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end();
      return;
    }
    if (siteMatch[2] === "/similar") {
      json(200, { similar: [{ id: "s2", title: "站二" }] });
      return;
    }
    json(200, { id, title: "站 " + id });
    return;
  }
  if (url.pathname === "/api/categories") {
    json(200, { categories: [{ id: "c1", title: "类目一" }] });
    return;
  }
  if (url.pathname === "/api/hotlist") {
    json(200, { ok: true, sources: [] });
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
  vi.resetModules();
  (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  __resetHubReadCacheForTests();
  lastRequest = null;
  delete process.env.NAVHUB_HUB_TIMEOUT_MS;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

async function readJson(res: Response): Promise<unknown> {
  return JSON.parse(await res.text());
}

describe("proxyHubRead", () => {
  it("sites 列表：查询串透传，状态/体/缓存头原样回传", async () => {
    const res = await proxyHubRead(
      new Request("http://localhost:3000/api/sites?limit=5&offset=10"),
      ["sites"],
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("max-age=60");
    expect(res.headers.get("etag")).toBe('"v1"');
    expect(await readJson(res)).toEqual({
      sites: [{ id: "s1", title: "站一" }],
      query: "limit=5&offset=10",
    });
    expect(lastRequest?.url).toBe("/api/sites?limit=5&offset=10");
  });

  it("sites [id] 与 similar：路径段逐段编码", async () => {
    const one = await proxyHubRead(new Request("http://localhost:3000/api/sites/s1"), ["sites", "s1"]);
    expect(one.status).toBe(200);
    expect(await readJson(one)).toEqual({ id: "s1", title: "站 s1" });
    expect(lastRequest?.url).toBe("/api/sites/s1");

    const sim = await proxyHubRead(new Request("http://localhost:3000/api/sites/s1/similar"), ["sites", "s1", "similar"]);
    expect(sim.status).toBe(200);
    expect(await readJson(sim)).toEqual({ similar: [{ id: "s2", title: "站二" }] });
    expect(lastRequest?.url).toBe("/api/sites/s1/similar");

    const spaced = await proxyHubRead(new Request("http://localhost:3000/api/sites/a%20b"), ["sites", "a b"]);
    expect(spaced.status).toBe(200);
    expect(lastRequest?.url).toBe("/api/sites/a%20b");
  });

  it("categories 与 hotlist：200 原样回传", async () => {
    const cats = await proxyHubRead(new Request("http://localhost:3000/api/categories"), ["categories"]);
    expect(cats.status).toBe(200);
    expect(await readJson(cats)).toEqual({ categories: [{ id: "c1", title: "类目一" }] });

    const hot = await proxyHubRead(new Request("http://localhost:3000/api/hotlist"), ["hotlist"]);
    expect(hot.status).toBe(200);
    expect(await readJson(hot)).toEqual({ ok: true, sources: [] });
  });

  it("上游 404 原样透传（不是代理自己造的 404）", async () => {
    const res = await proxyHubRead(new Request("http://localhost:3000/api/sites/missing"), ["sites", "missing"]);
    expect(res.status).toBe(404);
    expect(await readJson(res)).toEqual({ error: "站点不存在" });
  });

  it("条件请求命中：上游 304 → 代理回 304 空体", async () => {
    const res = await proxyHubRead(
      new Request("http://localhost:3000/api/sites", { headers: { "if-none-match": '"v1"' } }),
      ["sites"],
    );
    expect(res.status).toBe(304);
    expect(await res.text()).toBe("");
    expect(res.headers.get("etag")).toBe('"v1"');
  });

  it("上游空体 → 代理补 '{}'", async () => {
    const res = await proxyHubRead(new Request("http://localhost:3000/api/sites/empty"), ["sites", "empty"]);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("{}");
  });

  it("Authorization 绝不转发；X-Forwarded-For 只透传规范化条目", async () => {
    const res = await proxyHubRead(
      new Request("http://localhost:3000/api/sites", {
        headers: {
          authorization: "Bearer secret-should-not-forward",
          "x-forwarded-for": "1.2.3.4, garbage!!!",
        },
      }),
      ["sites"],
    );
    expect(res.status).toBe(200);
    expect(lastRequest?.headers["authorization"]).toBeUndefined();
    expect(lastRequest?.headers["x-forwarded-for"]).toBe("1.2.3.4");
  });

  // 2026-12-20 P1：429 退避头与请求关联头此前在代理层被丢弃。
  it("上游 429：Retry-After/x-ratelimit-*/x-request-id 透传，关联头转发到中枢", async () => {
    const res = await proxyHubRead(
      new Request("http://localhost:3000/api/sites?limited=1", {
        headers: {
          "x-request-id": "client-req-1220",
          traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
        },
      }),
      ["sites"],
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("42");
    expect(res.headers.get("x-request-id")).toBe("client-req-1220");
    expect(res.headers.get("x-ratelimit-limit")).toBe("60");
    expect(res.headers.get("x-ratelimit-remaining")).toBe("0");
    expect(res.headers.get("x-ratelimit-reset")).toBe("42");
    expect(lastRequest?.headers["x-request-id"]).toBe("client-req-1220");
    expect(lastRequest?.headers["traceparent"]).toBe(
      "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    );
  });

  it("中枢连不上 → 502 hub_upstream_unavailable", async () => {
    const prev = process.env.NAVHUB_STORAGE_BASE_URL;
    process.env.NAVHUB_STORAGE_BASE_URL = "http://127.0.0.1:1";
    try {
      const res = await proxyHubRead(new Request("http://localhost:3000/api/sites"), ["sites"]);
      expect(res.status).toBe(502);
      expect(await readJson(res)).toMatchObject({ code: "hub_upstream_unavailable", retryable: true });
    } finally {
      process.env.NAVHUB_STORAGE_BASE_URL = prev;
    }
  });

  it("中枢超时 → 504 hub_upstream_timeout（不是 502“不可用”）", async () => {
    process.env.NAVHUB_HUB_TIMEOUT_MS = "150";
    try {
      const res = await proxyHubRead(new Request("http://localhost:3000/api/sites?slow=1"), ["sites"]);
      expect(res.status).toBe(504);
      expect(await readJson(res)).toMatchObject({ code: "hub_upstream_timeout", retryable: true });
    } finally {
      delete process.env.NAVHUB_HUB_TIMEOUT_MS;
    }
  });
});
