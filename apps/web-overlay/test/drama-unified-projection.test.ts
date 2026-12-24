import { describe, expect, it } from "vitest";
import {
  baseTitleOf,
  groupSequels,
  projectDramaUnifiedInitial,
  sequelLinksFor,
  type DramaUnifiedResponse,
  type UnifiedDrama,
} from "../src/lib/drama-unified";

const item = (over: Partial<UnifiedDrama>): UnifiedDrama => ({
  id: "dr_1",
  title: "以爱为家",
  normalizedBaseTitle: "以爱为家",
  season: 1,
  format: "live_action",
  platforms: ["红果短剧"],
  monetization: "unknown",
  genres: ["家庭"],
  ...over,
});

const snapshot = (items: UnifiedDrama[]): DramaUnifiedResponse => ({
  ok: true,
  status: "ok",
  snapshotDate: "2026-12-12",
  generatedAt: "2026-12-13T10:42:27.360Z",
  calendarFetchedAt: 1797085913687,
  rankingsFetchedAt: 1797117483152,
  total: items.length,
  items,
});

describe("projectDramaUnifiedInitial（/drama 首屏投影，#844）", () => {
  it("剥 monetization 与顶层零消费时间戳，保留真渲染字段", () => {
    const projected = projectDramaUnifiedInitial(
      snapshot([
        item({
          chart: { rank: 1, metricType: "heat", metricValue: 84850000 },
          externalUrl: "https://example.com/drama",
        }),
      ]),
    );
    expect(projected.generatedAt).toBeUndefined();
    expect(projected.calendarFetchedAt).toBeUndefined();
    expect(projected.rankingsFetchedAt).toBeUndefined();
    expect(projected.snapshotDate).toBe("2026-12-12");
    expect(projected.total).toBe(1);
    expect(projected.items[0].monetization).toBeUndefined();
    expect(projected.items[0].chart?.metricValue).toBe(84850000);
    expect(projected.items[0].externalUrl).toBe("https://example.com/drama");
    expect(projected.items[0].platforms).toEqual(["红果短剧"]);
  });

  it("normalizedBaseTitle 与 title 相同才省略，不同保留", () => {
    const projected = projectDramaUnifiedInitial(
      snapshot([
        item({ id: "dr_1" }),
        item({
          id: "dr_2",
          title: "以爱为家第三季",
          normalizedBaseTitle: "以爱为家",
          season: 3,
        }),
      ]),
    );
    expect(projected.items[0].normalizedBaseTitle).toBeUndefined();
    expect(projected.items[1].normalizedBaseTitle).toBe("以爱为家");
  });

  it("投影后续季分组与全量一致（baseTitleOf 回落）", () => {
    const items = [
      item({ id: "dr_1" }),
      item({
        id: "dr_2",
        title: "以爱为家第三季",
        normalizedBaseTitle: "以爱为家",
        season: 3,
      }),
      item({ id: "dr_3", title: "好雨知时节", normalizedBaseTitle: "好雨知时节" }),
    ];
    const projected = projectDramaUnifiedInitial(snapshot(items)).items;
    const fullGroups = groupSequels(items);
    const projectedGroups = groupSequels(projected);
    expect([...projectedGroups.keys()].sort()).toEqual(
      [...fullGroups.keys()].sort(),
    );
    expect(baseTitleOf(projected[0])).toBe("以爱为家");
    expect(
      sequelLinksFor(projected[0], projectedGroups).map((d) => d.id),
    ).toEqual(["dr_2"]);
  });

  it("sources 来源标注保留原样，缺失时不编造（PR1）", () => {
    const sources = [
      {
        kind: "rankings" as const,
        name: "搜短剧热播榜",
        url: "https://www.soduanju.com/paihang/rebo.html",
      },
      {
        kind: "calendar" as const,
        name: "搜短剧预约榜",
        url: "https://www.soduanju.com/paihang/yuyue.html",
      },
    ];
    const projected = projectDramaUnifiedInitial({ ...snapshot([]), sources });
    expect(projected.sources).toEqual(sources);
    // 旧快照无 sources：投影省略，前端回落常量标注，不编造接口值。
    expect(projectDramaUnifiedInitial(snapshot([])).sources).toBeUndefined();
  });

  it("error 字段透传，空 items 不崩", () => {
    const projected = projectDramaUnifiedInitial({
      ...snapshot([]),
      status: "empty",
      error: "snapshot missing",
    });
    expect(projected.error).toBe("snapshot missing");
    expect(projected.items).toEqual([]);
  });
});
