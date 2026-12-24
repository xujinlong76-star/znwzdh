/**
 * 线61 §5 守卫 G1–G12（线69 实施）：gate verdict 进程内缓存。
 *
 * 旧错复现（898b606c 旧代码）：五类探针零缓存，每请求 no-store
 * 打 hub——同段连打重复探针（G1/G6/G9）、hub 抖动时不存在页
 * fail-open 成软 200（G2）、旧 UUID 301 缺席降 308/壳（G3）。
 * 红探针证据见 verify-logs/cloud10-1225/69-gate-cache-impl/red-probe.log
 * （旧代码 4/4 红）。G5 在旧代码为绿，是特征锁定守卫，防新缓存
 * 把 fail-open 误缓存，不冒充先红。G9 的 gate 级断言在
 * detail-gate.test.ts IO 组。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cachedGateVerdict,
  GATE_BREAKER_OPEN_MS,
  GATE_CACHE_POOL_MAX,
  GATE_NOTFOUND_TTL_MS,
  GATE_REDIRECT_TTL_MS,
  GATE_SHORT_PASS_TTL_MS,
  GATE_SITE_PASS_TTL_MS,
  gateCachePoolSize,
  gateCacheStats,
  resetGateVerdictCacheForTests,
  setGateCacheClockForTests,
  SHORT_GATE_POLICY,
  SITE_GATE_POLICY,
  type GateLoadResult,
  type GateVerdict,
} from "../src/lib/gate-verdict-cache";

let now = 1_700_000_000_000;

function advanceSeconds(seconds: number): void {
  now += seconds * 1000;
}

function confirmed(verdict: GateVerdict): GateLoadResult {
  return { verdict, confirmed: true };
}

function transportFail(): GateLoadResult {
  return { verdict: "pass", confirmed: false, transportFailure: true };
}

beforeEach(() => {
  now = 1_700_000_000_000;
  resetGateVerdictCacheForTests();
  setGateCacheClockForTests(() => now);
});

afterEach(() => {
  setGateCacheClockForTests(null);
  resetGateVerdictCacheForTests();
  vi.restoreAllMocks();
});

describe("G1 重复探针计数：同键连打只探针一次", () => {
  it("同 segment 连打 3 次 loader 只调用 1 次，verdict 一致", async () => {
    const loader = vi.fn(async () => confirmed("pass"));
    for (let i = 0; i < 3; i++) {
      expect(await cachedGateVerdict("site", "site:baidu", SITE_GATE_POLICY, loader)).toBe("pass");
    }
    expect(loader).toHaveBeenCalledTimes(1);
    expect(gateCacheStats().hit).toBe(2);
  });
});

describe("G2 抖动态软200根治：stale notfound 顶住探针失败", () => {
  it("prime notfound 过期后探针失败仍回 notfound，不 fail-open", async () => {
    const loader = vi
      .fn()
      .mockResolvedValueOnce(confirmed("notfound"))
      .mockResolvedValue(transportFail());
    expect(await cachedGateVerdict("site", "site:nope", SITE_GATE_POLICY, loader)).toBe("notfound");
    advanceSeconds(31); // 过负缓存 TTL 30s，仍在 stale 窗口（+300s）内
    expect(await cachedGateVerdict("site", "site:nope", SITE_GATE_POLICY, loader)).toBe("notfound");
    expect(gateCacheStats().staleServed).toBe(1);
  });
});

describe("G3 抖动态 301 保全：stale redirect 顶住探针失败", () => {
  it("prime uuid redirect 过期后探针失败仍回 redirect", async () => {
    const redirect = { redirect: "/site/baidu" };
    const loader = vi
      .fn()
      .mockResolvedValueOnce(confirmed(redirect))
      .mockResolvedValue(transportFail());
    expect(await cachedGateVerdict("site", "site:uuid-1", SITE_GATE_POLICY, loader)).toEqual(redirect);
    advanceSeconds(86_401); // 过 redirect TTL 24h，仍在 stale 窗口（+3600s）内
    expect(await cachedGateVerdict("site", "site:uuid-1", SITE_GATE_POLICY, loader)).toEqual(redirect);
  });
});

describe("G4 负缓存与新建可达", () => {
  it("404 入缓存 30s 内不重探；31s 后重探，hub 改回 redirect 即回 redirect", async () => {
    const loader = vi
      .fn()
      .mockResolvedValueOnce(confirmed("notfound"))
      .mockResolvedValue(confirmed({ redirect: "/site/new-site" }));
    expect(await cachedGateVerdict("site", "site:new-site", SITE_GATE_POLICY, loader)).toBe("notfound");
    advanceSeconds(29);
    expect(await cachedGateVerdict("site", "site:new-site", SITE_GATE_POLICY, loader)).toBe("notfound");
    expect(loader).toHaveBeenCalledTimes(1);
    advanceSeconds(2);
    expect(await cachedGateVerdict("site", "site:new-site", SITE_GATE_POLICY, loader)).toEqual({
      redirect: "/site/new-site",
    });
    expect(loader).toHaveBeenCalledTimes(2);
  });
});

describe("G5 fail-open 不缓存（特征锁定，旧代码亦绿）", () => {
  it("探针先失败回 pass，hub 恢复回 404 后立即回 notfound", async () => {
    const loader = vi
      .fn()
      .mockResolvedValueOnce(transportFail())
      .mockResolvedValue(confirmed("notfound"));
    expect(await cachedGateVerdict("site", "site:flaky", SITE_GATE_POLICY, loader)).toBe("pass");
    expect(await cachedGateVerdict("site", "site:flaky", SITE_GATE_POLICY, loader)).toBe("notfound");
    expect(loader).toHaveBeenCalledTimes(2);
  });
});

describe("G6 inflight 合并", () => {
  it("同键 10 并发只发一次探针，10 个 verdict 一致", async () => {
    let release: ((value: GateLoadResult) => void) | undefined;
    const loader = vi.fn(
      () =>
        new Promise<GateLoadResult>((resolve) => {
          release = resolve;
        }),
    );
    const pending = Array.from({ length: 10 }, () =>
      cachedGateVerdict("site", "site:hot", SITE_GATE_POLICY, loader),
    );
    expect(loader).toHaveBeenCalledTimes(1);
    release!(confirmed("pass"));
    expect(await Promise.all(pending)).toEqual(Array(10).fill("pass"));
    expect(loader).toHaveBeenCalledTimes(1);
  });
});

describe("G7 熔断", () => {
  it("连续 5 次传输失败后第 6 次不发探针；15s 后 half-open 试探成功闭合", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const failLoader = vi.fn(async () => transportFail());
    for (let i = 0; i < 5; i++) {
      expect(
        await cachedGateVerdict("site", `site:down-${i}`, SITE_GATE_POLICY, failLoader),
      ).toBe("pass");
    }
    expect(failLoader).toHaveBeenCalledTimes(5);
    expect(gateCacheStats().breakerOpened).toBe(1);

    // 熔断打开期间：不发探针，无 stale 回 fail-open
    expect(await cachedGateVerdict("site", "site:down-6", SITE_GATE_POLICY, failLoader)).toBe("pass");
    expect(failLoader).toHaveBeenCalledTimes(5);

    // 15s 后放行 1 个试探，成功闭合；之后 miss 正常探针
    advanceSeconds(GATE_BREAKER_OPEN_MS / 1000 + 1);
    const okLoader = vi.fn(async () => confirmed("pass"));
    expect(await cachedGateVerdict("site", "site:back", SITE_GATE_POLICY, okLoader)).toBe("pass");
    expect(okLoader).toHaveBeenCalledTimes(1);
    expect(await cachedGateVerdict("site", "site:back-2", SITE_GATE_POLICY, okLoader)).toBe("pass");
    expect(okLoader).toHaveBeenCalledTimes(2);
  });

  it("half-open 试探失败再开 15s；熔断期间有 stale 回 stale", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // prime 一个 notfound 并让它过期进 stale 窗口
    const prime = vi.fn(async () => confirmed("notfound"));
    expect(await cachedGateVerdict("site", "site:stale-key", SITE_GATE_POLICY, prime)).toBe("notfound");
    advanceSeconds(31);

    const failLoader = vi.fn(async () => transportFail());
    for (let i = 0; i < 5; i++) {
      await cachedGateVerdict("probe", `probe:/x/${i}`, SHORT_GATE_POLICY, failLoader);
    }
    // 熔断期间 stale 顶住，不发探针
    const staleLoader = vi.fn(async () => transportFail());
    expect(await cachedGateVerdict("site", "site:stale-key", SITE_GATE_POLICY, staleLoader)).toBe("notfound");
    expect(staleLoader).not.toHaveBeenCalled();

    // half-open 试探失败 → 再开窗口，紧接着的请求仍不发探针
    advanceSeconds(GATE_BREAKER_OPEN_MS / 1000 + 1);
    expect(await cachedGateVerdict("site", "site:probe-1", SITE_GATE_POLICY, failLoader)).toBe("pass");
    const callsAfterProbe = failLoader.mock.calls.length;
    expect(await cachedGateVerdict("site", "site:probe-2", SITE_GATE_POLICY, failLoader)).toBe("pass");
    expect(failLoader.mock.calls.length).toBe(callsAfterProbe);
  });
});

describe("G8 内存上限与 LRU", () => {
  it("灌入上限+100 个随机段池大小 ≤ 上限，反复命中的热键不被淘汰", async () => {
    const max = GATE_CACHE_POOL_MAX.mpcat;
    const loader = vi.fn(async () => confirmed("pass"));
    await cachedGateVerdict("mpcat", "mpcat:hot", SHORT_GATE_POLICY, loader);
    for (let i = 0; i < max + 100; i++) {
      await cachedGateVerdict("mpcat", `mpcat:rand-${i}`, SHORT_GATE_POLICY, loader);
      if (i % 10 === 0) {
        // 热键反复命中触碰 LRU
        await cachedGateVerdict("mpcat", "mpcat:hot", SHORT_GATE_POLICY, loader);
      }
    }
    expect(gateCachePoolSize("mpcat")).toBeLessThanOrEqual(max);
    const callsBefore = loader.mock.calls.length;
    expect(await cachedGateVerdict("mpcat", "mpcat:hot", SHORT_GATE_POLICY, loader)).toBe("pass");
    expect(loader.mock.calls.length).toBe(callsBefore); // 热键仍在缓存
    // 最早的随机段已被淘汰，重打须重探
    await cachedGateVerdict("mpcat", "mpcat:rand-0", SHORT_GATE_POLICY, loader);
    expect(loader.mock.calls.length).toBe(callsBefore + 1);
  });
});

describe("G10 TTL 分档边界与 stale 上限", () => {
  it("推进 301s：pass 重探、redirect 不重探；推进 86401s redirect 重探", async () => {
    const passLoader = vi.fn(async () => confirmed("pass"));
    const redirectLoader = vi.fn(async () => confirmed({ redirect: "/site/baidu" }));
    await cachedGateVerdict("site", "site:baidu", SITE_GATE_POLICY, passLoader);
    await cachedGateVerdict("site", "site:uuid-2", SITE_GATE_POLICY, redirectLoader);
    advanceSeconds(301);
    await cachedGateVerdict("site", "site:baidu", SITE_GATE_POLICY, passLoader);
    await cachedGateVerdict("site", "site:uuid-2", SITE_GATE_POLICY, redirectLoader);
    expect(passLoader).toHaveBeenCalledTimes(2);
    expect(redirectLoader).toHaveBeenCalledTimes(1);
    advanceSeconds(86_401 - 301);
    await cachedGateVerdict("site", "site:uuid-2", SITE_GATE_POLICY, redirectLoader);
    expect(redirectLoader).toHaveBeenCalledTimes(2);
  });

  it("超 stale 上限后探针失败回 fail-open（不无限顶旧判定）", async () => {
    const loader = vi
      .fn()
      .mockResolvedValueOnce(confirmed("notfound"))
      .mockResolvedValue(transportFail());
    expect(await cachedGateVerdict("site", "site:gone", SITE_GATE_POLICY, loader)).toBe("notfound");
    advanceSeconds(331); // 负缓存 TTL 30s + stale 300s 已过
    expect(await cachedGateVerdict("site", "site:gone", SITE_GATE_POLICY, loader)).toBe("pass");
  });
});

describe("G11 slug 冻结耦合（文档型守卫）", () => {
  it("redirect TTL 24h > pass TTL，且分档常量与线61 §2.2 一致", () => {
    // redirect 长 TTL 的前提是 slug 冻结（update 忽略 patch.slug）；
    // 若冻结被推翻，本测试与 GATE_REDIRECT_TTL_MS 旁注须同步改，
    // redirect TTL 降到 pass 档。改这里先读 gate-verdict-cache.ts 旁注。
    expect(GATE_REDIRECT_TTL_MS).toBe(86_400_000);
    expect(GATE_SITE_PASS_TTL_MS).toBe(300_000);
    expect(GATE_NOTFOUND_TTL_MS).toBe(30_000);
    expect(GATE_SHORT_PASS_TTL_MS).toBe(60_000);
    expect(GATE_REDIRECT_TTL_MS).toBeGreaterThan(GATE_SITE_PASS_TTL_MS);
    expect(GATE_CACHE_POOL_MAX).toEqual({
      site: 4_096,
      probe: 1_024,
      category: 512,
      tags: 1_024,
      mpcat: 64,
      similar: 512,
    });
  });
});

describe("G12 大小写键隔离", () => {
  it("site:ABC（redirect）与 site:abc（pass）verdict 不串、各自探针一次", async () => {
    const upperLoader = vi.fn(async () => confirmed({ redirect: "/site/abc" }));
    const lowerLoader = vi.fn(async () => confirmed("pass"));
    expect(await cachedGateVerdict("site", "site:ABC", SITE_GATE_POLICY, upperLoader)).toEqual({
      redirect: "/site/abc",
    });
    expect(await cachedGateVerdict("site", "site:abc", SITE_GATE_POLICY, lowerLoader)).toBe("pass");
    // 重打命中各自缓存，不串话、不重探
    expect(await cachedGateVerdict("site", "site:ABC", SITE_GATE_POLICY, upperLoader)).toEqual({
      redirect: "/site/abc",
    });
    expect(await cachedGateVerdict("site", "site:abc", SITE_GATE_POLICY, lowerLoader)).toBe("pass");
    expect(upperLoader).toHaveBeenCalledTimes(1);
    expect(lowerLoader).toHaveBeenCalledTimes(1);
  });

  it("bypassCache（键段超长帽）不入缓存、每次走探针", async () => {
    const loader = vi.fn(async () => confirmed("notfound"));
    const longKey = "site:" + "x".repeat(300);
    for (let i = 0; i < 2; i++) {
      expect(
        await cachedGateVerdict("site", longKey, SITE_GATE_POLICY, loader, { bypassCache: true }),
      ).toBe("notfound");
    }
    expect(loader).toHaveBeenCalledTimes(2);
    expect(gateCachePoolSize("site")).toBe(0);
  });
});
