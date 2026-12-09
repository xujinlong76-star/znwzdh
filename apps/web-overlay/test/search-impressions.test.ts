/**
 * 搜索曝光上报守卫（P1-1 1e 前端补数）。
 *
 * 真实缺陷（改动前）：impression 只有服务端 kind 定义，前端零发送——
 * query→site CTR 的曝光分母不存在，只能用搜索次数凑。主搜索路径的点击
 * 也不带 position（仅 hot-view 带），位置偏差校正没有数据。
 *
 * 锁四件事：
 *   1. 曝光请求体带 query / channel / position 且不带空字段，脏值收敛；
 *   2. 同一 (query, site) 在一次会话内只发一次（防重渲染灌爆分母）；
 *   3. 单次最多发前 10 条（与 /api/events 120/min 限流相容）；
 *   4. 上报 fire-and-forget：投递失败不冒泡、不进点击出箱（曝光可丢）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildImpressionEventBody,
  reportImpressions,
  resetImpressionDedupeForTest,
} from "../src/lib/navhub-api";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetImpressionDedupeForTest();
});

describe("buildImpressionEventBody", () => {
  it("带 query/channel/position 且不带多余空字段", () => {
    expect(
      buildImpressionEventBody("site-a", { query: " github ", channel: "exact", position: 3 }),
    ).toEqual({ kind: "impression", siteId: "site-a", query: "github", channel: "exact", position: 3 });
    expect(buildImpressionEventBody("site-a")).toEqual({ kind: "impression", siteId: "site-a" });
  });

  it("脏值收敛：未知通道丢弃、位置越界钳制、query 截断", () => {
    const body = buildImpressionEventBody("site-a", {
      query: "x".repeat(300),
      channel: "bogus",
      position: 9999,
    });
    expect(body.channel).toBeUndefined();
    expect(body.position).toBe(200);
    expect(String(body.query).length).toBe(200);
    expect(buildImpressionEventBody("site-a", { position: 0 }).position).toBeUndefined();
  });
});

describe("reportImpressions", () => {
  it("同 (query, site) 会话内只发一次；换 query 可再发", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => ({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const items = [
      { siteId: "site-a", position: 1, channel: "exact" },
      { siteId: "site-b", position: 2, channel: "fts" },
    ];
    reportImpressions(items, undefined, "github");
    reportImpressions(items, undefined, "github");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    reportImpressions(items, undefined, "gitlab");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    const bodies = fetchMock.mock.calls.map((c) => JSON.parse(String(c[1]?.body ?? "")));
    expect(bodies[0]).toMatchObject({ kind: "impression", siteId: "site-a", query: "github", position: 1 });
    expect(bodies[1]).toMatchObject({ kind: "impression", siteId: "site-b", query: "github", position: 2 });
  });

  it("单次最多发前 10 条", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const items = Array.from({ length: 25 }, (_, i) => ({ siteId: `site-${i}`, position: i + 1 }));
    reportImpressions(items, undefined, "q");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(10));
  });

  it("投递失败不冒泡（fire-and-forget）", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("network down");
    });
    vi.stubGlobal("fetch", fetchMock);
    expect(() =>
      reportImpressions([{ siteId: "site-a", position: 1 }], undefined, "github"),
    ).not.toThrow();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  });
});
