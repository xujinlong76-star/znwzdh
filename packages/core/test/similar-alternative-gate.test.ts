/**
 * 平替旁路 A（similar core 报告）健康门槛守卫（321 §3.4 A 列 / 364 A 单，2026-12-24 第381线）。
 *
 * similar 候选此前仅 active 过滤：巡检 dead 档（status 仍 active、连续失败>=2
 * + 404/410/451/5xx）候选照样入选且可带 alternative 标注（A 级宣称给失效站）。
 * 本守卫钉住 similar 两函数（目标报告 + 主题发现）与 relations/rank 同一
 * core 单源谓词门槛：
 * - broken/dead 候选不入选（带 alternative 边亦然）、软删不入选；
 * - bot-blocked 永不进 dead：suspect-bot 保留、usableClaim=false；
 * - usableClaim 仅 active ∧ 0<=age<=7天 ∧ health.ok；未来戳/stale/unchecked/
 *   无 lastCheckedAt/单次失败保留 usable=false 不剔；pending/archived 仍由
 *   active 过滤挡（口径断言，不放宽）；
 * - 策展 alternative 边 tier=A「对标平替」，无边候选 tier=C「同类站点」永不冒充 A；
 * - carryoverUsable 仅当返回集至少一条 usableClaim；
 * - 过滤在截断/池化之前：dead 占池时 limit 仍填满（召回不缩水）；
 * - healthyOnly/isSiteHealthy 语义与门槛正交、不变；similarityPercent 保留。
 */
import { describe, expect, it } from "vitest";
import { computeSimilarSitesForTarget, computeTopicSimilarSites } from "../src/similar-sites.ts";
import type { Category, Site, SiteRelation } from "../src/types.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

const CATEGORIES: Category[] = [
  { id: "ent", anchor: "ent", parentId: null, title: "影音娱乐", enabled: true, sort: 1, createdAt: 1, updatedAt: 1 },
  { id: "ent-rating", anchor: "ent/rating", parentId: "ent", title: "影视评分", enabled: true, sort: 1, createdAt: 1, updatedAt: 1 },
];

function mkSite(partial: Partial<Site> & Pick<Site, "id" | "title" | "url">): Site {
  return {
    categoryId: "ent-rating",
    tags: ["影视评分", "影评"],
    description: "电影电视剧评分与影评社区",
    status: "active",
    enabled: true,
    sort: 10,
    weight: 10,
    visitCount: 10,
    createdAt: NOW - 30 * DAY,
    updatedAt: NOW - 30 * DAY,
    ...partial,
  };
}

const target = mkSite({ id: "simtarget", title: "目标评分站", url: "https://simtarget-gate.com/" });

const freshAlt = mkSite({
  id: "simfresh",
  title: "新鲜平替站",
  url: "https://simfresh-gate.com/",
  health: { ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: NOW - DAY, consecutiveFailures: 0 },
});
const plainFresh = mkSite({
  id: "simplain",
  title: "无边同类站",
  url: "https://simplain-gate.com/",
  health: { ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: NOW - DAY, consecutiveFailures: 0 },
});
const deadAlt = mkSite({
  id: "simdead",
  title: "巡检失效平替站",
  url: "https://simdead-gate.com/",
  visitCount: 9999,
  health: { ok: false, httpStatus: 404, latencyMs: 100, lastCheckedAt: NOW - DAY, consecutiveFailures: 2 },
});
const brokenAlt = mkSite({
  id: "simbroken",
  title: "已标记失效平替站",
  url: "https://simbroken-gate.com/",
  status: "broken",
  visitCount: 9999,
});
const bot = mkSite({
  id: "simbot",
  title: "疑似反爬站",
  url: "https://simbot-gate.com/",
  health: {
    ok: false,
    httpStatus: 503,
    latencyMs: 100,
    error: "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核",
    lastCheckedAt: NOW - DAY,
    consecutiveFailures: 2,
  },
});
const pendingFresh = mkSite({
  id: "simpending",
  title: "待审新鲜站",
  url: "https://simpending-gate.com/",
  status: "pending",
  health: { ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: NOW - DAY, consecutiveFailures: 0 },
});
const archivedFresh = mkSite({
  id: "simarchived",
  title: "归档新鲜站",
  url: "https://simarchived-gate.com/",
  status: "archived",
  health: { ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: NOW - DAY, consecutiveFailures: 0 },
});
const future = mkSite({
  id: "simfuture",
  title: "未来时间戳站",
  url: "https://simfuture-gate.com/",
  health: { ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: NOW + DAY, consecutiveFailures: 0 },
});
const stale = mkSite({
  id: "simstale",
  title: "过期巡检站",
  url: "https://simstale-gate.com/",
  health: { ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: NOW - 8 * DAY, consecutiveFailures: 0 },
});
const unchecked = mkSite({ id: "simunchecked", title: "未巡检站", url: "https://simunchecked-gate.com/" });
const singleFail = mkSite({
  id: "simsingle",
  title: "单次失败站",
  url: "https://simsingle-gate.com/",
  health: { ok: false, httpStatus: 404, latencyMs: 100, lastCheckedAt: NOW - DAY, consecutiveFailures: 1 },
});
const softDeleted = mkSite({
  id: "simdeleted",
  title: "已软删站",
  url: "https://simdeleted-gate.com/",
  deletedAt: NOW - DAY,
  health: { ok: true, httpStatus: 200, latencyMs: 100, lastCheckedAt: NOW - DAY, consecutiveFailures: 0 },
});

const ALL: Site[] = [
  target, freshAlt, plainFresh, deadAlt, brokenAlt, bot, pendingFresh, archivedFresh,
  future, stale, unchecked, singleFail, softDeleted,
];

const altEdge = (s: Site): SiteRelation => ({
  targetSiteId: s.id,
  targetTitle: s.title,
  targetUrl: s.url,
  relationType: "alternative",
});
const RELATIONS: SiteRelation[] = [altEdge(freshAlt), altEdge(deadAlt), altEdge(brokenAlt)];

describe("similar core 平替健康门槛（321 §3.4 A 列）", () => {
  it("dead/broken（带 alternative 边亦然）与软删不入选，pending/archived 仍由 active 过滤挡", () => {
    const report = computeSimilarSitesForTarget(target, ALL, CATEGORIES, {
      limit: 48,
      now: NOW,
      targetRelations: RELATIONS,
    });
    const ids = report.items.map((i) => i.site.id);
    expect(ids).not.toContain("simdead");
    expect(ids).not.toContain("simbroken");
    expect(ids).not.toContain("simdeleted");
    expect(ids).not.toContain("simpending");
    expect(ids).not.toContain("simarchived");
    const ecoIds = (report.ecosystemItems ?? []).map((i) => i.site.id);
    expect(ecoIds).not.toContain("simdead");
    expect(ecoIds).not.toContain("simbroken");
  });

  it("保留行 tier/claimLabel/healthGate：alternative 边=A 对标平替，无边=C 同类站点不冒充", () => {
    const report = computeSimilarSitesForTarget(target, ALL, CATEGORIES, {
      limit: 48,
      now: NOW,
      targetRelations: RELATIONS,
    });
    const byId = new Map(report.items.map((i) => [i.site.id, i]));
    expect(byId.get("simfresh")?.tier).toBe("A");
    expect(byId.get("simfresh")?.claimLabel).toBe("对标平替");
    expect(byId.get("simfresh")?.healthGate).toEqual({
      state: "fresh-accessible",
      usableClaim: true,
      lastCheckedAt: NOW - DAY,
    });
    expect(byId.get("simplain")?.tier).toBe("C");
    expect(byId.get("simplain")?.claimLabel).toBe("同类站点");
    expect(byId.get("simplain")?.healthGate?.usableClaim).toBe(true);
    expect(report.carryoverUsable).toBe(true);
    // similarityPercent 既有校准百分比保留（候选已过门槛、C 级标注分清）
    for (const item of report.items) {
      expect(item.similarityPercent).toBeGreaterThanOrEqual(15);
      expect(item.similarityPercent).toBeLessThanOrEqual(99);
    }
  });

  it("bot suspect-bot 保留 usable=false；未来戳/stale/unchecked/单次失败保留 usable=false 不剔", () => {
    const report = computeSimilarSitesForTarget(target, ALL, CATEGORIES, {
      limit: 48,
      now: NOW,
      targetRelations: RELATIONS,
    });
    const byId = new Map(report.items.map((i) => [i.site.id, i]));
    expect(byId.get("simbot")?.healthGate?.state).toBe("suspect-bot");
    expect(byId.get("simbot")?.healthGate?.usableClaim).toBe(false);
    expect(byId.get("simfuture")?.healthGate?.state).toBe("suspect");
    expect(byId.get("simfuture")?.healthGate?.usableClaim).toBe(false);
    expect(byId.get("simstale")?.healthGate?.state).toBe("stale");
    expect(byId.get("simstale")?.healthGate?.usableClaim).toBe(false);
    expect(byId.get("simunchecked")?.healthGate?.state).toBe("unchecked");
    expect(byId.get("simunchecked")?.healthGate?.usableClaim).toBe(false);
    expect(byId.get("simunchecked")?.healthGate?.lastCheckedAt).toBeNull();
    expect(byId.get("simsingle")?.healthGate?.state).toBe("suspect");
    expect(byId.get("simsingle")?.healthGate?.usableClaim).toBe(false);
  });

  it("返回集无 usableClaim 时 carryoverUsable=false（bot+stale+unchecked 不冒充可用）", () => {
    const report = computeSimilarSitesForTarget(target, [target, bot, stale, unchecked], CATEGORIES, {
      limit: 48,
      now: NOW,
    });
    expect(report.items.length).toBeGreaterThan(0);
    expect(report.carryoverUsable).toBe(false);
  });

  it("召回不缩水：dead/broken 占池时 limit 仍由门槛后候选填满", () => {
    const fillers = [plainFresh, stale, unchecked].map((s, i) =>
      mkSite({ ...s, id: `simfill${i}`, title: `填充同类站${i}`, url: `https://simfill${i}-gate.com/` }),
    );
    const report = computeSimilarSitesForTarget(
      target,
      [target, deadAlt, brokenAlt, ...fillers],
      CATEGORIES,
      { limit: 2, now: NOW, targetRelations: RELATIONS },
    );
    expect(report.items).toHaveLength(2);
    expect(report.items.map((i) => i.site.id)).not.toContain("simdead");
    expect(report.items.map((i) => i.site.id)).not.toContain("simbroken");
  });

  it("healthyOnly 语义不变（与门槛正交）：bot 被 healthyOnly 滤掉、stale 保留", () => {
    const all = computeSimilarSitesForTarget(target, ALL, CATEGORIES, {
      limit: 48,
      now: NOW,
      targetRelations: RELATIONS,
    });
    expect(all.items.map((i) => i.site.id)).toContain("simbot");
    const healthy = computeSimilarSitesForTarget(target, ALL, CATEGORIES, {
      limit: 48,
      now: NOW,
      healthyOnly: true,
      targetRelations: RELATIONS,
    });
    const healthyIds = healthy.items.map((i) => i.site.id);
    expect(healthyIds).not.toContain("simbot");
    expect(healthyIds).toContain("simstale");
    expect(healthyIds).not.toContain("simdead");
  });

  it("主题发现同门槛：dead/broken 不入选，bot 保留 tier=C suspect-bot", () => {
    const report = computeTopicSimilarSites("影视评分", ALL, CATEGORIES, { limit: 48, now: NOW });
    const ids = report.items.map((i) => i.site.id);
    expect(ids).not.toContain("simdead");
    expect(ids).not.toContain("simbroken");
    expect(ids).not.toContain("simdeleted");
    const botItem = report.items.find((i) => i.site.id === "simbot");
    expect(botItem?.tier).toBe("C");
    expect(botItem?.claimLabel).toBe("同类站点");
    expect(botItem?.healthGate?.state).toBe("suspect-bot");
    expect(botItem?.healthGate?.usableClaim).toBe(false);
    expect(report.carryoverUsable).toBe(true);
  });
});
