import { describe, expect, it, vi } from "vitest";
import {
  capMarketSeedItems,
  MARKET_FILTERED_SEED_LIMIT,
  marketSeedLimitForView,
  marketSeedWanted,
  planMarketSeedBlocks,
} from "../src/lib/market-seed-plan";
import { runOnceThenMark } from "../src/lib/session-once";
import {
  PERSONAL_HIDDEN_MODULES_EVENT,
  subscribeLocalHiddenHomeModules,
} from "../src/lib/personal-home-modules";

/**
 * #661 patch 覆盖修复：市场种子补块计划、隐藏模块事件订阅、对账标记
 * 顺序此前只写在服务端页面/useEffect 里，测试从未真实执行（patch
 * 19.05% < 50% floor）。逻辑抽到纯 lib 后在此逐分支真实执行断言。
 */

describe("marketSeedWanted", () => {
  it("total 与 48 封顶取小（/plugins 慢页方案A：默认种子 120→48）", () => {
    expect(marketSeedWanted(40)).toBe(40);
    expect(marketSeedWanted(48)).toBe(48);
    expect(marketSeedWanted(500)).toBe(48);
  });
  it("脏 total 回退 0，小数向下取整", () => {
    expect(marketSeedWanted(0)).toBe(0);
    expect(marketSeedWanted(-3)).toBe(0);
    expect(marketSeedWanted(Number.NaN)).toBe(0);
    expect(marketSeedWanted(47.9)).toBe(47);
  });
});

describe("planMarketSeedBlocks", () => {
  it("第一块没装满页不补发（防错位 offset 重复项）", () => {
    expect(planMarketSeedBlocks(80, 500)).toEqual([]);
    expect(planMarketSeedBlocks(0, 500)).toEqual([]);
  });
  it("第一块已超 48 封顶不再补块（默认种子降档后单块即够）", () => {
    expect(planMarketSeedBlocks(100, 500)).toEqual([]);
  });
  it("total 超封顶也不补块", () => {
    expect(planMarketSeedBlocks(100, 115)).toEqual([]);
    expect(planMarketSeedBlocks(100, 100)).toEqual([]);
  });
  it("自定义封顶/页大小多块计划", () => {
    expect(planMarketSeedBlocks(10, 35, 35, 10)).toEqual([
      { offset: 10, limit: 25 },
      { offset: 20, limit: 15 },
      { offset: 30, limit: 5 },
    ]);
  });
});

describe("marketSeedLimitForView（深测 1217：筛选视图空壳）", () => {
  // 公网实测：?kind=workspace-preset / ?sort=popular / ?sort=rating 冷缓存时
  // SSR 按默认视图口径种 100 条（响应含非 site-pack 的 manifest，体积大），
  // 中枢慢于 hubGet 10s 超时 → initialItems=null → 页面只剩骨架空壳。
  // 筛选视图本就 noindex，不需要 120 条种子保内链；只种首屏一页（24），
  // 其余走客户端「加载更多」。默认视图 48（方案A，SEO 内链口径）。
  it("筛选视图只种首屏一页，默认视图降档 48（方案A）", () => {
    expect(MARKET_FILTERED_SEED_LIMIT).toBe(24);
    expect(marketSeedLimitForView(true)).toBe(24);
    expect(marketSeedLimitForView(false)).toBe(48);
  });
  it("筛选视图第一块装满 24 后不再补块（total 更大也由客户端分页）", () => {
    const limit = marketSeedLimitForView(true);
    expect(planMarketSeedBlocks(limit, 77, limit, limit)).toEqual([]);
    expect(capMarketSeedItems(Array.from({ length: 77 }, (_, i) => i), limit)).toHaveLength(24);
  });
});

describe("capMarketSeedItems", () => {
  it("拼块超封顶硬截断，未超原样", () => {
    const items = Array.from({ length: 200 }, (_, i) => i);
    expect(capMarketSeedItems(items)).toHaveLength(48);
    expect(capMarketSeedItems([1, 2, 3])).toEqual([1, 2, 3]);
    expect(capMarketSeedItems([1, 2], 0)).toEqual([]);
  });
  it("体积守卫：种子序列化 ≤700KB（旧 120 条实测页 1.56MB 先红）", () => {
    // 2026-12-17 公网实测 /marketplace 1,564,507B / 120 条 ≈13KB/条（含 manifest）。
    // 以该单条体积构造代表性种子，封顶后序列化须 ≤700KB；旧封顶 120 为约 1.56MB 红。
    const item = { slug: "x", manifest: "m".repeat(13_000) };
    const seed = capMarketSeedItems(Array.from({ length: 200 }, () => item));
    expect(JSON.stringify(seed).length).toBeLessThanOrEqual(700_000);
  });
});

describe("subscribeLocalHiddenHomeModules", () => {
  it("派发事件触发回调，退订后不再触发", () => {
    const target = new EventTarget();
    const onChange = vi.fn();
    const unsubscribe = subscribeLocalHiddenHomeModules(onChange, target);
    target.dispatchEvent(new Event(PERSONAL_HIDDEN_MODULES_EVENT));
    expect(onChange).toHaveBeenCalledTimes(1);
    unsubscribe();
    target.dispatchEvent(new Event(PERSONAL_HIDDEN_MODULES_EVENT));
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe("runOnceThenMark", () => {
  it("已标记直接跳过，不跑不标", async () => {
    const run = vi.fn(async () => {});
    const mark = vi.fn();
    await expect(runOnceThenMark(true, run, mark)).resolves.toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(mark).not.toHaveBeenCalled();
  });
  it("成功后才写标记（顺序可证）", async () => {
    const order: string[] = [];
    const done = await runOnceThenMark(
      false,
      async () => { order.push("run"); },
      () => { order.push("mark"); },
    );
    expect(done).toBe(true);
    expect(order).toEqual(["run", "mark"]);
  });
  it("任务抛错不写标记，本会话可重试", async () => {
    const mark = vi.fn();
    await expect(
      runOnceThenMark(false, async () => { throw new Error("boom"); }, mark),
    ).rejects.toThrow("boom");
    expect(mark).not.toHaveBeenCalled();
  });
  it("标记写失败不阻断", async () => {
    await expect(
      runOnceThenMark(false, async () => {}, () => { throw new Error("quota"); }),
    ).resolves.toBe(true);
  });
});
