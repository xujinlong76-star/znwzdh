/**
 * 199 派单包 C 单守卫：热榜源 region 逐源登记 + 本国优先排序。
 *
 * 口径（199 §4 C 单 + 139 §3.3 + 36 §3/§4）：
 * - 九源逐源登记 region（scope/countries/basis），无依据标 unknown、
 *   不假填 global；scope 口径与 INT-02 SiteScope 对齐
 *   （local/regional/global/unknown，global/unknown countries 为空）。
 * - 源列/精选组装按 本国 > 全球 > unknown（保注册序）> 其他地区
 *   排序（36 定版：unknown 不提权不沉底、排在 global 后其他国家前）；
 *   只排序不隐藏任何源（源集不变）。
 * - SEO/公共载荷保 GLOBAL 原序：不带地区参数的组装 = 注册序，
 *   地区参数不进公共载荷（hotPicks 字段集不含 region/summary）；
 *   个性化走客户端重排（源 region 元数据随 /api/hotlist 下发）或
 *   带地区参数的私有组装，不改变公共 SSR 索引内容。
 */
import { describe, expect, it } from "vitest";
import { HOTLIST_SOURCES } from "../src/hotlist/sources.ts";
import { assembleBriefPayload } from "../src/brief/brief.ts";

const NOW = Date.now();

function entry(source: string, rank: number, title: string) {
  return {
    source,
    rank,
    title,
    url: `https://${source}.example/${rank}`,
    hotValue: 1000 - rank,
    hotLabel: null,
    fetchedAt: NOW - 60_000,
    summary: "不应进精选载荷的摘要",
  };
}

function fakeCtx(entries: ReturnType<typeof entry>[]) {
  return {
    repo: {
      listAllHotlistEntries: async () => entries,
      newestSites: async () => [],
    },
  } as never;
}

// 注册序里 hackernews（global）在 huxiu（CN）之前：CN 排序必须把
// huxiu 提前到 hackernews 前，GLOBAL 组装必须保持注册序原样。
const ENTRIES = [
  entry("huxiu", 1, "虎嗅独家动态"),
  entry("hackernews", 1, "Show HN: a new tool"),
  entry("weibo", 1, "微博热搜话题"),
];

describe("C单 源 region 逐源登记", () => {
  it("九源全部登记 region：scope 合法、basis 写明依据、countries 与 scope 自洽", () => {
    expect(HOTLIST_SOURCES).toHaveLength(9);
    for (const def of HOTLIST_SOURCES) {
      const region = (def as { region?: { scope: string; countries: string[]; basis: string } }).region;
      expect(region, `${def.id} 未登记 region`).toBeTruthy();
      expect(["local", "regional", "global", "unknown"]).toContain(region?.scope);
      expect(region?.basis.length, `${def.id} region basis 必须写明依据`).toBeGreaterThan(10);
      if (region?.scope === "local" || region?.scope === "regional") {
        expect(region.countries.length, `${def.id} local/regional 必须登记国家`).toBeGreaterThan(0);
        for (const c of region.countries) expect(c).toMatch(/^[A-Z]{2}$/);
      } else {
        expect(region?.countries, `${def.id} global/unknown countries 必须为空（不展开/不假填）`).toEqual([]);
      }
    }
  });

  it("逐源登记值：八个国内中文榜 local/CN，Hacker News global", () => {
    const byId = new Map(HOTLIST_SOURCES.map((s) => [s.id, s]));
    for (const id of ["weibo", "baidu", "toutiao", "douyin", "bilibili", "zhihu", "kuaishou", "huxiu"]) {
      const region = (byId.get(id) as { region?: { scope: string; countries: string[] } })?.region;
      expect(region?.scope, `${id} 应为 local`).toBe("local");
      expect(region?.countries, `${id} 应登记 CN`).toEqual(["CN"]);
    }
    const hn = (byId.get("hackernews") as { region?: { scope: string; countries: string[] } })?.region;
    expect(hn?.scope).toBe("global");
    expect(hn?.countries).toEqual([]);
  });
});

describe("C单 本国优先排序（只排序不隐藏）", () => {
  it("fixture 多源不同 region：本国>全球>unknown保注册序>其他，源集不变", async () => {
    const mod = (await import("../src/hotlist/sources.ts")) as Record<string, unknown>;
    const sort = mod.sortHotlistSourcesByRegion as
      | ((sources: unknown[], region: string) => Array<{ id: string }>)
      | undefined;
    expect(typeof sort, "sortHotlistSourcesByRegion 必须导出").toBe("function");
    const mk = (id: string, scope: string, countries: string[]) => ({
      id,
      region: { scope, countries, basis: "fixture 登记依据" },
    });
    // 注册序故意打乱：其他/unknown/全球/本国交错
    const fixture = [
      mk("other-jp", "local", ["JP"]),
      mk("unknown-1", "unknown", []),
      mk("global-1", "global", []),
      mk("cn-2", "local", ["CN"]),
      mk("unknown-2", "unknown", []),
      mk("cn-1", "regional", ["CN", "HK"]),
      mk("other-us", "local", ["US"]),
      mk("global-2", "global", []),
    ];
    const sorted = sort!(fixture, "CN");
    // 本国保注册序（cn-2 在 cn-1 前，因注册序如此）> 全球保注册序
    // > unknown 保注册序 > 其他保注册序
    expect(sorted.map((s) => s.id)).toEqual([
      "cn-2", "cn-1",
      "global-1", "global-2",
      "unknown-1", "unknown-2",
      "other-jp", "other-us",
    ]);
    // 只排序不隐藏：源集不变
    expect(new Set(sorted.map((s) => s.id))).toEqual(new Set(fixture.map((s) => s.id)));
    expect(sorted).toHaveLength(fixture.length);
    // 不改入参原序
    expect(fixture.map((s) => s.id)).toEqual([
      "other-jp", "unknown-1", "global-1", "cn-2",
      "unknown-2", "cn-1", "other-us", "global-2",
    ]);
  });

  it("GLOBAL/空/非法地区 = 注册原序（SEO 载荷不漂移、定位失败不阻断）", async () => {
    const mod = (await import("../src/hotlist/sources.ts")) as Record<string, unknown>;
    const sort = mod.sortHotlistSourcesByRegion as
      | ((sources: readonly unknown[], region?: string | null) => Array<{ id: string }>)
      | undefined;
    expect(typeof sort).toBe("function");
    const original = HOTLIST_SOURCES.map((s) => s.id);
    for (const region of ["GLOBAL", "global", "", "  ", "XX1", "china", null, undefined]) {
      expect(sort!(HOTLIST_SOURCES, region).map((s) => s.id), `region=${String(region)} 应保原序`).toEqual(original);
    }
  });

  it("真实九源 CN 排序：huxiu 提前到 hackernews 前，源集不变（含未覆盖 kuaishou）", async () => {
    const mod = (await import("../src/hotlist/sources.ts")) as Record<string, unknown>;
    const sort = mod.sortHotlistSourcesByRegion as
      | ((sources: readonly unknown[], region: string) => Array<{ id: string }>)
      | undefined;
    expect(typeof sort).toBe("function");
    const sorted = sort!(HOTLIST_SOURCES, "CN").map((s) => s.id);
    expect(sorted).toEqual([
      "weibo", "baidu", "toutiao", "douyin", "bilibili", "zhihu", "kuaishou", "huxiu",
      "hackernews",
    ]);
    expect(new Set(sorted)).toEqual(new Set(HOTLIST_SOURCES.map((s) => s.id)));
  });
});

describe("C单 精选组装地区排序 + SEO 原序", () => {
  it("带 CN 地区组装：精选本国源在全球源前，源集不变", async () => {
    const payload = await assembleBriefPayload(fakeCtx(ENTRIES), new Date(NOW), { region: "CN" } as never);
    expect(payload.hotPicks.map((p) => p.source)).toEqual(["weibo", "huxiu", "hackernews"]);
  });

  it("带 US 地区组装：全球源在其他地区（CN）源前，源集不变", async () => {
    const payload = await assembleBriefPayload(fakeCtx(ENTRIES), new Date(NOW), { region: "US" } as never);
    expect(payload.hotPicks.map((p) => p.source)).toEqual(["hackernews", "weibo", "huxiu"]);
  });

  it("不带地区参数（公共/SEO 载荷）= GLOBAL 注册原序，不随地区排序漂移", async () => {
    const payload = await assembleBriefPayload(fakeCtx(ENTRIES), new Date(NOW));
    expect(payload.hotPicks.map((p) => p.source)).toEqual(["weibo", "hackernews", "huxiu"]);
    const globalPayload = await assembleBriefPayload(fakeCtx(ENTRIES), new Date(NOW), { region: "GLOBAL" } as never);
    expect(globalPayload.hotPicks.map((p) => p.source)).toEqual(["weibo", "hackernews", "huxiu"]);
  });

  it("地区参数不进公共载荷：payload/hotPicks 字段集无 region、无 summary", async () => {
    const payload = await assembleBriefPayload(fakeCtx(ENTRIES), new Date(NOW), { region: "CN" } as never);
    expect(Object.keys(payload).sort()).toEqual(["date", "hotPicks", "newSites", "newSitesScope"]);
    const allowed = new Set([
      "source", "sourceName", "rank", "title", "url",
      "hotValue", "hotLabel", "fetchedAt", "sourceCount",
    ]);
    for (const pick of payload.hotPicks) {
      for (const key of Object.keys(pick)) expect(allowed.has(key)).toBe(true);
      expect(pick).not.toHaveProperty("region");
      expect(pick).not.toHaveProperty("summary");
    }
  });
});
