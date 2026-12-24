/**
 * 平替端点门槛守卫（149 规格 §5/§7 守卫 2，2026-12-24 第167线）。
 *
 * 先红后绿：旧实现只剔 status=broken，巡检 dead 档（连续失败>=2 +
 * 404/410/451/5xx、status 仍 active）的目标照样被推荐；向量兜底（B 级）
 * 与同分类/标签启发式（C 级）无分级标注，消费方把任一兜底都读成
 * 「平替仍可正常使用」，stale/未巡检/疑似反爬目标也冒充可用。
 *
 * 口径（149 §5）：
 * - A 关系平替不在本端点，本端点永不宣称 A/「对标平替」；
 * - B 向量兜底只宣称「同类替代」，C 启发式只宣称「同类站点」；
 * - 目标 broken 或巡检 dead 档一律剔除；suspect-bot 保留但标注巡检被拒、
 *   不写可用；stale/未巡检/单次疑似保留但不冒充可用；
 * - carryoverUsable（「仍可正常使用」宣称资格）仅当至少一条返回目标
 *   为 fresh（<=7 天）且巡检 ok 时才为 true。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashSiteId } from "@navhub/store";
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

function vec(dim: number, hot: Record<number, number>): Float32Array {
  const v = new Float32Array(dim);
  for (const [i, x] of Object.entries(hot)) v[Number(i)] = x;
  return v;
}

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
  dir = mkdtempSync(join(tmpdir(), "navhub-alt-gate-"));
  ctx = await createContext(loadConfig({ ...base, sqlitePath: join(dir, "api.db") }));
  (ctx as { embedding: unknown }).embedding = { stub: true };
  app = await buildServer(ctx);
  await app.ready();

  const categoryId = await ctx.repo.ensureUncategorized();
  const mk = async (slug: string, title: string) => {
    const s = await ctx.repo.createSite({
      url: `https://${slug}.example.com`,
      title,
      description: `${title} 描述`,
      categoryId,
      tags: ["工具"],
    });
    ids[slug] = s.id;
    return s;
  };

  await mk("target", "失效目标站");
  await mk("plain", "无向量目标站");
  await mk("fresh", "新鲜可用平替");
  await mk("dead404", "巡检已失效平替");
  await mk("dead5xx", "连续5xx平替");
  await mk("broken", "已标记失效平替");
  await mk("bot", "疑似反爬平替");
  await mk("stale", "过期巡检平替");
  await mk("unchecked", "未巡检平替");
  await mk("suspect", "单次404平替");
  await mk("pendingfresh", "待审新鲜平替");
  await mk("archivedfresh", "归档新鲜平替");
  await mk("futurefresh", "未来时间戳平替");
  await mk("bot5xx", "反爬5xx平替");

  await health(ids.fresh!, 200, true);
  // dead 档：连续两次失效语义、status 仍 active（未被标 broken 的窗口期）
  await health(ids.dead404!, 404, false);
  await health(ids.dead404!, 404, false);
  await health(ids.dead5xx!, 503, false);
  await health(ids.dead5xx!, 503, false);
  await ctx.repo.updateSite(ids.broken!, { status: "broken" });
  await health(ids.bot!, 403, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await health(ids.stale!, 200, true);
  await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() - 8 * DAY, ids.stale]);
  await health(ids.suspect!, 404, false);
  // 234 小项①：pending/archived 但巡检 fresh+ok——非 active 不得支撑可用宣称
  await health(ids.pendingfresh!, 200, true);
  await ctx.repo.updateSite(ids.pendingfresh!, { status: "pending" });
  await health(ids.archivedfresh!, 200, true);
  await ctx.repo.updateSite(ids.archivedfresh!, { status: "archived" });
  // 234 小项①：未来时间戳（时钟漂移/脏数据）不得算 fresh
  await health(ids.futurefresh!, 200, true);
  await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() + DAY, ids.futurefresh]);
  // 234 小项②：error=BOT_BLOCKED 且 httpStatus 5xx、连续失败>=2 的存量行
  // （updateSiteHealth 对 bot-blocked 清零计数，故直接落存量形态）
  await health(ids.bot5xx!, 503, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await health(ids.bot5xx!, 503, false, "BOT_BLOCKED: 两层探活均被拒，需浏览器层复核");
  await ctx.repo.run("UPDATE sites SET consecutive_failures = 2 WHERE id = ?", [ids.bot5xx]);
  // unchecked：不写任何巡检记录

  const dim = ctx.vectors.dim;
  const slugs = ["target", "fresh", "dead404", "dead5xx", "broken", "bot", "stale", "unchecked", "suspect", "pendingfresh", "archivedfresh", "futurefresh", "bot5xx"];
  const vectors = slugs.map((slug, i) => ({
    siteId: ids[slug]!,
    vector: vec(dim, { 0: 1 - i * 0.01, 1: 0.2 }),
  }));
  for (const v of vectors) await ctx.repo.saveEmbedding(v.siteId, "none", v.vector);
  await ctx.vectors.upsert(vectors.map((v) => ({ key: hashSiteId(v.siteId), siteId: v.siteId, vector: v.vector })));
});

afterAll(async () => {
  await app.close();
  await ctx.close();
  rmSync(dir, { recursive: true, force: true });
});

type Hit = {
  site: { id: string };
  tier?: string;
  claimLabel?: string;
  healthGate?: { state: string; usableClaim: boolean; lastCheckedAt: number | null };
};

describe("平替端点门槛（149 §5）", () => {
  it("B 向量兜底：broken 与巡检 dead 档目标一律剔除，单次疑似不误剔", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${ids.target}?limit=20` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    const hitIds = (body.hits as Hit[]).map((h) => h.site.id);
    expect(hitIds).not.toContain(ids.broken);
    expect(hitIds).not.toContain(ids.dead404);
    expect(hitIds).not.toContain(ids.dead5xx);
    expect(hitIds).toContain(ids.fresh);
    expect(hitIds).toContain(ids.suspect);
  });

  it("B 级不冒充 A：tier=B、只宣称同类替代、永不出现对标平替", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${ids.target}?limit=19` });
    const body = res.json();
    expect(body.hits.length).toBeGreaterThan(0);
    for (const h of body.hits as Hit[]) {
      expect(h.tier).toBe("B");
      expect(h.claimLabel).toBe("同类替代");
    }
    expect(JSON.stringify(body)).not.toContain("对标平替");
  });

  it("可用宣称只认 fresh+ok：bot/stale/未巡检/单次疑似保留但 usableClaim=false", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${ids.target}?limit=18` });
    const body = res.json();
    const byId = new Map((body.hits as Hit[]).map((h) => [h.site.id, h]));
    expect(byId.get(ids.fresh!)?.healthGate).toMatchObject({ state: "fresh-accessible", usableClaim: true });
    expect(byId.get(ids.bot!)?.healthGate).toMatchObject({ state: "suspect-bot", usableClaim: false });
    expect(byId.get(ids.stale!)?.healthGate).toMatchObject({ state: "stale", usableClaim: false });
    expect(byId.get(ids.unchecked!)?.healthGate).toMatchObject({ state: "unchecked", usableClaim: false });
    expect(byId.get(ids.suspect!)?.healthGate).toMatchObject({ state: "suspect", usableClaim: false });
    // 有 fresh 目标时才有「仍可正常使用」宣称资格
    expect(body.carryoverUsable).toBe(true);
  });

  it("C 启发式兜底：tier=C 只宣称同类站点，dead/broken 同样剔除", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${ids.plain}?limit=20` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.semanticAvailable).toBe(false);
    const hitIds = (body.hits as Hit[]).map((h) => h.site.id);
    expect(hitIds).not.toContain(ids.broken);
    expect(hitIds).not.toContain(ids.dead404);
    expect(hitIds).not.toContain(ids.dead5xx);
    expect(body.hits.length).toBeGreaterThan(0);
    for (const h of body.hits as Hit[]) {
      expect(h.tier).toBe("C");
      expect(h.claimLabel).toBe("同类站点");
    }
  });

  it("234小项①：pending/archived 的 fresh+ok 目标不支撑 carryoverUsable", async () => {
    // 唯一 active fresh 目标改过期后，pending/archived/future 皆不得冒充可用
    await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() - 8 * DAY, ids.fresh]);
    const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${ids.target}?limit=20` });
    const body = res.json();
    await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now(), ids.fresh]);
    const byId = new Map((body.hits as Hit[]).map((h) => [h.site.id, h]));
    expect(byId.get(ids.pendingfresh!)?.healthGate?.usableClaim).toBe(false);
    expect(byId.get(ids.pendingfresh!)?.healthGate?.state).not.toBe("fresh-accessible");
    expect(byId.get(ids.archivedfresh!)?.healthGate?.usableClaim).toBe(false);
    expect(byId.get(ids.archivedfresh!)?.healthGate?.state).not.toBe("fresh-accessible");
    expect(body.carryoverUsable).toBe(false);
  });

  it("234小项①：未来时间戳不算 fresh，usableClaim=false", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${ids.target}?limit=20` });
    const body = res.json();
    const byId = new Map((body.hits as Hit[]).map((h) => [h.site.id, h]));
    expect(byId.get(ids.futurefresh!)?.healthGate?.usableClaim).toBe(false);
    expect(byId.get(ids.futurefresh!)?.healthGate?.state).not.toBe("fresh-accessible");
  });

  it("234小项②：BOT_BLOCKED+5xx+连续>=2 归 suspect-bot 不剔除，usableClaim=false", async () => {
    const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${ids.target}?limit=20` });
    const body = res.json();
    const byId = new Map((body.hits as Hit[]).map((h) => [h.site.id, h]));
    expect(byId.has(ids.bot5xx!)).toBe(true);
    expect(byId.get(ids.bot5xx!)?.healthGate).toMatchObject({ state: "suspect-bot", usableClaim: false });
  });

  it("无 fresh 目标时 carryoverUsable=false，不冒充仍可正常使用", async () => {
    // 把唯一 fresh 目标改过期，其余目标皆 bot/stale/未巡检/疑似
    await ctx.repo.run("UPDATE sites SET last_checked_at = ? WHERE id = ?", [Date.now() - 8 * DAY, ids.fresh]);
    const res = await app.inject({ method: "GET", url: `/api/rank/alternatives/${ids.target}?limit=17` });
    const body = res.json();
    expect(body.hits.length).toBeGreaterThan(0);
    expect(body.carryoverUsable).toBe(false);
    for (const h of body.hits as Hit[]) expect(h.healthGate?.usableClaim).toBe(false);
  });
});
