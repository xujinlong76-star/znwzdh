/**
 * D 线展示口径纯函数测试（#697 六项中的四项抽取，238 轮）：
 * 合集进度分母/交集（D2#8）、热榜插件去重总数与空态文案（D2#10）、
 * 作者页静默刷新合并（D3#12）、升级落库验真（D3#11）。
 * 断言的是展示口径本身，不测组件渲染。
 */
import { describe, expect, it } from "vitest";
import { collectionVisitProgress } from "../src/lib/featured-collection-activity";
import { countUniqueRankPlugins, hotEmptyDescription, type PluginRankGroups } from "../src/lib/plugins/marketplace-rankings";
import { mergeAuthorRefresh } from "../src/lib/plugins/author-refresh";
import { assertUpgradeLanded } from "../src/lib/plugins/upgrade-verify";
import type { MarketplaceCard } from "../src/lib/plugins/marketplace-card";

describe("collectionVisitProgress（D2#8）", () => {
  it("分母恒为全合集条数，分子只数现成员交集", () => {
    expect(collectionVisitProgress(["a", "x"], ["a", "b", "c"])).toEqual({
      visited: 1, total: 3, percent: 33, done: false,
    });
  });
  it("已移出合集的旧记录不虚高，逛完现成员才 done", () => {
    expect(collectionVisitProgress(["a", "b", "gone"], ["a", "b"])).toEqual({
      visited: 2, total: 2, percent: 100, done: true,
    });
  });
  it("无合集成员时 0/0 不除零", () => {
    expect(collectionVisitProgress(["a"], [])).toEqual({
      visited: 0, total: 0, percent: 0, done: false,
    });
  });
});

const item = (slug: string) => ({ slug }) as MarketplaceCard;

describe("countUniqueRankPlugins（D2#10）", () => {
  it("四榜按 slug 去重，同一插件多榜只数一次", () => {
    const groups: PluginRankGroups = {
      trending: [item("a"), item("b")],
      popular: [item("b"), item("c")],
      rating: [item("a")],
      fresh: [],
    };
    expect(countUniqueRankPlugins(groups)).toBe(3);
  });
  it("全空榜总数为 0", () => {
    expect(countUniqueRankPlugins({ trending: [], popular: [], rating: [], fresh: [] })).toBe(0);
  });
});

describe("hotEmptyDescription", () => {
  it("有筛选词说搜不到，无筛选词说领域空态", () => {
    expect(hotEmptyDescription("天气", "未搜索到包含 “天气” 的热门站点", "当前领域暂无热门站点")).toBe("未搜索到包含 “天气” 的热门站点");
    expect(hotEmptyDescription("", "搜不到", "当前领域暂无热门站点")).toBe("当前领域暂无热门站点");
    expect(hotEmptyDescription("   ", "搜不到", "当前领域暂无热门站点")).toBe("当前领域暂无热门站点");
  });
});

describe("mergeAuthorRefresh（D3#12）", () => {
  const page = (ids: string[], total: number) => ({ items: ids.map((id) => ({ id })), total });
  it("无旧数据直接用新响应", () => {
    const res = page(["a"], 1);
    expect(mergeAuthorRefresh(null, res)).toBe(res);
  });
  it("新首屏为准：下架条目不续命，更多页尾部保留，total 以服务端为准", () => {
    const prev = page(["a", "gone", "c", "d"], 99);
    const res = page(["a", "b"], 3);
    const merged = mergeAuthorRefresh(prev, res);
    expect(merged.items.map((i) => i.id)).toEqual(["a", "b", "c", "d"]);
    expect(merged.total).toBe(3);
  });
  it("尾部与新首屏同 id 时剔除尾部副本", () => {
    const prev = page(["x", "y", "b"], 3);
    const res = page(["a", "b"], 2);
    expect(mergeAuthorRefresh(prev, res).items.map((i) => i.id)).toEqual(["a", "b"]);
  });
});

describe("assertUpgradeLanded（D3#11）", () => {
  it("落库版本与目标一致不抛", () => {
    expect(() => assertUpgradeLanded("2.0.0", "2.0.0")).not.toThrow();
  });
  it("装回旧版抛错并报明两版本", () => {
    expect(() => assertUpgradeLanded("1.0.0", "2.0.0")).toThrow("服务端落库版本为 v1.0.0，未升到 v2.0.0");
  });
  it("任一版本缺失不判定", () => {
    expect(() => assertUpgradeLanded(undefined, "2.0.0")).not.toThrow();
    expect(() => assertUpgradeLanded("1.0.0", undefined)).not.toThrow();
    expect(() => assertUpgradeLanded(null, null)).not.toThrow();
  });
});
