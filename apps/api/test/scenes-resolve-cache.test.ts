/**
 * 场景摘要展开的「冷启动不打穿」守卫（2026-12-03 实况故障 U-2）。
 *
 * 事故形态：24 个场景包冷展开要跑约 300 次混合检索；旧实现缓存只有 30s
 * 且过期后同步重算、无单飞——实况负载下冷展开超过 Web 侧 10s 取数超时，
 * /scenes 整页落降级壳；并发冷请求还会各自全量重算，把中枢越打越慢。
 *
 * 本文件钉三件事（全部行为断言，不看源码文本）：
 *  1. 单飞：并发冷请求只触发一轮展开（检索调用数 = 单轮基线）；
 *  2. 查询去重：同一轮展开里相同检索词只查一次（跨步骤/跨场景共享）；
 *  3. SWR：缓存过期后先回旧值、后台单飞刷新，不让请求等全量重算。
 */
import { describe, expect, it } from "vitest";
import type { AppContext } from "../src/context.ts";
import { SCENE_PACKS, type ScenePack } from "../src/ai-finder.ts";
import {
  createSceneSummariesCache,
  resolveSceneGroups,
  resolveSceneSummaries,
} from "../src/scene-resolve.ts";

interface FakeSite {
  id: string;
  status: string;
  categoryId: string;
  title: string;
  description: string;
  url: string;
  updatedAt: number;
  tags: string[];
}

function fakeCtx(searchDelayMs = 0) {
  const calls: string[] = [];
  const site: FakeSite = {
    id: "s1",
    status: "active",
    categoryId: "c1",
    title: "PPT 大师",
    description: "在线做 PPT",
    url: "https://ppt.example.com",
    updatedAt: 1,
    tags: ["PPT"],
  };
  const ctx = {
    search: {
      async search(input: { q: string }) {
        calls.push(input.q);
        if (searchDelayMs > 0) await new Promise((r) => setTimeout(r, searchDelayMs));
        return { hits: [{ siteId: "s1", contributions: { fts: 1 } }] };
      },
    },
    repo: {
      async listCategories() {
        return [];
      },
      async listSites() {
        return [];
      },
      async getSitesByIds(ids: string[]) {
        return new Map(ids.filter((id) => id === "s1").map((id) => [id, site]));
      },
    },
  };
  return { ctx: ctx as unknown as AppContext, calls };
}

describe("resolveSceneSummaries 单飞：并发冷请求只展开一轮", () => {
  it("两个并发冷请求的总检索数等于单轮基线，不翻倍", async () => {
    const baseline = fakeCtx();
    await resolveSceneSummaries(baseline.ctx);
    const singleRound = baseline.calls.length;
    expect(singleRound).toBeGreaterThan(0);

    const concurrent = fakeCtx(5);
    const [a, b] = await Promise.all([
      resolveSceneSummaries(concurrent.ctx),
      resolveSceneSummaries(concurrent.ctx),
    ]);
    expect(a.scenes).toHaveLength(SCENE_PACKS.length);
    expect(b.scenes).toHaveLength(SCENE_PACKS.length);
    expect(concurrent.calls.length).toBe(singleRound);
  });
});

describe("resolveSceneGroups 查询去重：相同检索词一轮只查一次", () => {
  it("两步共用同一检索词时，search 只被调用一次", async () => {
    const { ctx, calls } = fakeCtx();
    const scene: ScenePack = {
      id: "test-scene",
      title: "测试场景",
      description: "d",
      intro: "i",
      steps: [
        { label: "第一步", queries: ["PPT 制作", "图片素材"] },
        { label: "第二步", queries: ["PPT 制作"] },
      ],
    };
    const { groups } = await resolveSceneGroups(ctx, scene);
    expect(groups.length).toBeGreaterThan(0);
    expect(calls.filter((q) => q === "PPT 制作")).toHaveLength(1);
    expect(calls.filter((q) => q === "图片素材")).toHaveLength(1);
  });
});

describe("createSceneSummariesCache SWR：过期先回旧值、后台单飞刷新", () => {
  it("过期请求不等重算：立即回旧值，后台刷新后下一次回新值", async () => {
    let now = 1_000;
    let round = 0;
    let releaseRefresh: (() => void) | null = null;
    const cache = createSceneSummariesCache(
      async () => {
        round += 1;
        if (round === 2) {
          await new Promise<void>((r) => {
            releaseRefresh = r;
          });
        }
        return { round };
      },
      100,
      () => now,
    );

    expect(await cache.get()).toEqual({ round: 1 });
    now += 50; // 仍新鲜
    expect(await cache.get()).toEqual({ round: 1 });
    expect(round).toBe(1);

    now += 100; // 过期：应立即回旧值而不是等第 2 轮（被 releaseRefresh 挂住）
    const stale = await Promise.race([
      cache.get(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("过期请求被重算阻塞")), 500)),
    ]);
    expect(stale).toEqual({ round: 1 });
    expect(round).toBe(2); // 后台刷新已启动且只启动一轮

    // 刷新在途期间再来请求：仍回旧值，不叠加第二轮
    expect(await cache.get()).toEqual({ round: 1 });
    expect(round).toBe(2);

    releaseRefresh!();
    await new Promise((r) => setTimeout(r, 10));
    expect(await cache.get()).toEqual({ round: 2 });
  });

  it("冷启动并发只跑一轮；刷新失败保留旧值且下次可重试", async () => {
    let now = 0;
    let round = 0;
    const cache = createSceneSummariesCache(
      async () => {
        round += 1;
        await new Promise((r) => setTimeout(r, 10));
        if (round === 2) throw new Error("resolve boom");
        return { round };
      },
      100,
      () => now,
    );
    const [a, b] = await Promise.all([cache.get(), cache.get()]);
    expect(a).toEqual({ round: 1 });
    expect(b).toEqual({ round: 1 });
    expect(round).toBe(1);

    now += 200; // 过期 → 后台刷新（将失败）
    expect(await cache.get()).toEqual({ round: 1 });
    await new Promise((r) => setTimeout(r, 30));
    // 刷新失败后旧值仍在，且下一次过期请求会重试刷新（round 3 成功）
    expect(await cache.get()).toEqual({ round: 1 });
    await new Promise((r) => setTimeout(r, 30));
    expect(round).toBe(3);
    expect(await cache.get()).toEqual({ round: 3 });
  });
});
