/**
 * U-7 对比去门槛：公开模式维度组装——core 纯函数测试。
 *
 * 覆盖：
 *  - favorite 为 null（匿名/公开模式）时 note/migration 两格为空（不编造、
 *    不抛错），公开维度照常组装；
 *  - 新增四格 rank（分类内名次）/ favorites（收藏量）/ tags（标签）/
 *    summary（简介要点）全部来自真实字段：有数据出值+来源+日期，
 *    无数据 value 为 null、verified 为 false（前端据此显「暂无」）；
 *  - 收藏量 0 是真实数据（出值「0」，不是空）；
 *  - 收藏模式（favorite 非空）旧七格行为不回归。
 *
 * R7 证伪：本文件在 U-7 改造前的 core 上必然失败（favorite 必填、
 * 无 rank/favorites/tags/summary 四格）。
 */
import { describe, expect, it } from "vitest";
import {
  buildSiteComparison,
  type Site,
  type SiteComparisonFavorite,
} from "../src/index.ts";

const NOW = Date.parse("2026-12-04T12:00:00Z");

function site(overrides: Partial<Site> = {}): Site {
  return {
    id: "site-a",
    url: "https://a.example.com",
    title: "甲工具",
    description: "在线做演示文稿，支持多人协作",
    categoryId: "cat-1",
    tags: ["PPT", "协作"],
    status: "active",
    enabled: true,
    sort: 0,
    weight: 0,
    trendScore: 12.5,
    facets: { pricing: ["freemium"], platform: ["web", "ios"], form: ["saas"] },
    health: { ok: true, lastCheckedAt: NOW },
    updatedAt: NOW,
    ...overrides,
  } as unknown as Site;
}

const favorite: SiteComparisonFavorite = {
  siteId: "site-a",
  note: "备注原文",
  tags: ["PPT"],
  updatedAt: NOW,
};

describe("U-7 公开模式：favorite 为 null", () => {
  it("note/migration 为空且未验证，公开维度照常有值", () => {
    const item = buildSiteComparison(
      [{ site: site(), favorite: null, price: null, categoryRank: { rank: 3, total: 128 }, favoriteCount: 42 }],
      NOW,
    )[0]!;
    expect(item.note.value).toBeNull();
    expect(item.note.verified).toBe(false);
    expect(item.migration.value).toBeNull();
    expect(item.migration.verified).toBe(false);
    expect(item.pricing.value).toBe("免费增值");
    expect(item.platform.value).toEqual(["Web 网页端", "iOS / iPadOS"]);
    expect(item.maintenance.value).toBe("可达");
  });

  it("rank 格：名次与分类总量齐全，来源标注热度分口径", () => {
    const item = buildSiteComparison(
      [{ site: site(), favorite: null, categoryRank: { rank: 3, total: 128 } }],
      NOW,
    )[0]!;
    expect(item.rank.value).toBe("第 3 名（共 128 站）");
    expect(item.rank.verified).toBe(true);
    expect(item.rank.source).toContain("热度");
    // 请求时聚合无独立核实时间戳：verifiedAt 为 null，不编造日期
    expect(item.rank.verifiedAt).toBeNull();
  });

  it("favorites 格：收藏量出值；0 是真实数据不是空", () => {
    const item = buildSiteComparison([{ site: site(), favorite: null, favoriteCount: 42 }], NOW)[0]!;
    expect(item.favorites.value).toBe("42");
    expect(item.favorites.verified).toBe(true);
    const zero = buildSiteComparison([{ site: site(), favorite: null, favoriteCount: 0 }], NOW)[0]!;
    expect(zero.favorites.value).toBe("0");
    expect(zero.favorites.verified).toBe(true);
  });

  it("tags/summary 格：标签数组与简介原文；空简介/空标签为空", () => {
    const item = buildSiteComparison([{ site: site(), favorite: null }], NOW)[0]!;
    expect(item.tags.value).toEqual(["PPT", "协作"]);
    expect(item.summary.value).toBe("在线做演示文稿，支持多人协作");
    const bare = buildSiteComparison(
      [{ site: site({ tags: [], description: "  " }), favorite: null }],
      NOW,
    )[0]!;
    expect(bare.tags.value).toBeNull();
    expect(bare.tags.verified).toBe(false);
    expect(bare.summary.value).toBeNull();
    expect(bare.summary.verified).toBe(false);
  });

  it("未传 categoryRank/favoriteCount 时两格为空（不编造名次与收藏量）", () => {
    const item = buildSiteComparison([{ site: site(), favorite: null }], NOW)[0]!;
    expect(item.rank.value).toBeNull();
    expect(item.rank.verified).toBe(false);
    expect(item.favorites.value).toBeNull();
    expect(item.favorites.verified).toBe(false);
  });
});

describe("U-7 收藏模式不回归：favorite 非空", () => {
  it("note/migration 仍取收藏备注与标签，新增四格同时可用", () => {
    const item = buildSiteComparison(
      [{ site: site(), favorite, categoryRank: { rank: 1, total: 9 }, favoriteCount: 7 }],
      NOW,
    )[0]!;
    expect(item.note.value).toBe("备注原文");
    expect(item.migration.value).toBe("备注原文");
    expect(item.rank.value).toBe("第 1 名（共 9 站）");
    expect(item.favorites.value).toBe("7");
    expect(item.tags.value).toEqual(["PPT", "协作"]);
    expect(item.summary.value).toBe("在线做演示文稿，支持多人协作");
  });
});

describe("战略轮次26：对比页核验事实五格", () => {
  it("命中 tool-facts 的站出核验值+日期+来源；未命中为空未验证不推断", () => {
    const at = Date.parse("2026-12-17T12:00:00Z");
    const [hit, miss] = buildSiteComparison(
      [
        { site: site({ id: "k", url: "https://jimeng.jianying.com", title: "即梦" }), favorite: null },
        { site: site({ id: "x", url: "https://unknown.example.com" }), favorite: null },
      ],
      at,
    );
    // 即梦 freeQuota/commercialUse 已核验（tool-facts 2026-12-16/17 记录）
    expect(hit!.freeQuota.verified).toBe(true);
    expect(typeof hit!.freeQuota.value).toBe("string");
    expect(hit!.freeQuota.verifiedAt).not.toBeNull();
    expect(hit!.freeQuota.source).toContain("核验");
    expect(miss!.freeQuota.value).toBeNull();
    expect(miss!.freeQuota.verified).toBe(false);
    expect(miss!.cnAvailability.value).toBeNull();
    expect(miss!.commercialUse.verified).toBe(false);
  });
});

describe("2027-01-02 免费额度结构化：额度重置/绑卡格", () => {
  it("有 detail 出重置+绑卡+核验日期；无 detail/未命中为空（前端显「—」）", () => {
    const at = Date.parse("2027-01-02T12:00:00Z");
    const [krea, legacy, miss] = buildSiteComparison(
      [
        { site: site({ id: "krea", url: "https://www.krea.ai", title: "Krea" }), favorite: null },
        { site: site({ id: "veed", url: "https://www.veed.io", title: "VEED" }), favorite: null },
        { site: site({ id: "x", url: "https://unknown.example.com" }), favorite: null },
      ],
      at,
    );
    expect(krea!.freeQuotaReset.value).toBe("每日重置 · 免绑卡");
    expect(krea!.freeQuotaReset.verified).toBe(true);
    expect(krea!.freeQuotaReset.verifiedAt).toBe(Date.parse("2027-01-02T00:00:00Z"));
    expect(krea!.freeQuotaReset.sourceUrl).toBe("https://www.krea.ai/pricing");
    // VEED 存量 freeQuota 无 detail：不从文案猜重置周期
    expect(legacy!.freeQuota.verified).toBe(true);
    expect(legacy!.freeQuotaReset.value).toBeNull();
    expect(legacy!.freeQuotaReset.verified).toBe(false);
    expect(miss!.freeQuotaReset.value).toBeNull();
  });
});
