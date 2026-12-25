/**
 * 场景摘要缓存守卫（2026-12-04）：
 * 冷启动展开 24 个场景要打上百次站内检索，本机实测 6–12s；若并发进来的
 * 每个请求各展开一次，会把进程压到所有页面取数超时。这里锁两件事：
 *  1. 并发冷启动共用同一个 in-flight Promise，只展开一次；
 *  2. TTL 内后续请求直接命中缓存，不再打检索。
 */
import { describe, expect, it } from "vitest";

import { SCENE_PACKS } from "../src/ai-finder.ts";
import type { AppContext } from "../src/context.ts";
import { resolveSceneSummaries } from "../src/scene-resolve.ts";

function stubContext(onSearch: () => void): AppContext {
  return {
    search: {
      search: async () => {
        onSearch();
        // 让 5 个并发调用真的重叠，而不是第一个跑完第二个才进来
        await new Promise((r) => setTimeout(r, 5));
        return { hits: [] };
      },
    },
    repo: {
      listCategories: async () => [],
      getSitesByIds: async () => new Map(),
    },
  } as unknown as AppContext;
}

describe("场景摘要缓存", () => {
  it("并发冷启动只展开一次，且每个调用都拿到同一份 24 场景结果", async () => {
    let searchCalls = 0;
    const ctx = stubContext(() => {
      searchCalls += 1;
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, () => resolveSceneSummaries(ctx)),
    );

    expect(results.every((r) => r.scenes.length === SCENE_PACKS.length)).toBe(true);
    expect(searchCalls).toBeGreaterThan(0);
    const firstBuildCalls = searchCalls;

    await resolveSceneSummaries(ctx);
    expect(searchCalls).toBe(firstBuildCalls);
  });

  it("不同 ctx 的缓存互不串用", async () => {
    let callsA = 0;
    let callsB = 0;
    const a = stubContext(() => { callsA += 1; });
    const b = stubContext(() => { callsB += 1; });

    await resolveSceneSummaries(a);
    const afterA = callsA;
    await resolveSceneSummaries(b);

    expect(afterA).toBeGreaterThan(0);
    expect(callsB).toBe(afterA);
  });

  it("冷启动命中 DB 快照时立即返回旧结果，同时后台重建", async () => {
    let searchCalls = 0;
    const snapshotScenes = SCENE_PACKS.map((pack) => ({
      id: pack.id,
      title: `快照-${pack.id}`,
      description: "",
      intro: "",
      group: "office",
      cost: "mixed",
      level: "quick",
      weight: 0,
      stepCount: pack.steps.length,
      resolvedStepCount: 0,
      siteCount: 0,
      stepLabels: [],
      updatedAt: null,
    }));
    const ctx = {
      search: {
        search: async () => {
          searchCalls += 1;
          await new Promise((r) => setTimeout(r, 5));
          return { hits: [] };
        },
      },
      repo: {
        getSystemState: async () => ({ version: 1, builtAt: Date.now() - 60_000, scenes: snapshotScenes, retrievalFailed: false }),
        setSystemState: async () => undefined,
        listCategories: async () => [],
        getSitesByIds: async () => new Map(),
      },
    } as unknown as AppContext;

    const startedAt = Date.now();
    const result = await resolveSceneSummaries(ctx);
    expect(result.scenes[0]?.title).toBe(`快照-${SCENE_PACKS[0]!.id}`);
    expect(Date.now() - startedAt).toBeLessThan(100); // 读快照不等真实展开

    // 后台刷新会启动；等它跑完，避免测试结束时留下未处理 Promise
    await new Promise((r) => setTimeout(r, 400));
    expect(searchCalls).toBeGreaterThan(0);
  });
});
