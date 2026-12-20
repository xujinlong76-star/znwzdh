/**
 * /api/search 进程内短时缓存语义守卫。
 *
 * 锁三点：TTL 过期失效、容量上限 FIFO 淘汰、不同查询串互不串味；
 * 再断言路由接线（app/api/search/route.ts）真的用了缓存且不跟随重定向，
 * 防止后人改路由时把缓存悄悄丢掉。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SEARCH_CACHE_MAX_ENTRIES,
  SEARCH_CACHE_TTL_MS,
  SearchResponseCache,
} from "@/lib/search-response-cache";

const HERE = dirname(fileURLToPath(import.meta.url));

// 路由真执行测试用：只 mock 出站 guardedFetch 层，hub-proxy/缓存/路由本体全真跑。
const mocks = vi.hoisted(() => {
  class SsrfBlockedError extends Error {}
  return { guardedFetch: vi.fn(), SsrfBlockedError };
});

vi.mock("@/lib/ssrf-guard", () => ({
  buildPinnedHubUrl: (baseUrl: string, segments: string[], query: string) =>
    new URL("/api/" + segments.join("/") + query, baseUrl),
  guardedFetch: mocks.guardedFetch,
  hubGuardOptions: () => ({}),
  SsrfBlockedError: mocks.SsrfBlockedError,
}));

function repoRoot(): string {
  const candidates = [resolve(HERE, "..", "..", ".."), resolve(HERE, "..", "..")];
  const hit = candidates.find((p) => existsSync(join(p, "apps", "api", "src", "routes", "copilot.ts")));
  if (!hit) throw new Error("无法定位仓库根目录（候选：" + candidates.join(" | ") + "）");
  return hit;
}

describe("SearchResponseCache：TTL 与容量", () => {
  it("命中返回同一对象，未命中返回 undefined", () => {
    const cache = new SearchResponseCache();
    expect(cache.get("q=AI")).toBeUndefined();
    const body = { hits: [] };
    cache.set("q=AI", body, 1000);
    expect(cache.get("q=AI", 1000)).toBe(body);
  });

  it("超过 TTL 后失效并清掉条目", () => {
    const cache = new SearchResponseCache();
    cache.set("q=AI", { hits: [] }, 1000);
    expect(cache.get("q=AI", 1000 + SEARCH_CACHE_TTL_MS)).toEqual({ hits: [] });
    expect(cache.get("q=AI", 1000 + SEARCH_CACHE_TTL_MS + 1)).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("满了以后淘汰最旧的条目，新键照常写入", () => {
    const cache = new SearchResponseCache(SEARCH_CACHE_TTL_MS, 3);
    cache.set("q=a", 1, 1000);
    cache.set("q=b", 2, 1001);
    cache.set("q=c", 3, 1002);
    expect(cache.size).toBe(3);
    cache.set("q=d", 4, 1003);
    expect(cache.size).toBe(3);
    expect(cache.get("q=a", 1003)).toBeUndefined();
    expect(cache.get("q=b", 1003)).toBe(2);
    expect(cache.get("q=d", 1003)).toBe(4);
  });

  it("同名键复写不触发淘汰、刷新时间戳", () => {
    const cache = new SearchResponseCache(SEARCH_CACHE_TTL_MS, 2);
    cache.set("q=a", 1, 1000);
    cache.set("q=b", 2, 1001);
    cache.set("q=a", 10, 2000);
    expect(cache.size).toBe(2);
    expect(cache.get("q=a", 2000 + SEARCH_CACHE_TTL_MS)).toBe(10);
  });

  it("不同查询串互不串味（含个性化参数天然分键）", () => {
    const cache = new SearchResponseCache();
    cache.set("q=AI", { who: "anon" }, 1000);
    cache.set("q=AI&anonId=x", { who: "x" }, 1000);
    expect(cache.get("q=AI", 1000)).toEqual({ who: "anon" });
    expect(cache.get("q=AI&anonId=x", 1000)).toEqual({ who: "x" });
  });

  it("默认 TTL 与容量与中枢 max-age=20 对齐", () => {
    expect(SEARCH_CACHE_TTL_MS).toBe(20_000);
    expect(SEARCH_CACHE_MAX_ENTRIES).toBe(200);
  });
});

describe("搜索路由接线：缓存与重定向上限", () => {
  it("路由读缓存、写缓存、不跟随重定向", () => {
    const route = readFileSync(
      join(repoRoot(), "apps/web-overlay/src/app/api/search/route.ts"),
      "utf8",
    );
    expect(route).toContain("searchResponseCache.get(");
    expect(route).toContain("searchResponseCache.set(");
    expect(route).toContain("maxRedirects: 0");
    // 只缓存 200：set 必须在 res.ok 判定之后，错误分支不写缓存
    expect(route.indexOf("if (!res.ok)")).toBeLessThan(route.indexOf("searchResponseCache.set("));
  });

  it("镜像路由与事实源逐字节一致", () => {
    const root = repoRoot();
    const overlay = readFileSync(join(root, "apps/web-overlay/src/app/api/search/route.ts"), "utf8");
    const mirror = readFileSync(join(root, "apps/web/src/app/api/search/route.ts"), "utf8");
    expect(mirror).toBe(overlay);
  });
});

describe("搜索路由真执行：缓存命中/不缓存错误/三态错误码", () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.guardedFetch.mockReset();
  });

  function okResponse(body: unknown) {
    // mock 须与真 Response 同形：路由会读 res.headers 透传关联头
    return {
      response: {
        ok: true,
        status: 200,
        headers: new Headers({ "x-request-id": "search-req-1220" }),
        json: async () => body,
      },
    };
  }

  it("首次回源并写缓存，第二次同查询串 HIT 且不再回源", async () => {
    const { GET } = await import("@/app/api/search/route");
    mocks.guardedFetch.mockResolvedValue(okResponse({ hits: [{ id: "r178-a" }] }));
    const req = () => new Request("http://localhost/api/search?q=r178-cache-hit");
    const first = await GET(req());
    expect(first.status).toBe(200);
    expect(first.headers.get("x-search-cache")).toBeNull();
    // 上游 x-request-id 透传（2026-12-20 P1：代理曾丢关联头）
    expect(first.headers.get("x-request-id")).toBe("search-req-1220");
    expect(await first.json()).toEqual({ hits: [{ id: "r178-a" }] });
    expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
    // 不跟随重定向：guardedFetch 选项必须带 maxRedirects: 0
    expect(mocks.guardedFetch.mock.calls[0][1]).toMatchObject({ maxRedirects: 0 });
    const second = await GET(req());
    expect(second.status).toBe(200);
    expect(second.headers.get("x-search-cache")).toBe("HIT");
    expect(await second.json()).toEqual({ hits: [{ id: "r178-a" }] });
    expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
  });

  it("非 200 不进缓存：同查询串第二次仍回源", async () => {
    const { GET } = await import("@/app/api/search/route");
    mocks.guardedFetch.mockResolvedValue({
      response: {
        ok: false,
        status: 503,
        headers: new Headers({ "retry-after": "7", "x-request-id": "search-err-1220" }),
        json: async () => ({}),
      },
    });
    const req = () => new Request("http://localhost/api/search?q=r178-no-cache-err");
    const first = await GET(req());
    expect(first.status).toBe(503);
    // 上游退避/关联头透传（2026-12-20 P1）
    expect(first.headers.get("retry-after")).toBe("7");
    expect(first.headers.get("x-request-id")).toBe("search-err-1220");
    expect(await first.json()).toEqual({ error: "Search failed", status: 503 });
    const second = await GET(req());
    expect(second.status).toBe(503);
    expect(mocks.guardedFetch).toHaveBeenCalledTimes(2);
  });

  it("上游超时 → 504 search_upstream_timeout（可重试）", async () => {
    const { GET } = await import("@/app/api/search/route");
    mocks.guardedFetch.mockRejectedValue(
      Object.assign(new Error("timed out"), { name: "TimeoutError" }),
    );
    const res = await GET(new Request("http://localhost/api/search?q=r178-timeout"));
    expect(res.status).toBe(504);
    const body = await res.json();
    expect(body.code).toBe("search_upstream_timeout");
    expect(body.retryable).toBe(true);
  });

  it("SSRF 拦截 → 403，不写成上游故障", async () => {
    const { GET } = await import("@/app/api/search/route");
    mocks.guardedFetch.mockRejectedValue(new mocks.SsrfBlockedError("blocked"));
    const res = await GET(new Request("http://localhost/api/search?q=r178-ssrf"));
    expect(res.status).toBe(403);
  });

  it("其他上游错误 → 502 Backend unreachable，不回显细节", async () => {
    const { GET } = await import("@/app/api/search/route");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mocks.guardedFetch.mockRejectedValue(new Error("connect ECONNREFUSED 127.0.0.1:8787"));
      const res = await GET(new Request("http://localhost/api/search?q=r178-unreachable"));
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: "Backend unreachable" });
    } finally {
      spy.mockRestore();
    }
  });
});
