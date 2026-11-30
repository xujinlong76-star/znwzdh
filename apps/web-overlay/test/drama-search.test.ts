/**
 * /drama 页内搜剧 + 题材筛选测试（U-D2）。
 *
 * 验收口径：题材筛选与搜剧名可叠加；日历标题无题材、只参与搜剧名；
 * 空结果返回空数组（调用方如实写“这个题材暂无收录”，不拿别的题材凑数）。
 *
 * 计数口径（2026-11-30 短剧重构 P1-3，R7 改写）：chips 只计主网格
 * （热门剧真人区）的题材——旧口径把三榜条目的题材也加进来，致“爱情
 * （31）”点开后主网格 0 部。榜单条目仍在筛选时于次级列表展示，但不进
 * chip 数字；漫剧（/manju/）不在主网格里，也不进 chips。
 */
import { describe, expect, it } from "vitest";
import {
  collectDramaExtraResults,
  dramaGenreOptions,
  dramaTitleMatches,
  filterFeaturedDramas,
} from "../src/lib/drama-search";
import type { DramaFeatured } from "../src/lib/drama-featured";
import type {
  DramaCalendarResponse,
  DramaRankingsResponse,
} from "../src/lib/rest-contracts.generated";

function featured(title: string, genres?: string[], url = "https://example.com/drama"): DramaFeatured {
  return {
    title,
    platformSiteId: "nav-557388e01d50",
    platformTitle: "红果短剧",
    url,
    linkNote: "剧目页",
    episodesKnown: null,
    totalEpisodes: null,
    ...(genres ? { genres } : {}),
    check: { kind: "none", reason: "测试" },
  };
}

const DRAMAS = [
  featured("万妖图录传 第十四季", ["玄幻"]),
  featured("魔神人生：弃子问天 第二季", ["玄幻"]),
  featured("漂亮的恶意"),
  featured("装穷提亲，娶到全家嫌弃的她", ["恋爱"]),
];

function rankings(): DramaRankingsResponse {
  return {
    ok: true,
    status: "ok",
    fetchedAt: 1,
    lists: [
      {
        kind: "rebo",
        label: "热播榜",
        sourceUrl: "https://example.com/rebo",
        sourceName: "搜短剧热播榜",
        fetchedAt: 1,
        sourceDateModified: null,
        status: "ok",
        lastError: null,
        droppedTitles: 0,
        entries: [
          { rank: 1, title: "王妈在顾家当保姆后全家只会搞笑了", key: "王妈", detailUrl: "https://example.com/1", metric: 5001, metricLabel: "热度", rating: 9.1, favorites: 347, shares: null, likes: 902.7, totalEpisodes: 86, genre: "喜剧", actors: [] },
          { rank: 2, title: "万妖图录传 第十四季", key: "万妖", detailUrl: "https://example.com/2", metric: 4000, metricLabel: "热度", rating: null, favorites: 100, shares: null, likes: 200, totalEpisodes: 202, genre: "玄幻", actors: [] },
        ],
      },
      {
        kind: "reso",
        label: "热搜榜",
        sourceUrl: "https://example.com/reso",
        sourceName: "搜短剧热搜榜",
        fetchedAt: 1,
        sourceDateModified: null,
        status: "ok",
        lastError: null,
        droppedTitles: 0,
        entries: [],
      },
      {
        kind: "shoucang",
        label: "收藏榜",
        sourceUrl: "https://example.com/shoucang",
        sourceName: "搜短剧收藏榜",
        fetchedAt: 1,
        sourceDateModified: null,
        status: "ok",
        lastError: null,
        droppedTitles: 0,
        entries: [],
      },
    ],
  };
}

function calendar(): DramaCalendarResponse {
  return {
    ok: true,
    status: "ok",
    fetchedAt: 1,
    sourceDateModified: null,
    sourceName: "搜短剧预约榜",
    sourceUrl: "https://example.com/yuyue",
    lastError: null,
    days: [
      { date: "2026-11-30", label: "11月30日", items: [{ title: "他深情侵入2", premiereDate: "2026-11-30", reservations: 100, rawLabel: "预告" }] },
    ],
    monthPending: [
      { month: 12, label: "12月", overdue: false, status: "upcoming", items: [{ title: "雾锁情迷2", reservations: 50, rawLabel: "预告" }] },
    ],
    expired: [],
    recentlyDropped: [],
    scheduleConflicts: [],
    delayed: [],
    recentChanges: [],
  };
}

describe("filterFeaturedDramas", () => {
  it("无筛选时全量；题材筛选只留该题材（无题材的剧不参与）", () => {
    expect(filterFeaturedDramas(DRAMAS, "", "")).toHaveLength(4);
    expect(filterFeaturedDramas(DRAMAS, "", "玄幻").map((d) => d.title)).toEqual([
      "万妖图录传 第十四季",
      "魔神人生：弃子问天 第二季",
    ]);
    expect(filterFeaturedDramas(DRAMAS, "", "种田")).toEqual([]);
  });

  it("搜剧名与题材筛选可叠加", () => {
    expect(filterFeaturedDramas(DRAMAS, "万妖", "玄幻").map((d) => d.title)).toEqual([
      "万妖图录传 第十四季",
    ]);
    expect(filterFeaturedDramas(DRAMAS, "万妖", "恋爱")).toEqual([]);
    expect(filterFeaturedDramas(DRAMAS, "恶意", "").map((d) => d.title)).toEqual([
      "漂亮的恶意",
    ]);
  });
});

describe("dramaTitleMatches", () => {
  it("空查询全命中；子串命中；大小写与空白归一化", () => {
    expect(dramaTitleMatches("万妖图录传 第十四季", "")).toBe(true);
    expect(dramaTitleMatches("万妖图录传 第十四季", "万妖")).toBe(true);
    expect(dramaTitleMatches("万妖图录传 第十四季", "万妖图录传第十四季")).toBe(true);
    expect(dramaTitleMatches("万妖图录传 第十四季", "魔神")).toBe(false);
  });
});

describe("dramaGenreOptions", () => {
  it("chips 只计主网格真人区：榜单条目与漫剧都不进 chips", () => {
    // 榜单里玄幻 +1、喜剧 +1（旧口径会算进来）；漫剧的玄幻也不计。
    const comic = featured("和离后我带女儿横扫魔域", ["玄幻"], "https://www.soduanju.com/manju/helihou.html");
    expect(dramaGenreOptions([...DRAMAS, comic])).toEqual([
      { name: "玄幻", count: 2 },
      { name: "恋爱", count: 1 },
    ]);
  });

  it("只用热门剧的题材：点 chip 的数字与主网格结果数一致", () => {
    expect(dramaGenreOptions(DRAMAS)).toEqual([
      { name: "玄幻", count: 2 },
      { name: "恋爱", count: 1 },
    ]);
  });
});

describe("collectDramaExtraResults", () => {
  it("搜剧名：榜单条目与日历标题都命中；同名去重", () => {
    const res = collectDramaExtraResults(rankings(), calendar(), "万妖", "");
    expect(res.ranking.map((r) => r.title)).toEqual(["万妖图录传 第十四季"]);
    expect(res.calendar).toEqual([]);
    const res2 = collectDramaExtraResults(rankings(), calendar(), "深情", "");
    expect(res2.ranking).toEqual([]);
    expect(res2.calendar).toEqual([{ title: "他深情侵入2", label: "预计 2026-11-30 上线" }]);
  });

  it("题材筛选时日历标题不参与；榜单条目按题材过滤", () => {
    const res = collectDramaExtraResults(rankings(), calendar(), "", "玄幻");
    expect(res.ranking.map((r) => r.title)).toEqual(["万妖图录传 第十四季"]);
    expect(res.calendar).toEqual([]);
  });

  it("月份待定与过期区的日历标题同样可搜", () => {
    const res = collectDramaExtraResults(rankings(), calendar(), "雾锁", "");
    expect(res.calendar).toEqual([{ title: "雾锁情迷2", label: "12月待上线" }]);
  });
});
