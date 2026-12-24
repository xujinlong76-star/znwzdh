/**
 * 降级搜索结果不进 20s 缓存守卫（线64 缺口一第四点，线72 实施）。
 *
 * 语义通道超时/熔断时中枢以 200 返回词法降级结果并带 degradedChannels
 * 标记；若进 BFF 20s 进程内缓存，故障恢复后仍回放降级结果 20s。
 * 本文件锁：SearchResponseCache.set 见 degraded 标记直接不存，
 * 正常响应照常缓存（与 search-route-cache.test.ts 的 TTL 语义互补）。
 */
import { describe, expect, it } from "vitest";
import { SearchResponseCache } from "@/lib/search-response-cache";

describe("SearchResponseCache：降级结果不缓存", () => {
  it("degradedChannels 非空的响应不进缓存", () => {
    const cache = new SearchResponseCache();
    cache.set("q=a", { hits: [], degradedChannels: ["semantic"] }, 1000);
    expect(cache.get("q=a", 1000)).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("channelTimings.semanticDegraded 标记同样不进缓存（双标记任一命中）", () => {
    const cache = new SearchResponseCache();
    cache.set(
      "q=b",
      { hits: [], channelTimings: { semanticDegraded: "circuit-open" } },
      1000,
    );
    expect(cache.get("q=b", 1000)).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("正常响应照常缓存；降级复写不污染已有正常条目", () => {
    const cache = new SearchResponseCache();
    const normal = { hits: [{ id: "x" }] };
    cache.set("q=c", normal, 1000);
    expect(cache.get("q=c", 1000)).toBe(normal);
    cache.set("q=c", { hits: [], degradedChannels: ["semantic"] }, 2000);
    expect(cache.get("q=c", 2000)).toBe(normal);
  });

  it("degradedChannels 为空数组视为正常响应，照常缓存", () => {
    const cache = new SearchResponseCache();
    const body = { hits: [], degradedChannels: [] as string[] };
    cache.set("q=d", body, 1000);
    expect(cache.get("q=d", 1000)).toBe(body);
  });
});
