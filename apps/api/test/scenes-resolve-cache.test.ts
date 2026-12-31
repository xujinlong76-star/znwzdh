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
import { describe, expect, it, vi } from "vitest";
import type { AppContext } from "../src/context.ts";
import type { ScenePack } from "../src/ai-finder.ts";
import { listCategoriesCached, retrieveCopilotCandidates } from "../src/routes/copilot.ts";
import {
  createSceneSummariesCache,
  resolveSceneDetail,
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
    expect(a.scenes).toHaveLength(24);
    expect(b.scenes).toHaveLength(24);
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

describe("M2-3：lexicalOnly 透传 mode:\"keyword\" 与 listCategories 缓存", () => {
  it("lexicalOnly=true 显式传 mode:\"keyword\"，默认检索不强制 keyword", async () => {
    const receivedModes: Array<string | undefined> = [];
    const ctx = {
      search: {
        async search(input: { q: string; mode?: string }) {
          receivedModes.push(input.mode);
          return {
            hits: [
              { siteId: "lex-1", contributions: { fts: 1 } },
              { siteId: "sem-only", contributions: { semantic: 0.9 } },
            ],
          };
        },
      },
      repo: {
        async listCategories() {
          return [];
        },
        async getSitesByIds(ids: string[]) {
          return new Map(
            ids.map((id) => [
              id,
              { id, status: "active", categoryId: "c1", title: id, description: "", url: `https://${id}.example`, tags: [] },
            ]),
          );
        },
      },
    } as unknown as AppContext;

    const lex = await retrieveCopilotCandidates(ctx, "做 PPT", { pinCategory: false, lexicalOnly: true });
    expect(receivedModes[0]).toBe("keyword");
    // 兼容 mock search：即便 mock 仍回传 semantic 命中，lexicalOnly 过滤兜底依然剔除
    expect(lex.sites.map((s) => s.id)).toEqual(["lex-1"]);

    await retrieveCopilotCandidates(ctx, "做 PPT");
    expect(receivedModes[1]).toBeUndefined();
  });

  it("listCategoriesCached：并发单飞 + TTL 命中 + 失败不缓存 + categories 写事件即时失效", async () => {
    let calls = 0;
    let shouldFail = true;
    const listeners = new Set<(table: string) => void>();
    const ctx = {
      repo: {
        onSearchDataChanged(fn: (table: string) => void) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        async listCategories() {
          calls += 1;
          await new Promise((r) => setTimeout(r, 5));
          if (shouldFail) throw new Error("db busy");
          return [{ id: `c-${calls}`, title: `分类${calls}`, parentId: null, sort: 0 }];
        },
      },
    } as unknown as AppContext;

    // 失败不缓存：下次立即重试并成功
    await expect(listCategoriesCached(ctx)).rejects.toThrow("db busy");
    expect(calls).toBe(1);

    shouldFail = false;
    const [a, b, c] = await Promise.all([
      listCategoriesCached(ctx),
      listCategoriesCached(ctx),
      listCategoriesCached(ctx),
    ]);
    expect(calls).toBe(2);
    expect(a).toBe(b);
    expect(b).toBe(c);

    // TTL 内再次读取命中缓存
    const hit = await listCategoriesCached(ctx);
    expect(calls).toBe(2);
    expect(hit[0]?.id).toBe("c-2");

    // 触发 categories 表写事件后立即失效重查
    for (const fn of listeners) fn("categories");
    const refreshed = await listCategoriesCached(ctx);
    expect(calls).toBe(3);
    expect(refreshed[0]?.id).toBe("c-3");
  });
});

describe("M2-3：resolveSceneDetail 缓存、单飞、防污染与冷启动快照", () => {
  const sampleScene: ScenePack = {
    id: "detail-cache-scene",
    title: "详情缓存测试场景",
    description: "用于验证 resolveSceneDetail 缓存与单飞",
    intro: "测试开场白",
    steps: [
      { label: "第一步：找工具", queries: ["测试工具A", "测试工具B"] },
    ],
  };

  it("并发冷启动单飞去重 + TTL 内命中缓存，且复用分类缓存不重复查表", async () => {
    let searchCalls = 0;
    let catCalls = 0;
    const site: FakeSite = {
      id: "s1",
      status: "active",
      categoryId: "c1",
      title: "工具A",
      description: "测试简介",
      url: "https://tool-a.example",
      updatedAt: 1000,
      tags: ["工具"],
    };
    const ctx = {
      search: {
        async search() {
          searchCalls += 1;
          await new Promise((r) => setTimeout(r, 8));
          return { hits: [{ siteId: "s1", contributions: { fts: 1 } }] };
        },
      },
      repo: {
        async listCategories() {
          catCalls += 1;
          return [{ id: "c1", title: "测试分类", parentId: null, sort: 0 }];
        },
        async getSitesByIds(ids: string[]) {
          return new Map(ids.filter((id) => id === "s1").map((id) => [id, site]));
        },
      },
    } as unknown as AppContext;

    const results = await Promise.all([
      resolveSceneDetail(ctx, sampleScene),
      resolveSceneDetail(ctx, sampleScene),
      resolveSceneDetail(ctx, sampleScene),
    ]);
    expect(searchCalls).toBe(2); // 仅 2 条查询，3 路并发共享 1 轮展开
    expect(catCalls).toBe(1); // categoryTitleMap 与 retrieveCopilotCandidates 共用 1 次查表
    expect(results[0]!.retrievalFailed).toBe(false);
    expect(results[0]!.detail.siteCount).toBe(1);
    expect(results[1]).toBe(results[0]);

    // TTL 内二次请求直接命中内存缓存（零 search、零 listCategories）
    const cached = await resolveSceneDetail(ctx, sampleScene);
    expect(cached).toBe(results[0]);
    expect(searchCalls).toBe(2);
    expect(catCalls).toBe(1);
  });

  it("retrievalFailed: true 绝不污染缓存或写 DB 快照：冷失败可立即自愈，过期刷新失败保留旧成功值", async () => {
    const nowSpy = vi.spyOn(Date, "now");
    try {
      let now = 2_000_000;
      nowSpy.mockReturnValue(now);

      let failSearch = true;
      let searchCalls = 0;
      const persisted: Array<{ key: string; value: unknown }> = [];
      const site: FakeSite = {
        id: "s1",
        status: "active",
        categoryId: "c1",
        title: "恢复站",
        description: "恢复后可用",
        url: "https://heal.example",
        updatedAt: 2000,
        tags: [],
      };
      const ctx = {
        search: {
          async search() {
            searchCalls += 1;
            if (failSearch) throw new Error("search timeout");
            return { hits: [{ siteId: "s1", contributions: { fts: 1 } }] };
          },
        },
        repo: {
          async listCategories() {
            return [{ id: "c1", title: "效率", parentId: null, sort: 0 }];
          },
          async getSitesByIds(ids: string[]) {
            return new Map(ids.filter((id) => id === "s1").map((id) => [id, site]));
          },
          async getSystemState() {
            return null;
          },
          async setSystemState(key: string, value: unknown) {
            persisted.push({ key, value });
          },
        },
      } as unknown as AppContext;

      // 1) 冷启动检索失败：返回 retrievalFailed=true，但既不写内存缓存也不写 DB 快照
      const failedRes = await resolveSceneDetail(ctx, sampleScene);
      expect(failedRes.retrievalFailed).toBe(true);
      expect(failedRes.detail.siteCount).toBe(0);
      expect(persisted).toHaveLength(0);

      // 2) 立刻恢复（未过 TTL）：因失败未被缓存，立刻重算并自愈成功，同时落 DB 快照
      failSearch = false;
      const healed = await resolveSceneDetail(ctx, sampleScene);
      expect(healed.retrievalFailed).toBe(false);
      expect(healed.detail.siteCount).toBe(1);
      expect(persisted).toHaveLength(1);
      expect(persisted[0]!.key).toBe(`scenes.detail.v1:${sampleScene.id}`);
      const callsAfterHeal = searchCalls;

      // 3) 过期后后台刷新失败：先返回旧成功结果，且旧成功结果不被失败覆盖
      failSearch = true;
      now += 35_000;
      nowSpy.mockReturnValue(now);
      const stale = await resolveSceneDetail(ctx, sampleScene);
      expect(stale.retrievalFailed).toBe(false);
      expect(stale.detail.siteCount).toBe(1);

      await new Promise((r) => setTimeout(r, 20));
      expect(searchCalls).toBeGreaterThan(callsAfterHeal);
      expect(persisted).toHaveLength(1); // 失败刷新不写快照

      // 仍保留旧成功值
      const stillValid = await resolveSceneDetail(ctx, sampleScene);
      expect(stillValid.retrievalFailed).toBe(false);
      expect(stillValid.detail.siteCount).toBe(1);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("冷启动命中 DB 快照时毫秒级返回旧详情并后台刷新", async () => {
    let searchCalls = 0;
    const snapDetail = {
      id: sampleScene.id,
      title: sampleScene.title,
      description: sampleScene.description,
      intro: sampleScene.intro,
      group: "office" as const,
      cost: "mixed" as const,
      level: "quick" as const,
      steps: [{ label: "快照步骤", queries: [], fallback: false, tip: null, recommendedSiteId: null, sites: [] }],
      siteCount: 0,
      updatedAt: null,
    };
    const ctx = {
      search: {
        async search() {
          searchCalls += 1;
          await new Promise((r) => setTimeout(r, 30));
          return { hits: [] };
        },
      },
      repo: {
        async listCategories() {
          return [];
        },
        async getSitesByIds() {
          return new Map();
        },
        async getSystemState(key: string) {
          if (key === `scenes.detail.v1:${sampleScene.id}`) {
            return { version: 1, builtAt: Date.now() - 10_000, detail: snapDetail, retrievalFailed: false };
          }
          return null;
        },
        async setSystemState() {},
      },
    } as unknown as AppContext;

    const t0 = Date.now();
    const res = await resolveSceneDetail(ctx, sampleScene);
    expect(res.retrievalFailed).toBe(false);
    expect(res.detail.steps[0]?.label).toBe("快照步骤");
    expect(Date.now() - t0).toBeLessThan(100);

    await new Promise((r) => setTimeout(r, 120));
    expect(searchCalls).toBe(2);
  });
});
