/**
 * 平替旁路 A（similar 路由面）健康门槛守卫（321 §3.4 A 列 / 364 A 单，2026-12-24 第381线）。
 *
 * suggestions 候选池来自 isPubliclyVisibleSite（active 或 broken），
 * computeSuggestionTopAlternatives 此前无 status/health 过滤：broken 站可
 * 直接进 topAlternatives Top-3、巡检 dead 档 active 站同样入选，
 * similarCount 按未过门槛的池计。本守卫钉住：
 * - suggestions 打分前剔 broken/dead（过滤在截断之前，Top-3 由门槛后
 *   候选填满、召回不缩水），similarCount 按门槛后集计；
 * - topAlternatives 每条 tier=C「同类站点」（无策展边不冒充 A）+
 *   healthGate；bot suspect-bot 保留 usableClaim=false，stale/unchecked
 *   保留 usable=false，fresh usable=true；
 * - similar-insights 报告面同门槛：dead/broken 带 alternative 边亦不入选，
 *   保留的 alternative 边 tier=A「对标平替」，carryoverUsable 顶层返回。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../src/server.ts";
import { createContext, type AppContext } from "../src/context.ts";
import { loadConfig } from "../src/config.ts";

const base = {
  mode: "lite" as const,
  embedding: { model: "none", endpoint: "", dtype: "q8", dim: 512, enabled: false },
  fetch: { timeoutMs: 2000, maxBytes: 262144, maxRedirects: 2, allowPrivateNetworks: false, userAgent: "NavHubTest/0.1" },
  corsOrigins: ["*"],
};

const DAY = 24 * 60 * 60 * 1000;

let dir: string;
let ctx: AppContext;
let app: Awaited<ReturnType<typeof buildServer>>;
const ids: Record<string, string> = {};
const urls: Record<string, string> = {};

async function health(id: string, httpStatus: number, ok: boolean, error: string | null = null) {
  await ctx.repo.updateSiteHealth(id, {
    httpStatus,
    ok,
    latencyMs: 120,
    redirectTo: null,
    error,
    markBroken: false,
    currentStatus: "active",
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "navhub-similar-gate-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "api.db") }));
  app = await buildServer(ctx);
  await app.ready();

  const categoryId = await ctx.repo.ensureUncategorized();
  // 域名须各异注册域：同注册域会被 isSameBrandSite 判同品牌而排除出
  // suggestions 候选，门槛断言就测不到真实入选路径。
  const mk = async (slug: string, title: string) => {
    const s = await ctx.repo.createSite({
      url: `https://${slug}-gate.com/`,
      title,
      description: `${title} 电影电视剧评分与影评社区`,
      categoryId,
      tags: ["影视评分", "影评"],
    } as never);
    ids[slug] = s.id;
    urls[slug] = s.url;
    return s;
  };

  await mk("simtarget", "目标评分站");
  await mk("simfresh", "新鲜平替站");
  await mk("simdead", "巡检失效平替站");
  await mk("simbroken", "已标记失效平替站");
  await mk("simbot", "疑似反爬站");
  await mk("simstale", "过期巡检站");
  await mk("simunchecked", "未巡检站");

  await health(ids.simfresh!, 200, true);
  await health(ids.simdead!, 404, false);
  await health(ids.simdead!, 404, false);
  await ctx.repo.updateSite(ids.simbroken!, { status: "broken" });
  // BOT_BLOCKED + 503 + 连续>=2 存量形态（updateSiteHealth 对 bot 清零计数）
  await health(ids.simbot!, 503, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await ctx.repo.run("UPDATE sites SET consecutive_failures = 2 WHERE id = ?", [ids.simbot]);
  await health(ids.simstale!, 200, true);
  await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() - 8 * DAY, ids.simstale]);
  // simunchecked：不写巡检记录

  // broken/dead 热度拉满：未过门槛时必进 suggestions Top-3（先红形态），
  // 门槛后 Top-3 须由 fresh/bot/stale/unchecked 填满。
  await ctx.repo.run("UPDATE sites SET visit_count = 100000 WHERE id IN (?, ?)", [ids.simbroken, ids.simdead]);
  await ctx.repo.run("UPDATE sites SET visit_count = 5000 WHERE id = ?", [ids.simfresh]);

  const alt = (slug: string, title: string) => ({
    targetSiteId: ids[slug]!,
    targetTitle: title,
    targetUrl: urls[slug]!,
    relationType: "alternative" as const,
  });
  await ctx.repo.setSiteRelations(ids.simtarget!, [
    alt("simfresh", "新鲜平替站"),
    alt("simdead", "巡检失效平替站"),
    alt("simbroken", "已标记失效平替站"),
  ]);
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("similar 路由平替健康门槛（321 §3.4 A 列）", () => {
  it("suggestions：broken/dead 不进 Top-3、similarCount 按门槛后计、每条 tier=C+healthGate", async () => {
    const res = await app.inject({ method: "GET", url: "/api/similar/suggestions?limit=48" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const item = body.items.find((i: { id: string }) => i.id === ids.simtarget);
    expect(item).toBeTruthy();
    const topIds = item.topAlternatives.map((t: { id: string }) => t.id);
    expect(topIds).not.toContain(ids.simbroken);
    expect(topIds).not.toContain(ids.simdead);
    // 召回不缩水：门槛后候选 fresh/bot/stale/unchecked 共 4，Top-3 填满
    expect(item.topAlternatives).toHaveLength(3);
    expect(item.similarCount).toBe(4);
    for (const t of item.topAlternatives) {
      expect(t.tier).toBe("C");
      expect(t.claimLabel).toBe("同类站点");
      expect(t.healthGate).toBeTruthy();
      expect(typeof t.similarityPercent).toBe("number");
    }
    const fresh = item.topAlternatives.find((t: { id: string }) => t.id === ids.simfresh);
    expect(fresh?.healthGate.state).toBe("fresh-accessible");
    expect(fresh?.healthGate.usableClaim).toBe(true);
  });

  it("suggestions 全量：任一卡片 Top-3 都不含 broken/dead", async () => {
    const res = await app.inject({ method: "GET", url: "/api/similar/suggestions?limit=48" });
    expect(res.statusCode).toBe(200);
    for (const item of res.json().items) {
      const topIds = item.topAlternatives.map((t: { id: string }) => t.id);
      expect(topIds).not.toContain(ids.simbroken);
      expect(topIds).not.toContain(ids.simdead);
    }
  });

  it("similar-insights：dead/broken 带 alternative 边不入选，保留边 tier=A，carryoverUsable=true", async () => {
    const res = await app.inject({ method: "GET", url: `/api/sites/${ids.simtarget}/similar-insights?limit=48` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const itemIds = body.items.map((i: { site: { id: string } }) => i.site.id);
    expect(itemIds).not.toContain(ids.simdead);
    expect(itemIds).not.toContain(ids.simbroken);
    const fresh = body.items.find((i: { site: { id: string } }) => i.site.id === ids.simfresh);
    expect(fresh?.tier).toBe("A");
    expect(fresh?.claimLabel).toBe("对标平替");
    expect(fresh?.healthGate.state).toBe("fresh-accessible");
    expect(fresh?.healthGate.usableClaim).toBe(true);
    const bot = body.items.find((i: { site: { id: string } }) => i.site.id === ids.simbot);
    expect(bot?.tier).toBe("C");
    expect(bot?.healthGate.state).toBe("suspect-bot");
    expect(bot?.healthGate.usableClaim).toBe(false);
    expect(body.carryoverUsable).toBe(true);
  });
});
