/**
 * 统一 JSON 展示层纯函数测试（2026-11-30 短剧重构 P2-4 / C 线）。
 *
 * 只测展示层重组（lib/drama-unified）：分组 / 排序 / 格式化用的全是
 * 统一 JSON 里已有的字段——这里断言的是“展示层没把数据算错”，不测
 * 构建时清洗本身（清洗的覆盖在 scripts/adaptDramas.test.ts）。
 *
 * 真实快照断言用的数字取自仓库里提交的 data/dist/dramas.unified.json
 * （2026-11-30 快照：161 部）；快照重生成后数字会变，对应用例要同步改
 * （数字本身就是快照的契约，不是写死的魔法数）。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  countUnifiedDramasForSite,
  deriveUnifiedCalendar,
  deriveUnifiedRankings,
  filterUnifiedDramas,
  formatDramaMetricValue,
  groupSequels,
  sequelLinksFor,
  sortUnifiedGrid,
  sortUnifiedGridMixed,
  unifiedEpisodeText,
  unifiedGenreOptions,
  unifiedGenreOptionsAllFormats,
  type UnifiedDrama,
} from "../src/lib/drama-unified";
import { isDramaIdKey } from "../src/lib/watchlist";

const HERE = dirname(fileURLToPath(import.meta.url));

/** 真实快照：overlay 跑与镜像 apps/web 跑时相对路径不同，两处都试。 */
function loadRealSnapshot(): { snapshotDate: string; total: number; items: UnifiedDrama[] } {
  const candidates = [
    join(HERE, "..", "..", "data", "dist", "dramas.unified.json"),
    join(HERE, "..", "..", "..", "data", "dist", "dramas.unified.json"),
  ];
  const hit = candidates.find((p) => existsSync(p));
  if (!hit) throw new Error("找不到 data/dist/dramas.unified.json");
  return JSON.parse(readFileSync(hit, "utf8")) as {
    snapshotDate: string;
    total: number;
    items: UnifiedDrama[];
  };
}

const SNAPSHOT = loadRealSnapshot();

function drama(over: Partial<UnifiedDrama> & { title: string }): UnifiedDrama {
  return {
    id: "dr_0123456789",
    normalizedBaseTitle: over.title,
    season: 1,
    format: "live_action",
    platforms: [],
    monetization: "unknown",
    genres: [],
    ...over,
  };
}

describe("dr_ id 形状", () => {
  it("只认 dr_ + 10 位小写 hex", () => {
    expect(isDramaIdKey("dr_0123456789")).toBe(true);
    expect(isDramaIdKey("dr_abcdef0123")).toBe(true);
    expect(isDramaIdKey("dr_012345678")).toBe(false);
    expect(isDramaIdKey("dr_0123456789a")).toBe(false);
    expect(isDramaIdKey("reserved::王妈")).toBe(false);
    expect(isDramaIdKey("nav-123::王妈")).toBe(false);
    expect(isDramaIdKey("dr_012345678G")).toBe(false);
  });
});

describe("续季分组（只用 normalizedBaseTitle / season 既有字段）", () => {
  it("真实快照：10 组多季，10 条续季有关联 S1", () => {
    const groups = groupSequels(SNAPSHOT.items);
    const multi = [...groups.values()].filter((g) => g.length > 1);
    expect(multi.length).toBe(10);
    // 续季关联数（A 线 cleaning-report 的 sequelLinkedCount 口径）：
    // season > 1 且同 base 有 S1 的条目数。
    // 2026-11-30 E 线：重跑导出后 9→10，新增 少夫人来自东北2、夫人她专治不服2
    // 两条续季关联（P0-5 视图按 metric 重排取 top-30 后带入，净 +1）。
    const withS1 = new Set(
      SNAPSHOT.items.filter((d) => d.season === 1).map((d) => d.normalizedBaseTitle),
    );
    const linked = SNAPSHOT.items.filter(
      (d) => d.season > 1 && withS1.has(d.normalizedBaseTitle),
    );
    expect(linked.length).toBe(10);
  });

  it("王妈 S1/S2 互链、家里家外三季成组", () => {
    const groups = groupSequels(SNAPSHOT.items);
    const wangma = SNAPSHOT.items.find((d) => d.id === "dr_237899ed65")!;
    const wangmaS2 = SNAPSHOT.items.find((d) => d.id === "dr_37cccd67c2")!;
    expect(sequelLinksFor(wangma, groups)).toEqual([wangmaS2]);
    expect(sequelLinksFor(wangmaS2, groups)).toEqual([wangma]);
    const jiali = groups.get("家里家外")!;
    expect(jiali.map((d) => d.season)).toEqual([1, 2, 3]);
    // 无 S1 的组（母凭子贵 S2+S4、满院 S6+S7）同样成组、不丢弃。
    expect(groups.get("满院亲戚全是上古大妖")!.map((d) => d.season)).toEqual([6, 7]);
  });

  it("单季剧无续季链接", () => {
    const groups = groupSequels([drama({ title: "独苗剧", id: "dr_aaaaaaaaaa" })]);
    expect(sequelLinksFor(groups.get("独苗剧")![0], groups)).toEqual([]);
  });
});

describe("榜单派生（只读 chart 既有字段）", () => {
  it("真实快照：热播 40 / 热搜 21 / 有收藏数 40", () => {
    // 2026-11-30 E 线：重跑导出后热播 41→40（和离后我带女儿横扫魔域 802万
    // 低于 P0-5 视图 top-30 截断，丢 chart；另 12 进 12 出净 -1）、有收藏数
    // 31→40（新入榜的 12 条峰值行均带 favorites，+12/-3 净 +9）；热搜 21 不变。
    const { heat, search, favorites } = deriveUnifiedRankings(SNAPSHOT.items);
    expect(heat.length).toBe(40);
    expect(search.length).toBe(21);
    expect(favorites.length).toBe(40);
    expect(heat[0].title).toBe("十八岁太奶奶驾到，重整家族荣耀第三部");
    expect(heat[0].chart?.rank).toBe(1);
    expect(search[0].title).toBe("候鸟南渡");
    expect(favorites[0].title).toBe("好一个乖乖女");
    expect(favorites[0].chart?.favorites).toBe(1897);
  });

  it("热播按 chart.rank 升序，收藏按 favorites 降序", () => {
    const { heat, favorites } = deriveUnifiedRankings(SNAPSHOT.items);
    expect(heat.map((d) => d.chart!.rank)).toEqual(
      [...heat.map((d) => d.chart!.rank)].sort((a, b) => a - b),
    );
    expect(favorites.map((d) => d.chart!.favorites!)).toEqual(
      [...favorites.map((d) => d.chart!.favorites!)].sort((a, b) => b - a),
    );
  });
});

describe("排播派生（只读 schedule 既有字段）", () => {
  it("真实快照：改档 0 / 时间轴 13 部 6 天 / 月份 6 组 / 刚开播 0 / 延期 1", () => {
    // 显式传 today=快照日：测的是快照新鲜时的锚定口径，不随运行日期漂移
    // （fullscan-1211 后 reference=max(快照日, 今天)，不传会随真实日期变）。
    const cal = deriveUnifiedCalendar(SNAPSHOT.items, SNAPSHOT.snapshotDate, SNAPSHOT.snapshotDate ?? "2026-11-30");
    expect(cal.rescheduled.length).toBe(0);
    expect(cal.timeline.reduce((n, d) => n + d.items.length, 0)).toBe(13);
    expect(cal.timeline.map((d) => d.date)).toEqual([
      "2026-12-01",
      "2026-12-04",
      "2026-12-05",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
    ]);
    expect(cal.monthGroups.map((g) => [g.month, g.items.length])).toEqual([
      ["2026-12", 24],
      ["2027-01", 16],
      ["2027-02", 19],
      ["2027-03", 5],
      ["2027-04", 3],
      ["2027-06", 1],
    ]);
    expect(cal.justLaunched.length).toBe(0);
    expect(cal.delayed.map((d) => d.title)).toEqual([
      "王妈在顾家当保姆后全家只会搞笑了第二季",
    ]);
  });

  it("改档与刚开播有数据时进对应分区", () => {
    const items = [
      drama({
        title: "改档剧",
        id: "dr_bbbbbbbbbb",
        schedule: {
          status: "upcoming",
          releaseDate: "2026-12-20",
          previousDate: "2026-12-01",
        },
      }),
      drama({
        title: "刚开播剧",
        id: "dr_cccccccccc",
        schedule: { status: "suspected_live", leftReserveListAt: "2026-11-29" },
      }),
    ];
    const cal = deriveUnifiedCalendar(items, "2026-11-30", "2026-11-30");
    expect(cal.rescheduled.map((d) => d.title)).toEqual(["改档剧"]);
    expect(cal.justLaunched.map((d) => d.title)).toEqual(["刚开播剧"]);
  });

  it("快照陈旧时：已过开播日的 upcoming 归刚开播，不冒充待播（fullscan-1211 M1）", () => {
    const items = [
      drama({
        title: "已开播剧",
        id: "dr_dddddddddd",
        schedule: { status: "upcoming", releaseDate: "2026-12-05" },
      }),
      drama({
        title: "真待播剧",
        id: "dr_eeeeeeeeee",
        schedule: { status: "upcoming", releaseDate: "2026-12-20" },
      }),
    ];
    const cal = deriveUnifiedCalendar(items, "2026-11-30", "2026-12-11");
    expect(cal.justLaunched.map((d) => d.title)).toEqual(["已开播剧"]);
    expect(cal.timeline.flatMap((d) => d.items.map((i) => i.title))).toEqual(["真待播剧"]);
  });
});

describe("题材 chips 与过滤（只计主网格真人区）", () => {
  it("真实快照：爱情 33 居首，漫剧不进 chips", () => {
    const options = unifiedGenreOptions(SNAPSHOT.items);
    // 2026-11-30 E 线：重跑导出后爱情 27→33（P0-5 视图重排带入的 12 条峰值行
    // 多为爱情题材）；仍居首，漫剧题材奇幻仍不进 chips。
    expect(options[0]).toEqual({ name: "爱情", count: 33 });
    // 漫剧才有的题材（奇幻只在漫剧里）不进 chips。
    expect(options.some((o) => o.name === "奇幻")).toBe(false);
  });

  it("搜剧名 + 题材 + 形态可叠加", () => {
    expect(filterUnifiedDramas(SNAPSHOT.items, "王妈", "", "all").map((d) => d.title)).toEqual([
      "王妈在顾家当保姆后全家只会搞笑了",
      "王妈在顾家当保姆后全家只会搞笑了第二季",
    ]);
    // 2026-11-30 E 线：重跑导出后爱情 27→33、漫剧 9→7（咱家剑宗团宠小师妹
    // 两季出榜）、真人 152→154（统一总数仍 161）。
    expect(filterUnifiedDramas(SNAPSHOT.items, "", "爱情", "all").length).toBe(33);
    expect(filterUnifiedDramas(SNAPSHOT.items, "", "", "comic_long").length).toBe(7);
    expect(filterUnifiedDramas(SNAPSHOT.items, "", "", "live_action").length).toBe(154);
    expect(filterUnifiedDramas(SNAPSHOT.items, "不存在的剧", "", "all")).toEqual([]);
  });
});

describe("格式化与排序", () => {
  it("热度值按万展示", () => {
    expect(formatDramaMetricValue(84850000)).toBe("8485万");
    expect(formatDramaMetricValue(1780000)).toBe("178万");
    expect(formatDramaMetricValue(0)).toBe("0万");
  });

  it("集数只写核实过的总数", () => {
    expect(unifiedEpisodeText(drama({ title: "有集", totalEpisodes: 80 }))).toBe("共 80 集");
    expect(unifiedEpisodeText(drama({ title: "没集" }))).toBe("集数未核实");
  });

  it("主网格有热度值的在前", () => {
    const sorted = sortUnifiedGrid([
      drama({ title: "无榜", id: "dr_dddddddddd" }),
      drama({
        title: "有榜",
        id: "dr_eeeeeeeeee",
        chart: { rank: 5, metricType: "heat", metricValue: 100000 },
      }),
    ]);
    expect(sorted.map((d) => d.title)).toEqual(["有榜", "无榜"]);
  });
});

describe("平台区统一数据计数（展示层包含匹配）", () => {
  it("真实快照：红果 13 / 抖音 1 / 微信短剧 0（快照未带平台信息，不编）", () => {
    expect(countUnifiedDramasForSite("红果短剧", SNAPSHOT.items)).toBe(13);
    expect(countUnifiedDramasForSite("抖音短剧", SNAPSHOT.items)).toBe(1);
    expect(countUnifiedDramasForSite("微信短剧", SNAPSHOT.items)).toBe(0);
  });
});

describe("unifiedGenreOptionsAllFormats 全形态题材计数（D2#12）", () => {
  const mk = (id: string, format: UnifiedDrama["format"], genres: string[]): UnifiedDrama => ({
    id, title: id, normalizedBaseTitle: id, season: 1, format, platforms: [], monetization: "unknown", genres,
  });
  it("计数含漫剧，题材集只含真人区题材", () => {
    const items = [mk("a", "live_action", ["都市"]), mk("b", "comic_long", ["都市", "玄幻"]), mk("c", "live_action", ["都市"])];
    expect(unifiedGenreOptionsAllFormats(items)).toEqual([{ name: "都市", count: 3 }]);
  });
  it("空输入返回空", () => {
    expect(unifiedGenreOptionsAllFormats([])).toEqual([]);
  });
});

describe("sortUnifiedGridMixed 混排分位归一（D2#12）", () => {
  const mk = (id: string, chart?: UnifiedDrama["chart"]): UnifiedDrama => ({
    id, title: id, normalizedBaseTitle: id, season: 1, format: "live_action", platforms: [], monetization: "unknown", genres: [], chart,
  });
  it("两榜 rank1 并列在前，无榜殿后按剧名", () => {
    const items = [
      mk("无榜乙"),
      mk("热榜二", { rank: 2, metricType: "heat", metricValue: 9 }),
      mk("搜榜一", { rank: 1, metricType: "search_index", metricValue: 1 }),
      mk("热榜一", { rank: 1, metricType: "heat", metricValue: 10 }),
      mk("无榜甲"),
    ];
    const sorted = sortUnifiedGridMixed(items).map((d) => d.id);
    expect(sorted.slice(0, 2).sort()).toEqual(["热榜一", "搜榜一"].sort());
    expect(sorted[2]).toBe("热榜二");
    expect(sorted.slice(3)).toEqual(["无榜甲", "无榜乙"]);
  });
  it("不改原数组", () => {
    const items = [mk("b"), mk("a")];
    sortUnifiedGridMixed(items);
    expect(items.map((d) => d.id)).toEqual(["b", "a"]);
  });
});
